//! Reading each photo's header facts during a folder scan.
//!
//! Listing a folder is cheap; opening every photo for its size, capture date,
//! camera, and position is not, and on a network share each open is a round
//! trip (HEIC and some RAW files are read whole). So the facts are read by a
//! few workers at once, reported as they go, and kept between scans keyed by
//! path, byte size, and modification time, like the thumbnail cache.

mod analysis;
mod filter;
pub(crate) use analysis::read_and_analyze;
pub use analysis::AnalysisSummary;
pub use filter::{ScanTimeField, ScanTimeFilter};

use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use still_core::ScannedPhoto;
use still_image::MetadataStatus;

/// Same limit as thumbnails and details: larger originals are listed without facts.
const MAX_PHOTO_BYTES: u64 = 96 * 1024 * 1024;
/// A network share answers several opens at once; whole RAW files bound the memory.
const MAX_READERS: usize = 8;
const REPORT_EVERY: Duration = Duration::from_millis(100);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ScanPhase {
    /// Walking directories; `done` is the photos found so far and `total` is unknown (0).
    Listing,
    /// Reading photo headers; `done` of `total` photos.
    Reading,
    Analyzing,
}

/// Where a running scan is, for the window's progress line.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanProgress {
    pub phase: ScanPhase,
    pub done: usize,
    pub total: usize,
}

/// One photo a running scan has finished with.
pub(crate) struct ReadyPhoto {
    pub index: usize,
    pub facts: Option<PhotoFacts>,
    /// This scan analyzed it, so its bird result is newer than any loaded before the scan.
    pub analyzed: bool,
}

struct ReadyState {
    done: Vec<bool>,
    waiting: Vec<ReadyPhoto>,
    handed: usize,
    last: Option<Instant>,
}

/// Collects the photos a running scan has finished with and hands them on in
/// batches, so the window can show them while the rest are still being read.
pub(crate) struct Ready<'a> {
    state: Mutex<ReadyState>,
    hand_over: &'a (dyn Fn(Vec<ReadyPhoto>) + Sync),
}

impl<'a> Ready<'a> {
    pub(crate) fn new(count: usize, hand_over: &'a (dyn Fn(Vec<ReadyPhoto>) + Sync)) -> Self {
        // The first photos read wait a moment for company: one photo alone is not worth showing.
        let state = ReadyState { done: vec![false; count], waiting: Vec::new(), handed: 0, last: Some(Instant::now()) };
        Self { state: Mutex::new(state), hand_over }
    }

    /// The photo at `index` needs nothing more from this scan.
    pub(crate) fn photo(&self, index: usize, facts: Option<&PhotoFacts>, analyzed: bool) {
        self.add(std::iter::once(ReadyPhoto { index, facts: facts.cloned(), analyzed }), false);
    }

    /// The photos that needed nothing from this scan to begin with, handed on at once.
    pub(crate) fn known(&self, ready: impl Iterator<Item = ReadyPhoto>) {
        self.add(ready, true);
    }

    fn add(&self, ready: impl Iterator<Item = ReadyPhoto>, at_once: bool) {
        let batch = {
            let mut state = self.state.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            for photo in ready {
                if !std::mem::replace(&mut state.done[photo.index], true) {
                    state.waiting.push(photo);
                }
            }
            // The more photos the window already shows, the less often its grid is rebuilt.
            let pause = Duration::from_millis((250 + state.handed as u64 / 8).min(2000));
            if state.waiting.is_empty() || (!at_once && state.last.is_some_and(|at| at.elapsed() < pause)) {
                return;
            }
            state.last = Some(Instant::now());
            state.handed += state.waiting.len();
            std::mem::take(&mut state.waiting)
        };
        (self.hand_over)(batch);
    }

    /// Which photos were finished, by index.
    pub(crate) fn into_done(self) -> Vec<bool> {
        self.state.into_inner().unwrap_or_else(|poisoned| poisoned.into_inner()).done
    }
}

/// Reports at most every `REPORT_EVERY`, from any thread.
pub(crate) struct Throttle {
    last: Mutex<Option<Instant>>,
}

impl Throttle {
    pub(crate) fn new() -> Self {
        Self { last: Mutex::new(None) }
    }

    pub(crate) fn ready(&self) -> bool {
        let Ok(mut last) = self.last.try_lock() else { return false };
        if last.is_some_and(|at| at.elapsed() < REPORT_EVERY) {
            return false;
        }
        *last = Some(Instant::now());
        true
    }
}

/// What the grid, date albums, and burst grouping need from a photo's header.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub(crate) struct PhotoFacts {
    pub width: u32,
    pub height: u32,
    pub captured_at: Option<String>,
    pub camera: Option<String>,
    pub lens: Option<String>,
    pub latitude: Option<f64>,
    pub longitude: Option<f64>,
    /// Seconds. Only a listed library knows a video's length; a folder scan leaves it out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration: Option<f64>,
}

#[derive(Serialize, Deserialize)]
struct CachedFacts {
    bytes: u64,
    modified_unix_ms: u64,
    facts: PhotoFacts,
}

type FactCache = HashMap<String, CachedFacts>;

