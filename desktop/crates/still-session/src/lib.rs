//! One desktop browsing session: the folder the window opened, its saved
//! reviews, thumbnails, bird identification, and Trash moves.
//!
//! The Electron engine calls these methods to read and write the Still library.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

mod identify;
pub mod organize;
mod scan;
mod system_trash;
pub mod trash_cmd;

#[cfg(any(windows, test))]
mod recycle_info;

use base64::Engine;
use still_core::{
    annotate_insight, file_stamp, insights_for_photos, scanned_review_path, BirdSpecies, GridThumbnail,
    OpenedFolder, PhotoReview, ReviewLibrary, ReviewMark, ScannedPhoto, ThumbnailStore,
};

use identify::BirdEngine;
pub use identify::AnalysisMode;
pub use scan::{ScanPhase, ScanProgress, ScanTimeField, ScanTimeFilter};

pub(crate) struct ReviewStore {
    library: Option<ReviewLibrary>,
    open_error: Option<String>,
}

pub struct BrowseSession {
    operation: Mutex<()>,
    folder: Mutex<Option<OpenedFolder>>,
    /// Review keys the window has scanned and their original paths in the grid.
    allowed: Mutex<HashMap<String, String>>,
    reviews: Mutex<ReviewStore>,
    /// Original path to its system-Trash path, for session undo.
    trashed: Mutex<HashMap<String, PathBuf>>,
    stamps: Mutex<HashMap<String, FileStamp>>,
    bird: Mutex<BirdEngine>,
    /// The current region's species list, keyed by region. `None` until the first lookup;
    /// an empty list means the species file was missing.
    names: Mutex<Option<(String, Option<still_core::CatalogListing>)>>,
    thumbnails: ThumbnailStore,
    /// The newest scan's number. A scan stops once it is no longer the newest.
    scan_ticket: AtomicU64,
    /// The scan asked to finish with the photos it has, by its number.
    stop_ticket: AtomicU64,
    /// The folder of the scan in flight, once the window shows photos of it.
    showing: Mutex<Option<OpenedFolder>>,
}

#[derive(Clone, Copy)]
struct FileStamp {
    bytes: u64,
    modified_unix_ms: u64,
}

impl Default for BrowseSession {
    fn default() -> Self {
        Self::new()
    }
}

impl BrowseSession {
    /// Serialize operations that depend on the open folder through their final save.
    pub fn folder_operation(&self) -> std::sync::MutexGuard<'_, ()> {
        self.operation.lock().expect("folder operation")
    }

    /// The default library and thumbnail cache, or `STILL_LIBRARY` and `STILL_THUMBNAIL_DIR`.
    pub fn new() -> Self {
        Self::at(&library_path(), thumbnail_directory())
    }

    /// A session on an explicit library file and thumbnail folder.
    pub fn at(library: &Path, thumbnails: PathBuf) -> Self {
        Self {
            operation: Mutex::new(()),
            folder: Mutex::new(None),
            allowed: Mutex::new(HashMap::new()),
            reviews: Mutex::new(open_review_store(library)),
            trashed: Mutex::new(HashMap::new()),
            stamps: Mutex::new(HashMap::new()),
            bird: Mutex::new(BirdEngine::new()),
            names: Mutex::new(None),
            thumbnails: ThumbnailStore::new(thumbnails),
            scan_ticket: AtomicU64::new(0),
            stop_ticket: AtomicU64::new(0),
            showing: Mutex::new(None),
        }
    }
}

fn thumbnail_directory() -> PathBuf {
    if let Some(path) = std::env::var_os("STILL_THUMBNAIL_DIR") {
        return PathBuf::from(path);
    }
    dirs::cache_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join("local.still.photo-sorter")
        .join("DesktopThumbnails")
}

fn library_path() -> PathBuf {
    if let Some(path) = std::env::var_os("STILL_LIBRARY") {
        return PathBuf::from(path);
    }
    dirs::data_dir()
        .or_else(dirs::home_dir)
        .unwrap_or_else(std::env::temp_dir)
        .join("Still")
        .join("library.sqlite")
}

fn open_review_store(path: &Path) -> ReviewStore {
    match ReviewLibrary::open_read_write(path) {
        Ok(library) => ReviewStore {
            library: Some(library),
            open_error: None,
        },
        Err(error) => ReviewStore {
            library: None,
            open_error: Some(error.to_string()),
        },
    }
}

/// How many saved reviews a Still library contains. The webview sends a path
/// the user picked; this does not search the disk on its own.
pub fn library_review_count(path: &str) -> Result<usize, String> {
    let library = ReviewLibrary::open_read_only(Path::new(path)).map_err(|error| error.to_string())?;
    library.load_reviews().map(|reviews| reviews.len()).map_err(|error| error.to_string())
}

