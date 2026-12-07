//! Folder scan and on-disk grid thumbnails for the desktop shell.
//!
//! The scan follows the Mac app's image extensions, including HEIC and camera
//! RAW, and skips hidden files and symlinks. Thumbnails for the formats
//! `still-image` can decode are cached by path, size, and modification time.

use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::Serialize;
use sha2::{Digest, Sha256};
use still_image::{
    jpeg_dimensions, library_kind, thumbnail_jpeg, ImageError, GRID_THUMBNAIL_EDGE, PREVIEW_LONG_EDGE,
};
use thiserror::Error;

/// Why a folder scan or grid thumbnail stopped.
#[derive(Debug, Error)]
pub enum BrowseError {
    #[error("could not {action}: {message}")]
    Io { action: &'static str, message: String },
    #[error("choose a folder of photos")]
    NotAFolder,
    #[error("that file is outside the opened folder")]
    OutsideFolder,
    #[error("that file is not a photo")]
    NotAPhoto,
    #[error("the photo is too large to decode in this version")]
    TooLarge,
    #[error("the scan was cancelled")]
    Cancelled,
    #[error(transparent)]
    Image(#[from] ImageError),
}

impl BrowseError {
    fn io(action: &'static str, error: std::io::Error) -> Self {
        Self::Io {
            action,
            message: error.to_string(),
        }
    }
}

const MAX_PHOTO_BYTES: u64 = 96 * 1024 * 1024;

/// One photo found under a folder the user opened.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScannedPhoto {
    pub name: String,
    pub relative_path: String,
    pub path: String,
    pub bytes: u64,
    pub modified_unix_ms: u64,
    /// When the file came to exist on this disk. `None` where the file system keeps
    /// no creation time, and for a listed library, which has no files of its own.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub created_unix_ms: Option<u64>,
    pub extension: String,
}

/// A folder the window is allowed to thumbnail.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpenedFolder {
    root: PathBuf,
    /// Set for a listed library: the folder that stands for the album the window opened.
    identity: Option<PathBuf>,
}

impl OpenedFolder {
    pub fn open(path: &Path) -> Result<Self, BrowseError> {
        let root = fs::canonicalize(path).map_err(|error| BrowseError::io("open the folder", error))?;
        if !root.is_dir() {
            return Err(BrowseError::NotAFolder);
        }
        Ok(Self { root, identity: None })
    }