fn load_cache(path: &Path) -> FactCache {
    fs::read(path.with_extension("partial")).or_else(|_| fs::read(path))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

/// Best-effort, like the thumbnail cache: a failed write only costs the next scan time.
fn save_cache(path: &Path, cache: &FactCache) {
    let Ok(bytes) = serde_json::to_vec(cache) else { return };
    let temporary = path.with_extension(format!("part-{}", std::process::id()));
    let written = path
        .parent()
        .map_or(Ok(()), fs::create_dir_all)
        .and_then(|()| fs::write(&temporary, bytes))
        .and_then(|()| fs::rename(&temporary, path));
    if written.is_err() {
        let _ = fs::remove_file(&temporary);
    }
}

/// Facts for one photo, and whether they are worth keeping for the next scan.
/// A file that could not be opened or read is tried again next time.
fn read_one(photo: &ScannedPhoto) -> (Option<PhotoFacts>, bool) {
    let Ok(file) = fs::File::open(&photo.path) else { return (None, false) };
    let info = still_image::camera_info_from_reader(std::io::BufReader::new(file));
    facts_from_info(info)
}

fn facts_from_info(info: still_image::CameraInfo) -> (Option<PhotoFacts>, bool) {
    let keep = info.width > 0 || info.metadata_status == MetadataStatus::Read;
    let facts = PhotoFacts {
        width: info.width,
        height: info.height,
        captured_at: info.captured_at,
        camera: info.camera,
        lens: info.lens,
        latitude: info.latitude,
        longitude: info.longitude,
        duration: None,
    };
    (Some(facts), keep)
}

/// Header facts for every photo, in the order given. Videos and oversized
/// originals have none. Reading stops early once `halted` turns true; whatever
/// was read by then is still kept, so a second attempt resumes. `narrowed` says
/// the scan covers only some of the folder's photos, so the rest keep their facts.
/// `ready` hears of each photo as soon as nothing more will be read for it.
pub(crate) fn read_facts(
    photos: &[ScannedPhoto],
    cache_path: &Path,
    narrowed: bool,
    halted: &(dyn Fn() -> bool + Sync),
    report: &(dyn Fn(ScanProgress) + Sync),
    ready: &Ready,
) -> Vec<Option<PhotoFacts>> {
    let mut cache = load_cache(cache_path);
    let mut facts = cached_facts(photos, &cache);
    let unread: Vec<_> = (0..photos.len()).filter(|&index| eligible(&photos[index]) && facts[index].is_none()).collect();
    let total = photos.len();
    // With nothing left to read, the finished scan follows at once and says it all.
    if !unread.is_empty() {
        let mut waits = unread.iter().copied().peekable();
        ready.known((0..total).filter(|index| waits.next_if_eq(index).is_none())
            .map(|index| ReadyPhoto { index, facts: facts[index].clone(), analyzed: false }));
    }
    let done = AtomicUsize::new(total - unread.len());
    report(ScanProgress { phase: ScanPhase::Reading, done: done.load(Ordering::Relaxed), total });
    let next = AtomicUsize::new(0);
    let throttle = Throttle::new();
    let readers = std::thread::available_parallelism()
        .map_or(4, |count| count.get())
        .clamp(2, MAX_READERS)
        .min(unread.len().max(1));
    let read: Vec<(usize, Option<PhotoFacts>, bool)> = if unread.is_empty() { Vec::new() } else { std::thread::scope(|scope| {
        let workers: Vec<_> = (0..readers)
            .map(|_| {
                scope.spawn(|| {
                    let mut mine = Vec::new();
                    while !halted() {
                        let Some(&index) = unread.get(next.fetch_add(1, Ordering::Relaxed)) else { break };
                        let (found, keep) = read_one(&photos[index]);
                        ready.photo(index, found.as_ref(), false);
                        mine.push((index, found, keep));
                        let finished = done.fetch_add(1, Ordering::Relaxed) + 1;
                        if throttle.ready() {
                            report(ScanProgress { phase: ScanPhase::Reading, done: finished, total });
                        }
                    }
                    mine
                })
            })
            .collect();
        workers.into_iter().flat_map(|worker| worker.join().unwrap_or_default()).collect()
    }) };

    let changed = !read.is_empty();
    for (index, found, keep) in read {
        store_facts(&mut cache, &photos[index], &found, keep);
        facts[index] = found;
    }
    let stopped = halted();
    checkpoint(cache_path, cache, photos, changed, stopped || narrowed);
    if !stopped {
        report(ScanProgress { phase: ScanPhase::Reading, done: total, total });
    }
    facts
}

fn eligible(photo: &ScannedPhoto) -> bool {
    !still_core::is_video_extension(&photo.extension) && photo.bytes <= MAX_PHOTO_BYTES
}

fn cached_facts(photos: &[ScannedPhoto], cache: &FactCache) -> Vec<Option<PhotoFacts>> {
    photos.iter().map(|photo| {
        cache.get(&photo.path)
            .filter(|known| eligible(photo) && known.bytes == photo.bytes && known.modified_unix_ms == photo.modified_unix_ms)
            .map(|known| known.facts.clone())
    }).collect()
}

fn store_facts(cache: &mut FactCache, photo: &ScannedPhoto, found: &Option<PhotoFacts>, keep: bool) {
    if let (Some(found), true) = (found, keep) {
        cache.insert(photo.path.clone(), CachedFacts {
            bytes: photo.bytes, modified_unix_ms: photo.modified_unix_ms, facts: found.clone(),
        });
    } else {
        cache.remove(&photo.path);
    }
}

// Only the session commit promotes this checkpoint to a legacy completed-scan marker.
// Facts of files that are gone are dropped only when `photos` is the whole folder:
// a stopped scan may not have reached the rest, and a scan narrowed to some dates
// leaves photos out that are still on disk and still described by what was saved.
fn checkpoint(path: &Path, mut cache: FactCache, photos: &[ScannedPhoto], changed: bool, partial: bool) {
    let known = cache.len();
    if !partial {
        let present: std::collections::HashSet<_> = photos.iter().map(|photo| photo.path.as_str()).collect();
        cache.retain(|path, _| present.contains(path.as_str()));
    }
    if changed || known != cache.len() {
        save_cache(&path.with_extension("partial"), &cache);
    }
}