/// Folder passed in by `STILL_BROWSE_FOLDER`, used to open the window on a known directory.
pub fn startup_folder() -> Option<String> {
    let path = std::env::var("STILL_BROWSE_FOLDER").ok()?;
    let path = PathBuf::from(path);
    path.is_dir().then(|| path.to_string_lossy().into_owned())
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewedPhoto {
    name: String,
    relative_path: String,
    path: String,
    bytes: u64,
    modified_unix_ms: u64,
    /// When the file was created, where the file system says.
    #[serde(skip_serializing_if = "Option::is_none")]
    created_unix_ms: Option<u64>,
    extension: String,
    rating: u8,
    mark: String,
    width: u32,
    height: u32,
    captured_at: Option<String>,
    /// `photo` or `video`.
    media: &'static str,
    camera: Option<String>,
    lens: Option<String>,
    latitude: Option<f64>,
    longitude: Option<f64>,
    /// Seconds, when the library that listed a video knows its length.
    #[serde(skip_serializing_if = "Option::is_none")]
    duration: Option<f64>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanResult {
    #[serde(skip_serializing_if = "Vec::is_empty")]
    missing_image_extensions: Vec<still_image::ImageExtension>,
    photos: Vec<ReviewedPhoto>,
    review_warning: Option<String>,
    birds: Vec<still_core::BirdInsight>,
    #[serde(skip_serializing_if = "Option::is_none")]
    analysis_summary: Option<scan::AnalysisSummary>,
    /// Photos a stopped scan had not finished. They are left out of `photos`.
    #[serde(skip_serializing_if = "is_zero")]
    unscanned: usize,
}

fn is_zero(count: &usize) -> bool {
    *count == 0
}

/// Photos a running scan has finished with, sent ahead of its result so the
/// window can show them while the rest are still being read.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanPhotos {
    photos: Vec<ReviewedPhoto>,
    birds: Vec<still_core::BirdInsight>,
}

#[cfg(test)]
#[test]
fn scan_serializes_only_missing_extensions_for_the_renderer() {
    use still_image::ImageExtension::{Heif, Raw};
    let mut scan = ScanResult {
        photos: Vec::new(),
        birds: Vec::new(),
        analysis_summary: None,
        review_warning: None,
        missing_image_extensions: Vec::new(),
        unscanned: 0,
    };
    assert!(serde_json::to_value(&scan).unwrap().get("unscanned").is_none());
    let payload = serde_json::to_value(&scan).unwrap();
    assert!(payload.get("missingImageExtensions").is_none());
    scan.missing_image_extensions = vec![Heif, Raw];
    let payload = serde_json::to_value(scan).unwrap();
    assert_eq!(payload["missingImageExtensions"], serde_json::json!(["heif", "raw"]));
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderInspection {
    canonical_path: String,
    is_first_open: bool,
    is_network_folder: bool,
    confirmed_region: Option<String>,
    quality_ready: bool,
    species_ready: bool,
}

pub fn inspect_folder(session: &BrowseSession, path: &str) -> Result<FolderInspection, String> {
    let folder = OpenedFolder::open(Path::new(path)).map_err(|error| error.to_string())?;
    let canonical_path = folder.root().to_string_lossy().into_owned();
    let reviews = session.reviews.lock().expect("browse session");
    let library = library_for_birds(&reviews)?;
    let region = library.folder_bird_region(&canonical_path).map_err(|error| error.to_string())?;
    let is_first_open = region.is_none() && !session.thumbnails.scan_cache_path(folder.root()).exists()
        && !library.has_opened_folder(&canonical_path).map_err(|error| error.to_string())?;
    Ok(FolderInspection {
        canonical_path, is_first_open, is_network_folder: system_trash::is_network_folder(folder.root()),
        confirmed_region: region.filter(|stem| !identify::removed_region(stem)),
        quality_ready: identify::model_directory(false).is_some(),
        species_ready: identify::model_directory(true).is_some(),
    })
}

/// Scan a folder the user chose and allow thumbnails only inside it.
/// Saved ratings and marks for those paths are included when the library opens.
pub fn scan_folder(session: &BrowseSession, path: &str) -> Result<ScanResult, String> {
    scan_folder_observed(session, path, &|_| {})
}

/// Stop the scan in flight, if any. The session keeps the folder it had.
pub fn cancel_scan(session: &BrowseSession) {
    begin_scan(session);
}

/// Finish the scan in flight with the photos it has finished so far; they become
/// the open folder, and the next scan picks up the rest. A scan that has
/// finished none is cancelled instead.
pub fn stop_scan(session: &BrowseSession) {
    let _folder = session.folder.lock().expect("browse session");
    session.stop_ticket.store(session.scan_ticket.load(Ordering::SeqCst), Ordering::SeqCst);
}

/// Reserve the ticket before the worker queues for the open-folder operation.
pub fn begin_scan(session: &BrowseSession) -> u64 {
    let _folder = session.folder.lock().expect("browse session");
    session.scan_ticket.fetch_add(1, Ordering::SeqCst) + 1
}

/// `scan_folder`, reporting how far it is. A slow disk or network share can
/// take minutes, so the window shows the count instead of a frozen label.
/// Starting another scan, or `cancel_scan`, stops this one with an error and
/// leaves the session on the folder it had.
pub fn scan_folder_observed(
    session: &BrowseSession,
    path: &str,
    report: &(dyn Fn(ScanProgress) + Sync),
) -> Result<ScanResult, String> {
    scan_folder_with_ticket(session, begin_scan(session), path, None, None, None, report, &|_| {})
}

/// What is saved about a folder's photos, for showing them before their scan ends.
struct Known {
    reviews: HashMap<String, PhotoReview>,
    birds: HashMap<String, still_core::StoredBird>,
    species: Option<Vec<BirdSpecies>>,
    catalog: Option<String>,
}

impl Known {
    fn load(session: &BrowseSession, canonical_path: &str, chosen_region: Option<&str>) -> Self {
        let (reviews, birds, _) = load_saved(session);
        let listing = folder_listing(session, canonical_path, chosen_region);
        let catalog = listing.as_ref().map(|listing| still_core::result_id(&listing.id));
        Self {
            reviews: reviews.into_iter().map(|review| (review.path.clone(), review)).collect(),
            birds: birds.into_iter()
                .map(|row| (row.identification.path.clone(), identify::for_catalog(row, catalog.as_deref())))
                .collect(),
            species: listing.map(|listing| listing.species),
            catalog,
        }
    }

    /// `analyzed` says the running scan has just saved this photo's result.
    fn insight(&self, session: &BrowseSession, photo: &ScannedPhoto, analyzed: bool) -> Option<still_core::BirdInsight> {
        let key = scanned_review_path(&photo.path)?;
        let fresh;
        let stored = if analyzed {
            let reviews = session.reviews.lock().expect("browse session");
            let row = reviews.library.as_ref()?.bird_cache_for_path(&key).ok()??;
            fresh = identify::for_catalog(row, self.catalog.as_deref());
            &fresh
        } else {
            self.birds.get(&key)?
        };
        let mut insight = still_core::insight_for_file(stored, photo.bytes, photo.modified_unix_ms)?;
        insight.path = photo.path.clone();
        Some(insight)
    }
}

/// Forgets the folder a scan was showing photos of when the scan ends. By then
/// it is the open folder, or the scan failed and the window leaves it.
struct ShowingUntilDone<'a>(&'a BrowseSession);

impl Drop for ShowingUntilDone<'_> {
    fn drop(&mut self) {
        *self.0.showing.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
    }
}