    /// A library whose photos its owner lists, such as an album in the system
    /// photo library. Originals appear under `root` only once they are fetched,
    /// so nothing here is found by reading the disk. `identity` is the folder
    /// the window calls this album; many albums share one `root`, so a photo
    /// keeps one review wherever it is opened from.
    pub fn open_listed(root: &Path, identity: &Path) -> Result<Self, BrowseError> {
        let folder = Self::open(root)?;
        let identity = Self::open(identity)?.root;
        Ok(Self { root: folder.root, identity: Some(identity) })
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    /// The path that names this folder for its bird region and open history.
    pub fn identity(&self) -> &Path {
        self.identity.as_deref().unwrap_or(&self.root)
    }

    /// True when the photos were listed by the library's owner instead of read from disk.
    pub fn is_listed(&self) -> bool {
        self.identity.is_some()
    }

    /// The photo a listed library keeps at `relative_path` under its root.
    /// Each component must be a plain name, so a listing can't point outside.
    pub fn listed_photo(&self, relative_path: &str, name: &str, bytes: u64, modified_unix_ms: u64) -> Option<ScannedPhoto> {
        let plain = |part: &str| !part.is_empty() && part != "." && part != ".." && !part.contains(['\\', '\0', ':']);
        let parts: Vec<&str> = relative_path.split('/').collect();
        if parts.len() < 2 || !parts.iter().all(|part| plain(part)) || name.is_empty() {
            return None;
        }
        let mut path = self.root.clone();
        path.extend(&parts);
        let extension = extension_of(&path)?;
        if library_kind(&extension).is_none() && !is_video_extension(&extension) {
            return None;
        }
        Some(ScannedPhoto {
            name: name.to_string(),
            relative_path: name.to_string(),
            path: path.to_string_lossy().into_owned(),
            bytes,
            modified_unix_ms,
            created_unix_ms: None,
            extension,
        })
    }

    pub fn scan(&self) -> Result<Vec<ScannedPhoto>, BrowseError> {
        self.scan_observed(&mut |_| true)
    }

    /// Scan, telling `observe` how many photos have been found so far. A network
    /// folder can list slowly, so the count arrives after every directory and
    /// every few hundred files. Returning `false` stops with `Cancelled`.
    pub fn scan_observed(&self, observe: &mut dyn FnMut(usize) -> bool) -> Result<Vec<ScannedPhoto>, BrowseError> {
        const OBSERVE_EVERY: usize = 200;
        let mut photos = Vec::new();
        let mut seen = 0usize;
        let mut pending = vec![self.root.clone()];
        while let Some(directory) = pending.pop() {
            let entries = match fs::read_dir(&directory) {
                Ok(entries) => entries,
                Err(error) if directory == self.root => {
                    return Err(BrowseError::io("read the folder", error));
                }
                Err(_) => continue,
            };
            for entry in entries {
                seen += 1;
                if seen % OBSERVE_EVERY == 0 && !observe(photos.len()) {
                    return Err(BrowseError::Cancelled);
                }
                let entry = match entry {
                    Ok(entry) => entry,
                    Err(_) => continue,
                };
                let name = entry.file_name();
                let name = name.to_string_lossy();
                if name.starts_with('.') {
                    continue;
                }
                let file_type = match entry.file_type() {
                    Ok(file_type) => file_type,
                    Err(_) => continue,
                };
                if file_type.is_symlink() {
                    continue;
                }
                let path = entry.path();
                if file_type.is_dir() {
                    pending.push(path);
                    continue;
                }
                if !file_type.is_file() {
                    continue;
                }
                let Some(extension) = extension_of(&path) else {
                    continue;
                };
                if library_kind(&extension).is_none() && !is_video_extension(&extension) {
                    continue;
                }
                let metadata = match entry.metadata() {
                    Ok(metadata) => metadata,
                    Err(_) => continue,
                };
                photos.push(ScannedPhoto {
                    name: name.into_owned(),
                    relative_path: relative_display(&self.root, &path),
                    path: path.to_string_lossy().into_owned(),
                    bytes: metadata.len(),
                    modified_unix_ms: modified_unix_ms(&metadata),
                    created_unix_ms: created_unix_ms(&metadata),
                    extension,
                });
            }
            if !observe(photos.len()) {
                return Err(BrowseError::Cancelled);
            }
        }
        photos.sort_by(|left, right| {
            left.relative_path
                .to_lowercase()
                .cmp(&right.relative_path.to_lowercase())
                .then_with(|| left.relative_path.cmp(&right.relative_path))
        });
        Ok(photos)
    }

    /// Read a grid JPEG when `path` is a regular file inside this folder.
    pub fn thumbnail(&self, store: &ThumbnailStore, path: &Path) -> Result<GridThumbnail, BrowseError> {
        self.scaled_jpeg(store, path, GRID_THUMBNAIL_EDGE)
    }

    /// Read a larger JPEG for the review preview. The long edge stays within
    /// the desktop preview range, and the file has to sit inside this folder.
    pub fn preview(&self, store: &ThumbnailStore, path: &Path) -> Result<GridThumbnail, BrowseError> {
        self.scaled_jpeg(store, path, PREVIEW_LONG_EDGE)
    }

    /// Read-only source-resolution crop, bounded before decode and before IPC.
    pub fn region_preview(&self, path: &Path, region: [f64; 4], viewport: Option<[u32; 2]>) -> Result<still_image::RegionJpeg, BrowseError> {
        let path = fs::canonicalize(path).map_err(|error| BrowseError::io("open the photo", error))?;
        if !path.starts_with(&self.root) {
            return Err(BrowseError::OutsideFolder);
        }
        // Comparison panes may request several 60 MP photos together. Keep only
        // one full-resolution decode resident; crop payloads remain independent.
        static DETAIL_DECODE: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _decode = DETAIL_DECODE.lock().unwrap_or_else(|error| error.into_inner());
        let file = File::open(&path).map_err(|error| BrowseError::io("read the photo", error))?;
        let metadata = file.metadata().map_err(|error| BrowseError::io("read the photo", error))?;
        if !metadata.is_file() { return Err(BrowseError::NotAPhoto); }
        let kind = extension_of(&path).and_then(|ext| library_kind(&ext)).ok_or(BrowseError::NotAPhoto)?;
        if metadata.len() > MAX_PHOTO_BYTES { return Err(BrowseError::TooLarge); }
        let mut bytes = Vec::new();
        file.take(MAX_PHOTO_BYTES + 1).read_to_end(&mut bytes)
            .map_err(|error| BrowseError::io("read the photo", error))?;
        if bytes.len() as u64 > MAX_PHOTO_BYTES { return Err(BrowseError::TooLarge); }
        Ok(still_image::region_jpeg(&bytes, kind == still_image::ImageKind::Raw, region, viewport)?)
    }

    fn scaled_jpeg(
        &self,
        store: &ThumbnailStore,
        path: &Path,
        edge: u32,
    ) -> Result<GridThumbnail, BrowseError> {
        let path = fs::canonicalize(path).map_err(|error| BrowseError::io("open the photo", error))?;
        if !path.starts_with(&self.root) {
            return Err(BrowseError::OutsideFolder);
        }
        store.jpeg(&path, edge)
    }
}

/// JPEG thumbnails keyed like the Swift cache: path, byte size, and mtime.
#[derive(Debug, Clone)]
pub struct ThumbnailStore {
    directory: PathBuf,
}

impl ThumbnailStore {
    pub fn new(directory: impl Into<PathBuf>) -> Self {
        Self {
            directory: directory.into(),
        }
    }

    /// Where the photo facts read while scanning `root` are kept between scans.
    pub fn scan_cache_path(&self, root: &Path) -> PathBuf {
        let mut hasher = Sha256::new();
        hasher.update(root.to_string_lossy().as_bytes());
        self.directory.join(format!("scan-v1-{}.json", hex(&hasher.finalize())))
    }

