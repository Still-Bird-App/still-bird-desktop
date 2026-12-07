//! Date folders, edited copies, and whole-frame measurements for the desktop window.
//!
//! Organizing follows `DateFolderOrganizer`: files move into `YYYY-MM-DD`
//! folders directly inside the opened folder, or into nested folders such as a
//! bird's order, family, genus and species, with Finder-style names when a
//! name is taken. Nothing is copied, replaced, or deleted, and reviews and bird
//! results follow each file to its new path.

use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use still_core::scanned_review_path;

use crate::{confirm_stamp, file_label, library_for_birds, opened_folder, review_key_for_save, BrowseSession, FileStamp};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrganizeFileIn {
    pub path: String,
    pub bytes: u64,
    pub modified_unix_ms: u64,
    /// The day the window lists the file under: its capture date, or its modification date.
    pub day: String,
}

/// A file and the folder it belongs in, as names of nested folders inside the opened folder,
/// such as `["Passeriformes", "Pycnonotidae"]`.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderFileIn {
    pub path: String,
    pub bytes: u64,
    pub modified_unix_ms: u64,
    pub folder: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct OrganizedMove {
    pub from: String,
    pub to: String,
    pub bytes: u64,
    pub modified_unix_ms: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrganizeOut {
    pub moved: Vec<OrganizedMove>,
    pub failures: Vec<String>,
    /// Folders this batch created, which Undo removes again once they're empty.
    pub created_folders: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreOrganizeIn {
    pub moved: Vec<OrganizedMove>,
    pub created_folders: Vec<String>,
}

fn valid_day(day: &str) -> bool {
    let bytes = day.as_bytes();
    bytes.len() == 10
        && bytes[4] == b'-'
        && bytes[7] == b'-'
        && bytes.iter().enumerate().all(|(index, byte)| index == 4 || index == 7 || byte.is_ascii_digit())
        && (b"01".as_slice()..=b"12".as_slice()).contains(&&bytes[5..7])
        && (b"01".as_slice()..=b"31".as_slice()).contains(&&bytes[8..10])
}

/// A folder name that is the same on macOS and Windows: no separators, no characters Windows
/// refuses, nothing that climbs out of the folder, and no trailing dot or space.
fn valid_folder_name(name: &str) -> bool {
    !name.is_empty()
        && name.chars().count() <= 120
        && name != "."
        && name != ".."
        && !name.starts_with(' ')
        && !name.ends_with(['.', ' '])
        && !name.chars().any(|c| c.is_control() || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|'))
}

/// Counts a broken link as taken; `exists` would follow it.
fn taken(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok()
}

/// Finder-style names: "IMG_0001 2.JPG" when "IMG_0001.JPG" is taken.
pub(crate) fn available_path(folder: &Path, name: &str) -> PathBuf {
    let original = folder.join(name);
    if !taken(&original) {
        return original;
    }
    let (base, extension) = match name.rfind('.') {
        Some(dot) if dot > 0 => (&name[..dot], Some(&name[dot + 1..])),
        _ => (name, None),
    };
    (2..)
        .map(|number| match extension {
            Some(extension) => folder.join(format!("{base} {number}.{extension}")),
            None => folder.join(format!("{base} {number}")),
        })
        .find(|candidate| !taken(candidate))
        .expect("an unused name exists")
}

/// Move files into their date folders inside the opened folder.
pub fn organize_by_date(session: &BrowseSession, files: Vec<OrganizeFileIn>) -> Result<OrganizeOut, String> {
    let files = files
        .into_iter()
        .map(|file| {
            if valid_day(&file.day) {
                Ok(FolderFileIn { path: file.path, bytes: file.bytes, modified_unix_ms: file.modified_unix_ms, folder: vec![file.day] })
            } else {
                Err((file.path, "The date folder name is not a date.".to_string()))
            }
        })
        .collect();
    organize(session, files)
}

/// Move files into nested folders inside the opened folder, such as an order, family, genus
/// and species folder for each bird.
pub fn organize_into_folders(session: &BrowseSession, files: Vec<FolderFileIn>) -> Result<OrganizeOut, String> {
    let files = files
        .into_iter()
        .map(|file| {
            if file.folder.is_empty() || file.folder.len() > 8 || !file.folder.iter().all(|name| valid_folder_name(name)) {
                Err((file.path, "The folder name can't be used.".to_string()))
            } else {
                Ok(file)
            }
        })
        .collect();
    organize(session, files)
}

/// Move each file into its folder, creating the folders it needs. A file already in its
/// folder stays; a name that's taken gets a Finder-style number.
fn organize(session: &BrowseSession, files: Vec<Result<FolderFileIn, (String, String)>>) -> Result<OrganizeOut, String> {
    crate::require_disk_folder(session)?;
    let folder = opened_folder(session)?;
    let root = folder.root().to_path_buf();
    let mut out = OrganizeOut { moved: Vec::new(), failures: Vec::new(), created_folders: Vec::new() };
    let mut moves = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for file in files {
        let file = match file {
            Ok(file) => file,
            Err((path, error)) => {
                out.failures.push(format!("{}: {error}", file_label(&path)));
                continue;
            }
        };
        let label = file_label(&file.path).to_string();
        let result = (|| -> Result<Option<OrganizedMove>, String> {
            let key = review_key_for_save(session, &file.path)?;
            if !seen.insert(key) {
                return Ok(None);
            }
            let source = PathBuf::from(&file.path);
            let target = file.folder.iter().fold(root.clone(), |path, name| path.join(name));
            let parent = fs::canonicalize(source.parent().ok_or("The file has no folder.")?).map_err(|error| error.to_string())?;
            if parent == target {
                return Ok(None);
            }
            let stamp = FileStamp { bytes: file.bytes, modified_unix_ms: file.modified_unix_ms };
            confirm_stamp(&file.path, stamp)
                .map_err(|_| "The file changed since scanning. Scan the folder again before organizing it.".to_string())?;
            let metadata = fs::symlink_metadata(&source)
                .map_err(|_| "The file can't be found. Scan the folder again to update this library.".to_string())?;
            if !metadata.file_type().is_file() {
                return Err("Only regular files are organized.".to_string());
            }
            let mut level = root.clone();
            for name in &file.folder {
                level.push(name);
                match fs::symlink_metadata(&level) {
                    Ok(existing) => {
                        // Never follow a link out of the library.
                        if !existing.file_type().is_dir() {
                            return Err(if file.folder.len() == 1 {
                                "Another item already uses the name of this file's date folder.".to_string()
                            } else {
                                format!("Another item already uses the folder name {name}.")
                            });
                        }
                    }
                    Err(_) => {
                        fs::create_dir(&level).map_err(|error| error.to_string())?;
                        out.created_folders.push(level.to_string_lossy().into_owned());
                    }
                }
            }
            let name = source.file_name().ok_or("The file has no name.")?.to_string_lossy().into_owned();
            let destination = available_path(&target, &name);
            fs::rename(&source, &destination).map_err(|error| error.to_string())?;
            Ok(Some(OrganizedMove {
                from: file.path.clone(),
                to: destination.to_string_lossy().into_owned(),
                bytes: file.bytes,
                modified_unix_ms: file.modified_unix_ms,
            }))
        })();
        match result {
            Ok(Some(moved)) => {
                moves.push((moved.from.clone(), moved.to.clone()));
                out.moved.push(moved);
            }
            Ok(None) => {}
            Err(error) => out.failures.push(format!("{label}: {error}")),
        }
    }
    record_moves(session, &moves, &mut out.failures);
    Ok(out)
}

/// Move organized files back, latest first, then remove date folders this batch created if empty.
pub fn restore_organize(session: &BrowseSession, input: RestoreOrganizeIn) -> Result<OrganizeOut, String> {
    crate::require_disk_folder(session)?;
    let folder = opened_folder(session)?;
    let root = folder.root().to_path_buf();
    let mut out = OrganizeOut { moved: Vec::new(), failures: Vec::new(), created_folders: Vec::new() };
    let mut moves = Vec::new();
    for entry in input.moved.into_iter().rev() {
        let label = file_label(&entry.to).to_string();
        let result = (|| -> Result<(), String> {
            let inside = |path: &str| {
                Path::new(path).parent().and_then(|parent| fs::canonicalize(parent).ok()).is_some_and(|parent| parent.starts_with(&root))
            };
            if !inside(&entry.to) || !inside(&entry.from) {
                return Err("The file is outside the open folder.".to_string());
            }
            confirm_stamp(&entry.to, FileStamp { bytes: entry.bytes, modified_unix_ms: entry.modified_unix_ms })
                .map_err(|_| "The file changed after it was organized, so it was left in its date folder.".to_string())?;
            if taken(Path::new(&entry.from)) {
                return Err("Another file is now at the original location, so this file was left in its date folder.".to_string());
            }
            fs::rename(&entry.to, &entry.from).map_err(|error| error.to_string())
        })();
        match result {
            Ok(()) => {
                moves.push((entry.to.clone(), entry.from.clone()));
                out.moved.push(entry);
            }
            Err(error) => out.failures.push(format!("{label}: {error}")),
        }
    }
    // remove_dir only removes an empty folder, so anything added since stays. Nested folders
    // were created parent first, so the deepest go first.
    for created in input.created_folders.iter().rev() {
        let path = Path::new(created);
        if path.parent().and_then(|parent| fs::canonicalize(parent).ok()).is_some_and(|parent| parent.starts_with(&root)) {
            let _ = fs::remove_dir(path);
        }
    }
    record_moves(session, &moves, &mut out.failures);
    Ok(out)
}

fn record_moves(session: &BrowseSession, moves: &[(String, String)], failures: &mut Vec<String>) {
    if moves.is_empty() {
        return;
    }
    {
        let mut allowed = session.allowed.lock().expect("browse session");
        for (_, to) in moves {
            if let Some(key) = scanned_review_path(to) {
                allowed.insert(key, to.clone());
            }
        }
    }
    {
        let mut stamps = session.stamps.lock().expect("browse session");
        for (from, to) in moves {
            if let Some(stamp) = stamps.get(from).copied() {
                stamps.insert(to.clone(), stamp);
                if let Some(key) = scanned_review_path(to) {
                    stamps.insert(key, stamp);
                }
            }
        }
    }
    let reviews = session.reviews.lock().expect("browse session");
    let moved = library_for_birds(&reviews).and_then(|library| library.move_paths(moves).map_err(|error| error.to_string()));
    if let Err(error) = moved {
        failures.push(format!("The files moved, but their reviews couldn't follow: {error}"));
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportEditIn {
    pub path: String,
    pub edit: still_image::PhotoEdit,
    pub format: still_image::ExportFormat,
    pub destination: String,
    #[serde(default)]
    pub overwrite: bool,
}

fn overwrite_format(path: &Path) -> Option<still_image::ExportFormat> {
    let ext = path.extension()?.to_str()?;
    if ext.eq_ignore_ascii_case("jpg") || ext.eq_ignore_ascii_case("jpeg") {
        Some(still_image::ExportFormat::Jpeg)
    } else if ext.eq_ignore_ascii_case("png") {
        Some(still_image::ExportFormat::Png)
    } else if ext.eq_ignore_ascii_case("tif") || ext.eq_ignore_ascii_case("tiff") {
        Some(still_image::ExportFormat::Tiff)
    } else {
        None
    }
}

/// Save an edited copy, or overwrite a writable original when explicitly requested.
pub fn export_edit(session: &BrowseSession, input: ExportEditIn) -> Result<String, String> {
    review_key_for_save(session, &input.path)?;
    if still_core::is_video_extension(Path::new(&input.path).extension().and_then(|e| e.to_str()).unwrap_or("")) {
        return Err("Videos can't be edited here.".to_string());
    }
    let destination = PathBuf::from(&input.destination);
    if !destination.is_absolute() {
        return Err("Choose where to save the edited copy.".to_string());
    }
    let source = fs::canonicalize(&input.path).map_err(|_| "The original photo could not be read.".to_string())?;
    let same_as_source = fs::canonicalize(&destination).ok().as_deref() == Some(source.as_path());
    if same_as_source {
        if !input.overwrite {
            return Err("Save the edited photo as a copy with a different name.".to_string());
        }
        crate::require_disk_folder(session)?;
        if overwrite_format(&source) != Some(input.format) {
            return Err("Only JPEG, PNG, and TIFF originals can be overwritten in place. Save a copy instead.".to_string());
        }
    }
    let bytes = crate::read_photo_bytes(&input.path)?;
    let encoded = still_image::export_edit(&bytes, &input.edit, input.format).map_err(|error| error.to_string())?;
    let parent = destination.parent().ok_or("Choose where to save the edited copy.")?;
    let result = if input.overwrite {
        save_overwrite(parent, &destination, &encoded)
    } else {
        save_copy(parent, &destination, &encoded)
    };
    if let Err(error) = result {
        if same_as_source {
            return Err(format!("The original photo could not be overwritten: {error}"));
        }
        if error.kind() == io::ErrorKind::AlreadyExists {
            return Err("A file with this name already exists. Choose another name.".to_string());
        }
        return Err(format!("The edited copy could not be saved: {error}"));
    }
    if same_as_source {
        if let Ok(metadata) = fs::metadata(&destination) {
            let stamp = FileStamp {
                bytes: metadata.len(),
                modified_unix_ms: still_core::modified_unix_ms(&metadata),
            };
            let mut stamps = session.stamps.lock().expect("browse session");
            stamps.insert(input.path.clone(), stamp);
            if let Some(key) = scanned_review_path(&input.path) {
                stamps.insert(key, stamp);
            }
            if let Some(key) = scanned_review_path(&source.to_string_lossy()) {
                stamps.insert(key, stamp);
            }
        }
    }
    Ok(destination.to_string_lossy().into_owned())
}

fn save_overwrite(parent: &Path, destination: &Path, encoded: &[u8]) -> io::Result<()> {
    let mut builder = tempfile::Builder::new();
    builder.prefix(".still-edit-").suffix(".part");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = fs::metadata(destination).map(|m| m.permissions().mode() & 0o777).unwrap_or(0o666);
        builder.permissions(fs::Permissions::from_mode(mode));
    }
    let mut temporary = builder.tempfile_in(parent)?;
    temporary.write_all(encoded)?;
    let _ = temporary.as_file().sync_all();
    match temporary.into_temp_path().persist(destination) {
        Ok(()) => return Ok(()),
        Err(error) if unsupported_publish(&error.error) => drop(error),
        Err(error) => return Err(error.error),
    }

    // Some SMB shares refuse renaming over an existing file. Write in place after the temp
    // fallback fails so confirmed overwrites still succeed on those shares.
    fs::write(destination, encoded)
}

fn save_copy(parent: &Path, destination: &Path, encoded: &[u8]) -> io::Result<()> {
    let mut builder = tempfile::Builder::new();
    builder.prefix(".still-edit-").suffix(".part");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(fs::Permissions::from_mode(0o666));
    }
    let mut temporary = builder.tempfile_in(parent)?;
    temporary.write_all(encoded)?;
    match temporary.into_temp_path().persist_noclobber(destination) {
        Ok(()) => return Ok(()),
        Err(error) if unsupported_publish(&error.error) => drop(error),
        Err(error) => return Err(error.error),
    }

    // Some SMB shares support neither exclusive rename nor hard links. Reserve the
    // destination before writing so a competing export can't replace another photo.
    let mut file = fs::File::create_new(destination)?;
    if let Err(error) = file.write_all(encoded) {
        drop(file);
        let _ = fs::remove_file(destination);
        return Err(error);
    }
    Ok(())
}

fn unsupported_publish(error: &io::Error) -> bool {
    // Darwin's ENOTSUP is distinct from EOPNOTSUPP and can map to Uncategorized.
    #[cfg(target_os = "macos")]
    if error.raw_os_error() == Some(libc::ENOTSUP) {
        return true;
    }
    error.kind() == io::ErrorKind::Unsupported
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FrameQuality {
    pub score: i32,
    pub focus_score: i32,
    pub exposure_score: i32,
}

/// Whole-frame sharpness and exposure, for burst frames without a bird box.
pub fn measure_photo(session: &BrowseSession, path: &str) -> Result<FrameQuality, String> {
    review_key_for_save(session, path)?;
    let bytes = crate::read_photo_bytes(path)?;
    let decoded = still_image::decode_rgb(&bytes, still_core::QUALITY_LONG_EDGE).map_err(|error| error.to_string())?;
    let quality = still_core::quality_from_metrics(
        &still_image::measure_rgb(&decoded.image),
        decoded.source_width,
        decoded.source_height,
        None,
    );
    Ok(FrameQuality { score: quality.score, focus_score: quality.focus_score, exposure_score: quality.exposure_score })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn day_names_must_be_dates() {
        assert!(valid_day("2024-05-01"));
        for bad in ["2024-5-01", "2024-13-01", "2024-05-32", "../escape", "2024-05-01/x", ""] {
            assert!(!valid_day(bad), "{bad}");
        }
    }

    #[test]
    fn taken_names_get_a_number_like_finder() {
        let root = std::env::temp_dir().join(format!("still-organize-names-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        assert_eq!(available_path(&root, "IMG_1.JPG"), root.join("IMG_1.JPG"));
        fs::write(root.join("IMG_1.JPG"), b"x").unwrap();
        assert_eq!(available_path(&root, "IMG_1.JPG"), root.join("IMG_1 2.JPG"));
        fs::write(root.join("IMG_1 2.JPG"), b"x").unwrap();
        assert_eq!(available_path(&root, "IMG_1.JPG"), root.join("IMG_1 3.JPG"));
        assert_eq!(available_path(&root, "README"), root.join("README"));
        let _ = fs::remove_dir_all(&root);
    }
}