/// `time_filter` narrows the scan to the photos created, modified, or taken
/// between two days. The session then knows only those photos, as if the folder
/// held no others. A file outside a file-date filter is never opened; by capture
/// date each header is read (or recalled from the last scan) to decide.
///
/// `show` is handed the photos the scan has finished with while it reads the
/// rest. From then on their thumbnails, previews, and details are served and
/// their reviews can be saved, though the folder opens only when the scan ends.
/// `stop_scan` ends it early, with those photos as the folder.
#[allow(clippy::too_many_arguments)]
pub fn scan_folder_with_ticket(
    session: &BrowseSession,
    ticket: u64,
    path: &str,
    analysis_mode: Option<AnalysisMode>,
    region: Option<&str>,
    time_filter: Option<&ScanTimeFilter>,
    report: &(dyn Fn(ScanProgress) + Sync),
    show: &(dyn Fn(ScanPhotos) + Sync),
) -> Result<ScanResult, String> {
    let _operation = session.folder_operation();
    let _showing = ShowingUntilDone(session);
    let newest = &session.scan_ticket;
    let cancelled = move || newest.load(Ordering::SeqCst) != ticket;
    let stopped = || session.stop_ticket.load(Ordering::SeqCst) == ticket;
    let halted = || cancelled() || stopped();
    let cancelled_error = || still_core::BrowseError::Cancelled.to_string();
    if halted() { return Err(cancelled_error()); }
    let time_filter = ScanTimeFilter::checked(time_filter)?;
    let folder = OpenedFolder::open(Path::new(path)).map_err(|error| error.to_string())?;
    report(ScanProgress { phase: ScanPhase::Listing, done: 0, total: 0 });
    let throttle = scan::Throttle::new();
    let mut photos = folder
        .scan_observed(&mut |found| {
            if throttle.ready() {
                report(ScanProgress { phase: ScanPhase::Listing, done: found, total: 0 });
            }
            !halted()
        })
        .map_err(|error| error.to_string())?;
    if let Some(filter) = time_filter {
        // The listing carries both file dates, so nothing outside them is opened below.
        photos.retain(|photo| filter.includes_file(photo));
    }
    let cache_path = session.thumbnails.scan_cache_path(folder.root());
    let canonical_path = folder.root().to_string_lossy().into_owned();
    let mut chosen_region = None;
    if analysis_mode.is_some_and(|mode| mode.species()) {
        let reviews = session.reviews.lock().expect("browse session");
        chosen_region = match region {
            Some(stem) => Some(stem.to_owned()),
            None => library_for_birds(&reviews)?.folder_bird_region(&canonical_path).map_err(|error| error.to_string())?,
        };
    }
    let capture = time_filter.filter(|filter| filter.by_capture());
    let known = std::sync::OnceLock::new();
    let hand_over = |batch: Vec<scan::ReadyPhoto>| {
        if cancelled() { return; }
        let known = known.get_or_init(|| Known::load(session, &canonical_path, chosen_region.as_deref()));
        let mut ready = ScanPhotos { photos: Vec::with_capacity(batch.len()), birds: Vec::new() };
        for item in batch {
            let taken = item.facts.as_ref().and_then(|facts| facts.captured_at.as_deref());
            if capture.is_some_and(|filter| !filter.includes_capture(taken)) { continue; }
            let photo = &photos[item.index];
            ready.birds.extend(known.insight(session, photo, item.analyzed));
            ready.photos.push(reviewed_photo(photo.clone(), item.facts, &known.reviews, None));
        }
        if ready.photos.is_empty() { return; }
        if let Some(species) = &known.species {
            still_core::annotate_insights(&mut ready.birds, species);
        }
        {
            let mut allowed = session.allowed.lock().expect("browse session");
            for photo in &ready.photos {
                if let Some(key) = scanned_review_path(&photo.path) {
                    allowed.insert(key, photo.path.clone());
                }
            }
        }
        *session.showing.lock().expect("browse session") = Some(folder.clone());
        show(ready);
    };
    let ready = scan::Ready::new(photos.len(), &hand_over);
    let (facts, analysis_summary) = if let Some(mode) = analysis_mode {
        let stem = chosen_region.as_deref().unwrap_or("");
        let status = session.bird.lock().expect("browse session").status(mode, stem);
        if !status.ready { return Err(status.detail); }
        let (facts, summary) = scan::read_and_analyze(session, &photos, &cache_path, mode, stem, time_filter, &|path| fs::read(path), &halted, report, &ready)?;
        (facts, Some(summary))
    } else {
        (scan::read_facts(&photos, &cache_path, time_filter.is_some(), &halted, report, &ready), None)
    };
    let finished = ready.into_done();
    if cancelled() { return Err(cancelled_error()); }
    let listed = photos.len();
    let (photos, facts): (Vec<_>, Vec<_>) = if stopped() {
        // Nothing finished means nothing to keep: the window stays where it was.
        if !finished.contains(&true) { return Err(cancelled_error()); }
        photos.into_iter().zip(facts).zip(finished).filter(|(_, finished)| *finished).map(|(photo, _)| photo).unzip()
    } else {
        (photos, facts)
    };
    let unscanned = listed - photos.len();
    let (photos, facts) = match capture {
        Some(filter) => photos.into_iter().zip(facts)
            .filter(|(_, facts)| filter.includes_capture(facts.as_ref().and_then(|facts| facts.captured_at.as_deref())))
            .unzip(),
        None => (photos, facts),
    };
    finish_scan(session, folder, photos, facts, None, chosen_region, analysis_summary, Some(&cache_path), unscanned, &cancelled)
}