    pub fn grid_jpeg(&self, path: &Path) -> Result<GridThumbnail, BrowseError> {
        self.jpeg(path, GRID_THUMBNAIL_EDGE)
    }

    pub fn jpeg(&self, path: &Path, edge: u32) -> Result<GridThumbnail, BrowseError> {
        let metadata = fs::symlink_metadata(path).map_err(|error| BrowseError::io("read the photo", error))?;
        if !metadata.file_type().is_file() {
            return Err(BrowseError::NotAPhoto);
        }
        let extension = extension_of(path).ok_or(BrowseError::NotAPhoto)?;
        library_kind(&extension).ok_or(BrowseError::NotAPhoto)?;
        if metadata.len() > MAX_PHOTO_BYTES {
            return Err(BrowseError::TooLarge);
        }
        let cache_name = cache_file_name(path, metadata.len(), modified_unix_ms(&metadata), edge);
        let cache_path = self.directory.join(cache_name);
        if let Some(cached) = read_cached_jpeg(&cache_path) {
            return Ok(cached);
        }

        let file = File::open(path).map_err(|error| BrowseError::io("read the photo", error))?;
        let mut bytes = Vec::new();
        file.take(MAX_PHOTO_BYTES + 1)
            .read_to_end(&mut bytes)
            .map_err(|error| BrowseError::io("read the photo", error))?;
        if bytes.len() as u64 > MAX_PHOTO_BYTES {
            return Err(BrowseError::TooLarge);
        }
        let thumb = thumbnail_jpeg(&bytes, edge)?;
        // The cache is best-effort: the thumbnail is already in memory. Each write has
        // its own temporary file, so concurrent requests for one photo can't collide.
        static WRITES: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let write = WRITES.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let temporary = cache_path.with_extension(format!("part-{}-{write}", std::process::id()));
        let cached = fs::create_dir_all(&self.directory)
            .and_then(|()| fs::write(&temporary, &thumb.jpeg))
            .and_then(|()| fs::rename(&temporary, &cache_path));
        if cached.is_err() {
            let _ = fs::remove_file(&temporary);
        }
        Ok(GridThumbnail {
            jpeg: thumb.jpeg,
            width: thumb.width,
            height: thumb.height,
        })
    }
}

/// A cached or freshly encoded grid thumbnail.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GridThumbnail {
    pub jpeg: Vec<u8>,
    pub width: u32,
    pub height: u32,
}

fn read_cached_jpeg(path: &Path) -> Option<GridThumbnail> {
    let jpeg = fs::read(path).ok()?;
    if !jpeg.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return None;
    }
    let (width, height) = jpeg_dimensions(&jpeg).ok()?;
    Some(GridThumbnail { jpeg, width, height })
}

fn cache_file_name(path: &Path, bytes: u64, modified_ms: u64, edge: u32) -> String {
    let mut hasher = Sha256::new();
    hasher.update(path.to_string_lossy().as_bytes());
    hasher.update(b"|");
    hasher.update(bytes.to_string().as_bytes());
    hasher.update(b"|");
    hasher.update(modified_ms.to_string().as_bytes());
    hasher.update(format!("|{edge}|v1").as_bytes());
    let mut name = hex(&hasher.finalize());
    name.push_str(".jpg");
    name
}

fn hex(digest: &[u8]) -> String {
    let mut name = String::with_capacity(digest.len() * 2 + 5);
    for byte in digest {
        name.push(char::from(b"0123456789abcdef"[(byte >> 4) as usize]));
        name.push(char::from(b"0123456789abcdef"[(byte & 0x0f) as usize]));
    }
    name
}

/// Movie extensions the Mac app lists next to photos. Videos are listed, played,
/// rated, and moved to the Trash; they never get a decoded thumbnail or a bird result.
pub const VIDEO_EXTENSIONS: &[&str] = &["mov", "mp4", "m4v", "avi", "mpg", "mpeg", "3gp", "3g2", "mts", "m2ts"];

pub fn is_video_extension(extension: &str) -> bool {
    VIDEO_EXTENSIONS.contains(&extension.to_ascii_lowercase().as_str())
}

fn extension_of(path: &Path) -> Option<String> {
    path.extension()?.to_str().map(|extension| extension.to_ascii_lowercase())
}

fn relative_display(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .components()
        .map(|component| component.as_os_str().to_string_lossy().into_owned())
        .collect::<Vec<_>>()
        .join("/")
}

pub fn modified_unix_ms(metadata: &fs::Metadata) -> u64 {
    metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| u64::try_from(duration.as_millis()).unwrap_or(u64::MAX))
        .unwrap_or(0)
}

/// The file's creation time, which the directory listing already carries. A file
/// system without one answers with an error or with the epoch; both mean unknown.
pub fn created_unix_ms(metadata: &fs::Metadata) -> Option<u64> {
    metadata
        .created()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| u64::try_from(duration.as_millis()).unwrap_or(u64::MAX))
        .filter(|&time| time > 0)
}