/// One photo the owner of a listed library reports: an asset in the system photo library.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListedPhotoIn {
    /// Where the original is kept once fetched, relative to the library root.
    relative_path: String,
    name: String,
    /// Size and date of the version the library holds; together they change when the photo is edited.
    bytes: u64,
    modified_unix_ms: u64,
    #[serde(default)]
    width: u32,
    #[serde(default)]
    height: u32,
    captured_at: Option<String>,
    latitude: Option<f64>,
    longitude: Option<f64>,
    /// The library's own favorite flag, which the Favorite mark follows.
    #[serde(default)]
    favorite: bool,
    /// Seconds, for a video.
    duration: Option<f64>,
}

/// Open an album of a listed library: `photos` come from the library's owner
/// instead of a directory read, and their originals may not be on disk yet.
/// `folder` names the album; `root` holds the originals of every album.
pub fn scan_listed_with_ticket(
    session: &BrowseSession,
    ticket: u64,
    folder: &str,
    root: &str,
    listed: Vec<ListedPhotoIn>,
) -> Result<ScanResult, String> {
    let _operation = session.folder_operation();
    let newest = &session.scan_ticket;
    let cancelled = move || newest.load(Ordering::SeqCst) != ticket;
    if cancelled() { return Err(still_core::BrowseError::Cancelled.to_string()); }
    let folder = OpenedFolder::open_listed(Path::new(root), Path::new(folder)).map_err(|error| error.to_string())?;
    let mut photos = Vec::with_capacity(listed.len());
    let mut facts = Vec::with_capacity(listed.len());
    let mut favorites = Vec::with_capacity(listed.len());
    let mut seen = std::collections::HashSet::new();
    for item in listed {
        let Some(photo) = folder.listed_photo(&item.relative_path, &item.name, item.bytes, item.modified_unix_ms) else { continue };
        if !seen.insert(photo.path.clone()) { continue; }
        photos.push(photo);
        favorites.push(item.favorite);
        facts.push(Some(scan::PhotoFacts {
            width: item.width,
            height: item.height,
            captured_at: item.captured_at,
            camera: None,
            lens: None,
            latitude: item.latitude,
            longitude: item.longitude,
            duration: item.duration,
        }));
    }
    finish_scan(session, folder, photos, facts, Some(favorites), None, None, None, 0, &cancelled)
}

/// Saved reviews and bird results, and why the reviews could not be read.
fn load_saved(session: &BrowseSession) -> (Vec<PhotoReview>, Vec<still_core::StoredBird>, Option<String>) {
    let reviews = session.reviews.lock().expect("browse session");
    match reviews.library.as_ref() {
        Some(library) => match library.load_reviews() {
            Ok(rows) => (rows, library.load_bird_cache().unwrap_or_default(), None),
            Err(error) => (Vec::new(), Vec::new(), Some(error.to_string())),
        },
        None => (
            Vec::new(),
            Vec::new(),
            reviews
                .open_error
                .clone()
                .or_else(|| Some("The review database is unavailable.".to_string())),
        ),
    }
}

/// The species list a folder's bird results are read against: the region the
/// scan chose, else the folder's own, else the current one.
fn folder_listing(session: &BrowseSession, canonical_path: &str, chosen_region: Option<&str>) -> Option<still_core::CatalogListing> {
    // Species depends on the region; detector geometry and quality do not.
    let target_region = chosen_region.map(str::to_owned).or_else(|| {
        let reviews = session.reviews.lock().expect("browse session");
        reviews.library.as_ref()?.folder_bird_region(canonical_path).ok().flatten()
            .filter(|stem| !identify::removed_region(stem))
    }).or_else(|| identify::current_region().ok());
    // A pack downloaded since the last lookup changes what the same region loads.
    *session.names.lock().expect("species names") = None;
    target_region.and_then(|stem| listing_for_region(session, stem))
}

/// Join scanned photos with their saved reviews and bird results, then make
/// the folder the session's open one.
#[allow(clippy::too_many_arguments)]
fn finish_scan(
    session: &BrowseSession,
    folder: OpenedFolder,
    photos: Vec<ScannedPhoto>,
    facts: Vec<Option<scan::PhotoFacts>>,
    favorites: Option<Vec<bool>>,
    chosen_region: Option<String>,
    analysis_summary: Option<scan::AnalysisSummary>,
    cache_path: Option<&Path>,
    unscanned: usize,
    cancelled: &dyn Fn() -> bool,
) -> Result<ScanResult, String> {
    let cancelled_error = || still_core::BrowseError::Cancelled.to_string();
    let canonical_path = folder.identity().to_string_lossy().into_owned();
    if cancelled() { return Err(cancelled_error()); }
    let (saved, stored_birds, review_warning) = load_saved(session);
    let listing = folder_listing(session, &canonical_path, chosen_region.as_deref());
    let current = listing.as_ref().map(|listing| still_core::result_id(&listing.id));
    let stored_birds: Vec<_> = stored_birds.into_iter()
        .map(|row| identify::for_catalog(row, current.as_deref())).collect();
    let mut birds = insights_for_photos(&photos, &stored_birds);
    if let Some(listing) = listing {
        still_core::annotate_insights(&mut birds, &listing.species);
    }
    let saved: std::collections::HashMap<String, PhotoReview> =
        saved.into_iter().map(|review| (review.path.clone(), review)).collect();
    let mut favorites = favorites.map(Vec::into_iter);
    let photos: Vec<_> = photos
        .into_iter()
        .zip(facts)
        .map(|(photo, facts)| reviewed_photo(photo, facts, &saved, favorites.as_mut().and_then(Iterator::next)))
        .collect();
    let missing_image_extensions = still_image::missing_image_extensions(photos.iter()
        .take_while(|_| !cancelled())
        .map(|photo| (photo.path.as_str(), photo.extension.as_str())));
    let opened_warning = {
        let mut active = session.folder.lock().expect("browse session");
        if cancelled() { return Err(cancelled_error()); }
        let reviews = session.reviews.lock().expect("browse session");
        if let Some(region) = chosen_region {
            library_for_birds(&reviews)?.set_folder_bird_region(&canonical_path, &region).map_err(|error| error.to_string())?;
        }
        let warning = reviews.library.as_ref().and_then(|db| db.mark_folder_opened(&canonical_path).err());
        if let Some(cache_path) = cache_path {
            let _ = fs::rename(cache_path.with_extension("partial"), cache_path);
        }
        *active = Some(folder);
        warning.map(|error| error.to_string())
    };
    {
        let mut allowed = session.allowed.lock().expect("browse session");
        for photo in &photos {
            if let Some(key) = scanned_review_path(&photo.path) {
                allowed.insert(key, photo.path.clone());
            }
        }
    }
    session.trashed.lock().expect("browse session").clear();
    {
        let mut stamps = session.stamps.lock().expect("browse session");
        stamps.clear();
        for photo in &photos {
            let stamp = FileStamp {
                bytes: photo.bytes,
                modified_unix_ms: photo.modified_unix_ms,
            };
            stamps.insert(photo.path.clone(), stamp);
            if let Some(key) = scanned_review_path(&photo.path) {
                stamps.insert(key, stamp);
            }
        }
    }
    Ok(ScanResult {
        missing_image_extensions,
        photos,
        review_warning: review_warning.or(opened_warning),
        birds,
        analysis_summary,
        unscanned,
    })
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BirdStatusDto {
    ready: bool,
    detail: String,
}

/// Whether the ONNX models and the selected species list are on disk.
/// This does not load the models.
pub fn bird_identifier_status(session: &BrowseSession) -> BirdStatusDto {
    bird_analysis_status(session, AnalysisMode::Both)
}

pub fn bird_analysis_status(session: &BrowseSession, mode: AnalysisMode) -> BirdStatusDto {
    let status = session.bird.lock().expect("browse session").status(mode, &session_region(session).unwrap_or_default());
    BirdStatusDto {
        ready: status.ready,
        detail: status.detail,
    }
}

/// Identify one scanned photo and store the species and technical score.
/// Calls run one at a time. The window walks the folder and can stop between photos.
pub fn identify_photo(session: &BrowseSession, path: &str) -> Result<still_core::BirdInsight, String> {
    analyze_photo(session, path, AnalysisMode::Both)
}

pub fn analyze_photo(session: &BrowseSession, path: &str, mode: AnalysisMode) -> Result<still_core::BirdInsight, String> {
    if is_video_path(path) {
        return Err(format!("{} is a video. Videos are not identified.", file_label(path)));
    }
    let region = session_region(session)?;
    if mode != AnalysisMode::Best && confirmed_region(session)?.is_none() {
        return Err("Choose a bird region for this folder before identifying photos.".to_string());
    }
    let storage_path = review_key_for_save(session, path)?;
    let stamp = {
        let stamps = session.stamps.lock().expect("browse session");
        stamps
            .get(path)
            .copied()
            .or_else(|| stamps.get(&storage_path).copied())
            .ok_or_else(|| "Open the photo's folder before identifying it.".to_string())?
    };
    confirm_scanned(session, path, stamp)?;
    if stamp.bytes > 96 * 1024 * 1024 {
        return Err(format!("{} is too large to identify in this version.", file_label(path)));
    }
    let bytes = std::fs::read(path).map_err(|_| format!("{} could not be read.", file_label(path)))?;
    confirm_scanned(session, path, stamp)?;
    let previous = {
        let reviews = session.reviews.lock().expect("browse session");
        reviews.library.as_ref().and_then(|library| library.bird_cache_for_path(&storage_path).ok().flatten())
            .filter(|row| still_core::insight_for_file(row, stamp.bytes, stamp.modified_unix_ms).is_some())
    };
    let current = species_listing(session).map(|listing| still_core::result_id(&listing.id));
    let previous = previous.map(|row| identify::for_catalog(row, current.as_deref()));
    let identified = session.bird.lock().expect("browse session").identify(
        &bytes,
        &storage_path,
        path,
        stamp.bytes,
        stamp.modified_unix_ms,
        mode,
        previous.as_ref(),
        &region,
    )?;
    confirm_scanned(session, path, stamp)?;
    let reviews = session.reviews.lock().expect("browse session");
    let library = reviews.library.as_ref().ok_or_else(|| {
        reviews
            .open_error
            .clone()
            .unwrap_or_else(|| "The review database is unavailable.".to_string())
    })?;
    let saved = library
        .save_bird_cache(&identified.record, identified.quality.as_ref())
        .map_err(|error| error.to_string())?;
    drop(reviews);
    insight_for_saved(session, path, saved, identified.quality, stamp)
}

fn insight_for_saved(
    session: &BrowseSession,
    path: &str,
    record: still_core::BirdIdentificationRecord,
    quality: Option<still_core::QualityRecord>,
    stamp: FileStamp,
) -> Result<still_core::BirdInsight, String> {
    let stored = still_core::StoredBird { identification: record, quality };
    let mut insight = still_core::insight_for_file(&stored, stamp.bytes, stamp.modified_unix_ms)
        .ok_or_else(|| "the bird result could not be saved for this photo.".to_string())?;
    insight.path = path.to_string();
    if let Some(species) = species_names(session) {
        annotate_insight(&mut insight, &species);
    }
    Ok(insight)
}

/// `confirm_stamp` for a scanned photo. A listed library's stamp describes
/// the version its owner holds, and the owner fetches that version to disk, so
/// there is no second fact on disk to compare it with.
fn confirm_scanned(session: &BrowseSession, path: &str, stamp: FileStamp) -> Result<(), String> {
    let listed = session.folder.lock().expect("browse session").as_ref().is_some_and(OpenedFolder::is_listed);
    if listed { Ok(()) } else { confirm_stamp(path, stamp) }
}

fn confirm_stamp(path: &str, stamp: FileStamp) -> Result<(), String> {
    let (bytes, modified_unix_ms) = file_stamp(Path::new(path))?;
    if bytes != stamp.bytes || modified_unix_ms != stamp.modified_unix_ms {
        return Err(format!("{} changed after it was scanned.", file_label(path)));
    }
    Ok(())
}

fn file_label(path: &str) -> &str {
    path.rsplit(['/', '\\']).next().filter(|name| !name.is_empty()).unwrap_or(path)
}

fn species_listing(session: &BrowseSession) -> Option<still_core::CatalogListing> {
    listing_for_region(session, session_region(session).ok()?)
}

fn listing_for_region(session: &BrowseSession, stem: String) -> Option<still_core::CatalogListing> {
    let mut slot = session.names.lock().expect("species names");
    if slot.as_ref().is_none_or(|(loaded, _)| loaded != &stem) {
        let listing = identify::load_listing(&stem).ok().filter(|listing| !listing.species.is_empty());
        *slot = Some((stem, listing));
    }
    slot.as_ref()?.1.clone()
}

fn species_names(session: &BrowseSession) -> Option<Vec<BirdSpecies>> {
    species_listing(session).map(|listing| listing.species)
}

/// Pixel size and camera EXIF, distinguishing missing metadata from an unreadable format.
pub fn photo_details(session: &BrowseSession, path: &str) -> Result<still_image::CameraInfo, String> {
    review_key_for_save(session, path)?;
    let bytes = read_photo_bytes(path)?;
    Ok(still_image::camera_info(&bytes))
}

fn read_photo_bytes(path: &str) -> Result<Vec<u8>, String> {
    let metadata = fs::metadata(path).map_err(|_| format!("{} could not be read.", file_label(path)))?;
    if metadata.len() > 96 * 1024 * 1024 {
        return Err(format!("{} is too large to read in this version.", file_label(path)));
    }
    fs::read(path).map_err(|_| format!("{} could not be read.", file_label(path)))
}

/// `favorite` is the listed library's own flag. It decides between Favorite
/// and no mark, because the library is where that choice is kept; a Trash
/// mark exists only here and stays.
fn reviewed_photo(
    photo: ScannedPhoto,
    facts: Option<scan::PhotoFacts>,
    saved: &std::collections::HashMap<String, PhotoReview>,
    favorite: Option<bool>,
) -> ReviewedPhoto {
    let video = still_core::is_video_extension(&photo.extension);
    let facts = facts.unwrap_or_default();
    let review = scanned_review_path(&photo.path).and_then(|key| saved.get(&key));
    let saved_mark = review.map(|review| review.mark).unwrap_or(ReviewMark::None);
    let mark = match favorite {
        Some(_) if saved_mark == ReviewMark::Trash => ReviewMark::Trash,
        Some(true) => ReviewMark::Keep,
        Some(false) => ReviewMark::None,
        None => saved_mark,
    };
    ReviewedPhoto {
        width: facts.width,
        height: facts.height,
        media: if video { "video" } else { "photo" },
        camera: facts.camera,
        lens: facts.lens,
        latitude: facts.latitude,
        longitude: facts.longitude,
        captured_at: facts.captured_at,
        name: photo.name,
        relative_path: photo.relative_path,
        path: photo.path,
        bytes: photo.bytes,
        modified_unix_ms: photo.modified_unix_ms,
        created_unix_ms: photo.created_unix_ms,
        extension: photo.extension,
        rating: review.map(|review| review.rating).unwrap_or(0),
        mark: mark.as_str().to_string(),
        duration: facts.duration,
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThumbnailDto {
    jpeg_base64: String,
    width: u32,
    height: u32,
}

fn opened_folder(session: &BrowseSession) -> Result<OpenedFolder, String> {
    session
        .folder
        .lock()
        .expect("browse session")
        .clone()
        .ok_or_else(|| "Open a folder first.".to_string())
}

/// The folder `path` is shown from: the one a running scan already shows
/// photos of when the path is inside it, and the open folder otherwise.
fn folder_showing(session: &BrowseSession, path: &str) -> Result<OpenedFolder, String> {
    let showing = session.showing.lock().expect("browse session").clone();
    match showing {
        Some(folder) if Path::new(path).starts_with(folder.root()) => Ok(folder),
        _ => opened_folder(session),
    }
}

fn thumbnail_dto(thumb: GridThumbnail) -> ThumbnailDto {
    ThumbnailDto {
        jpeg_base64: base64::engine::general_purpose::STANDARD.encode(thumb.jpeg),
        width: thumb.width,
        height: thumb.height,
    }
}

/// JPEG thumbnail for one photo in the folder most recently scanned, or in the
/// one a running scan already shows.
pub fn photo_thumbnail(session: &BrowseSession, path: &str) -> Result<ThumbnailDto, String> {
    let folder = folder_showing(session, path)?;
    let thumb = folder
        .thumbnail(&session.thumbnails, Path::new(path))
        .map_err(|error| error.to_string())?;
    Ok(thumbnail_dto(thumb))
}

/// Larger JPEG for the review preview of one photo in the open folder.
pub fn photo_preview(session: &BrowseSession, path: &str) -> Result<ThumbnailDto, String> {
    let folder = folder_showing(session, path)?;
    let thumb = folder
        .preview(&session.thumbnails, Path::new(path))
        .map_err(|error| error.to_string())?;
    Ok(thumbnail_dto(thumb))
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RegionPreviewDto {
    jpeg_base64: String,
    source: still_image::RegionSource,
    source_width: u32,
    source_height: u32,
    width: u32,
    height: u32,
    pixel_rect: [u32; 4],
}

pub fn photo_region_preview(session: &BrowseSession, path: &str, region: [f64; 4], viewport: Option<[u32; 2]>) -> Result<RegionPreviewDto, String> {
    let detail = folder_showing(session, path)?.region_preview(Path::new(path), region, viewport)
        .map_err(|error| error.to_string())?;
    Ok(RegionPreviewDto {
        jpeg_base64: base64::engine::general_purpose::STANDARD.encode(detail.jpeg),
        source: detail.source,
        source_width: detail.source_width,
        source_height: detail.source_height,
        width: detail.pixel_rect[2],
        height: detail.pixel_rect[3],
        pixel_rect: detail.pixel_rect,
    })
}

/// Write one rating and mark. The path has to be a photo scanned during this session.
/// The window keeps the undo stack and calls this again with the previous values.
pub fn save_review(session: &BrowseSession, path: &str, rating: u8, mark: &str) -> Result<(), String> {
    if rating > 5 {
        return Err(still_core::LibraryError::InvalidReview.to_string());
    }
    let Some(mark) = ReviewMark::parse(mark) else {
        return Err(still_core::LibraryError::InvalidReview.to_string());
    };
    let key = review_key_for_save(session, path)?;
    let reviews = session.reviews.lock().expect("browse session");
    let library = reviews.library.as_ref().ok_or_else(|| {
        reviews
            .open_error
            .clone()
            .unwrap_or_else(|| "The review database is unavailable.".to_string())
    })?;
    library.save_review(&key, rating, mark).map_err(|error| error.to_string())
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MobileReviewDto {
    pub path: String,
    pub rating: u8,
    pub favorite: bool,
    pub mark: String,
    pub revision: String,
}

pub fn mobile_reviews(session: &BrowseSession) -> Result<Vec<MobileReviewDto>, String> {
    let (keys, paths): (Vec<_>, Vec<_>) = session.allowed.lock().expect("browse session").iter()
        .map(|(key, path)| (key.clone(), path.clone()))
        .unzip();
    let reviews = session.reviews.lock().expect("browse session");
    let library = reviews.library.as_ref().ok_or("The review database is unavailable.")?;
    let snapshot = library.versioned_reviews(&keys).map_err(|error| error.to_string())?;
    Ok(paths.into_iter().zip(snapshot).map(|(path, review)| MobileReviewDto {
        path, rating: review.rating, favorite: review.mark == ReviewMark::Keep,
        mark: review.mark.as_str().to_string(), revision: review.revision,
    }).collect())
}

pub fn mobile_review(session: &BrowseSession, path: &str, revision: Option<&str>, rating: Option<u8>, favorite: Option<bool>, trashed: Option<bool>)
    -> Result<(bool, MobileReviewDto), String>
{
    let key = review_key_for_save(session, path)?;
    let reviews = session.reviews.lock().expect("browse session");
    let library = reviews.library.as_ref().ok_or("The review database is unavailable.")?;
    let (conflict, review) = match revision {
        Some(revision) => library.patch_review(&key, revision, rating, favorite, trashed),
        None => library.versioned_review(&key).map(|review| (false, review)),
    }.map_err(|error| error.to_string())?;
    Ok((conflict, MobileReviewDto { path: path.to_string(), rating: review.rating,
        favorite: review.mark == ReviewMark::Keep, mark: review.mark.as_str().to_string(), revision: review.revision }))
}

/// Clear the Trash mark of photos a listed library has just deleted, keeping
/// their ratings: a photo restored in the library comes back unmarked.
pub fn clear_removed_marks(session: &BrowseSession, paths: &[String]) -> Result<(), String> {
    let keys: Vec<String> = paths.iter().filter_map(|path| review_key_for_save(session, path).ok()).collect();
    let reviews = session.reviews.lock().expect("browse session");
    let library = library_for_birds(&reviews)?;
    for key in keys {
        let saved = library.review_for(&key).map_err(|error| error.to_string())?;
        if let Some(review) = saved.filter(|review| review.mark == ReviewMark::Trash) {
            library.save_review(&key, review.rating, ReviewMark::None).map_err(|error| error.to_string())?;
        }
    }
    Ok(())
}

fn review_key_for_save(session: &BrowseSession, path: &str) -> Result<String, String> {
    let mut keys = Vec::new();
    if let Some(key) = scanned_review_path(path) {
        keys.push(key);
    }
    if let Ok(canonical) = fs::canonicalize(path) {
        if let Some(key) = scanned_review_path(&canonical.to_string_lossy()) {
            if !keys.iter().any(|existing| existing == &key) {
                keys.push(key);
            }
        }
    }
    let allowed = session.allowed.lock().expect("browse session");
    keys.into_iter()
        .find(|key| allowed.contains_key(key))
        .ok_or_else(|| "Open the photo's folder before saving its review.".to_string())
}

/// Writes a one-shot status file when `STILL_BROWSE_STATUS` is set, so a
/// window smoke test can see that the webview finished a scan.
pub fn note_browse_result(count: usize, first_name: &str, thumbnail_bytes: usize) {
    let Ok(path) = std::env::var("STILL_BROWSE_STATUS") else {
        return;
    };
    let first_name: String = first_name.replace(['\n', '\r'], " ").chars().take(240).collect();
    let report = format!("count={count}\nfirst={first_name}\nthumbnail_bytes={thumbnail_bytes}\n");
    let _ = fs::write(path, report);
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeciesEntry {
    code: String,
    common_name: String,
    scientific_name: String,
    chinese_name: Option<String>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeciesListDto {
    /// The selected region list, such as `singapore`.
    region_id: String,
    folder: Option<String>,
    confirmed: bool,
    region: String,
    regions: Vec<identify::RegionChoice>,
    species: Vec<SpeciesEntry>,
}

/// The selected region's species, for choosing one by hand. Works without the models.
pub fn bird_species_list(session: &BrowseSession) -> Result<SpeciesListDto, String> {
    let region_id = session_region(session)?;
    let Some(listing) = species_listing(session) else {
        // A folder can remember a region that now requires its first download.
        return Ok(SpeciesListDto {
            folder: current_folder(session), confirmed: confirmed_region(session)?.is_some(), region: region_id.clone(),
            region_id, regions: identify::available_regions(), species: Vec::new(),
        });
    };
    let chinese = identify::load_local_names("zh-Hans");
    Ok(SpeciesListDto {
        folder: current_folder(session),
        confirmed: confirmed_region(session)?.is_some(),
        region_id,
        region: listing.region,
        regions: identify::available_regions(),
        species: listing
            .species
            .into_iter()
            .map(|species| SpeciesEntry {
                chinese_name: chinese.get(&species.code).cloned(),
                code: species.code,
                common_name: species.common_name,
                scientific_name: species.scientific_name,
            })
            .collect(),
    })
}

/// Switch the region list. Saved results from other regions wait for identification again.
pub fn set_bird_region(session: &BrowseSession, region: &str) -> Result<(), String> {
    if !identify::available_regions().iter().any(|choice| choice.id == region) {
        return Err(format!("The {region} species list is not installed."));
    }
    let folder = current_folder(session).ok_or("Open a folder before choosing its region.")?;
    let reviews = session.reviews.lock().expect("browse session");
    library_for_birds(&reviews)?.set_folder_bird_region(&folder, region).map_err(|error| error.to_string())?;
    *session.names.lock().expect("species names") = None;
    Ok(())
}

fn current_folder(session: &BrowseSession) -> Option<String> {
    session.folder.lock().expect("browse session").as_ref()
        .map(|folder| folder.identity().to_string_lossy().into_owned())
}

/// Stop a command that moves or deletes files when the open folder is a
/// listed library, whose originals belong to the library's owner.
pub(crate) fn require_disk_folder(session: &BrowseSession) -> Result<(), String> {
    match session.folder.lock().expect("browse session").as_ref() {
        Some(folder) if folder.is_listed() => Err("This library's photos can only be changed through the library itself.".to_string()),
        _ => Ok(()),
    }
}

fn confirmed_region(session: &BrowseSession) -> Result<Option<String>, String> {
    let Some(folder) = current_folder(session) else { return Ok(None) };
    let reviews = session.reviews.lock().expect("browse session");
    library_for_birds(&reviews)?.folder_bird_region(&folder)
        .map(|saved| saved.filter(|stem| !identify::removed_region(stem)))
        .map_err(|error| error.to_string())
}

fn session_region(session: &BrowseSession) -> Result<String, String> {
    confirmed_region(session)?.map(Ok).unwrap_or_else(identify::current_region)
}

/// Reject queued work from a folder or region that the window has since left.
pub fn validate_bird_context(session: &BrowseSession, folder: &str, region: Option<&str>) -> Result<(), String> {
    let folder = std::fs::canonicalize(folder).map_err(|error| error.to_string())?;
    if current_folder(session).as_deref() != folder.to_str() {
        return Err("The open folder changed. Start identification again.".to_string());
    }
    if let Some(region) = region {
        if confirmed_region(session)?.as_deref() != Some(region) {
            return Err("The folder's bird region changed. Start identification again.".to_string());
        }
    }
    Ok(())
}

fn library_for_birds<'a>(reviews: &'a std::sync::MutexGuard<'_, ReviewStore>) -> Result<&'a ReviewLibrary, String> {
    reviews.library.as_ref().ok_or_else(|| {
        reviews
            .open_error
            .clone()
            .unwrap_or_else(|| "The review database is unavailable.".to_string())
    })
}

fn scanned_stamp(session: &BrowseSession, path: &str, storage_path: &str, action: &str) -> Result<FileStamp, String> {
    let stamps = session.stamps.lock().expect("browse session");
    stamps
        .get(path)
        .or_else(|| stamps.get(storage_path))
        .copied()
        .ok_or_else(|| format!("Open the photo's folder before {action}."))
}

/// Save a person's species for one scanned photo, keeping the model's result underneath.
pub fn select_bird_species(session: &BrowseSession, path: &str, code: &str) -> Result<still_core::BirdInsight, String> {
    if is_video_path(path) {
        return Err("Bird species can only be chosen for photos.".to_string());
    }
    let storage_path = review_key_for_save(session, path)?;
    let stamp = scanned_stamp(session, path, &storage_path, "choosing its species")?;
    confirm_scanned(session, path, stamp)?;
    let listing = species_listing(session).ok_or_else(|| "The species list is not installed.".to_string())?;
    let species = listing
        .species
        .iter()
        .find(|species| species.code == code)
        .ok_or_else(|| "That species isn't in the selected region's list.".to_string())?;
    let bytes = i64::try_from(stamp.bytes).map_err(|_| "The photo is too large.".to_string())?;
    let reviews = session.reviews.lock().expect("browse session");
    let library = library_for_birds(&reviews)?;
    let previous = library.bird_identification(&storage_path).map_err(|error| error.to_string())?;
    let record = still_core::BirdIdentificationRecord::choosing(
        species,
        &storage_path,
        bytes,
        still_core::apple_seconds(stamp.modified_unix_ms),
        &still_core::result_id(&listing.id),
        previous.as_ref(),
    );
    let saved = library.save_bird_choice(&record).map_err(|error| error.to_string())?;
    let quality = saved_quality(library, &storage_path);
    drop(reviews);
    insight_for_saved(session, path, saved, quality, stamp)
}

/// Remove a person's species choice, returning the model's result when one was saved under it.
pub fn clear_bird_species(session: &BrowseSession, path: &str) -> Result<Option<still_core::BirdInsight>, String> {
    let storage_path = review_key_for_save(session, path)?;
    let stamp = scanned_stamp(session, path, &storage_path, "changing its species")?;
    confirm_scanned(session, path, stamp)?;
    let bytes = i64::try_from(stamp.bytes).map_err(|_| "The photo is too large.".to_string())?;
    let reviews = session.reviews.lock().expect("browse session");
    let library = library_for_birds(&reviews)?;
    let restored = library
        .clear_bird_choice(&storage_path, bytes, still_core::apple_seconds(stamp.modified_unix_ms))
        .map_err(|error| error.to_string())?;
    let Some(restored) = restored else { return Ok(None) };
    let quality = saved_quality(library, &storage_path);
    drop(reviews);
    let current = species_listing(session).map(|listing| still_core::result_id(&listing.id));
    let stored = identify::for_catalog(still_core::StoredBird { identification: restored, quality }, current.as_deref());
    insight_for_saved(session, path, stored.identification, stored.quality, stamp).map(Some)
}

fn saved_quality(library: &ReviewLibrary, storage_path: &str) -> Option<still_core::QualityRecord> {
    library
        .load_bird_cache()
        .ok()?
        .into_iter()
        .find(|stored| stored.identification.path == storage_path)
        .and_then(|stored| stored.quality)
}

fn is_video_path(path: &str) -> bool {
    Path::new(path)
        .extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(still_core::is_video_extension)
}
