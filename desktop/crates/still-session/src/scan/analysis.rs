use super::{
    cached_facts, checkpoint, eligible, facts_from_info, load_cache, store_facts, PhotoFacts,
    Ready, ReadyPhoto, ScanPhase, ScanProgress, ScanTimeFilter, Throttle,
};
use crate::{confirm_stamp, identify, library_for_birds, AnalysisMode, BrowseSession, FileStamp};
use serde::Serialize;
use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use still_core::ScannedPhoto;

#[derive(Serialize)]
pub struct AnalysisSummary {
    mode: AnalysisMode,
    analyzed: usize,
    skipped: usize,
    failed: usize,
}

struct AnalysisJob<'a> {
    index: usize,
    needs_facts: bool,
    needs_analysis: bool,
    storage_path: String,
    previous: Option<&'a still_core::StoredBird>,
}

impl AnalysisJob<'_> {
    fn analyze(
        &self, session: &BrowseSession, photo: &ScannedPhoto, bytes: &[u8], mode: AnalysisMode, region: &str,
    ) -> Result<(), String> {
        let result = session.bird.lock().expect("browse session").identify(
            bytes, &self.storage_path, &photo.path, photo.bytes, photo.modified_unix_ms, mode, self.previous, region,
        )?;
        confirm_stamp(&photo.path, photo_stamp(photo))?;
        let reviews = session.reviews.lock().expect("browse session");
        library_for_birds(&reviews)?.save_bird_cache(&result.record, result.quality.as_ref())
            .map_err(|error| error.to_string())?;
        Ok(())
    }
}

fn photo_stamp(photo: &ScannedPhoto) -> FileStamp {
    FileStamp { bytes: photo.bytes, modified_unix_ms: photo.modified_unix_ms }
}

/// Read each original once for its header facts and its analysis. `filter` is the
/// scan's time filter. By file date, `photos` is already only the files inside it.
/// By capture date, `photos` is the whole folder, and a photo is analyzed only once
/// its header shows it was taken inside the dates. Work stops early once `halted`
/// turns true, and `ready` hears of each photo as soon as it needs nothing more.
#[allow(clippy::too_many_arguments)]
pub(crate) fn read_and_analyze(
    session: &BrowseSession,
    photos: &[ScannedPhoto],
    cache_path: &Path,
    mode: AnalysisMode,
    region: &str,
    filter: Option<&ScanTimeFilter>,
    read_original: &(dyn Fn(&Path) -> std::io::Result<Vec<u8>> + Sync),
    halted: &(dyn Fn() -> bool + Sync),
    report: &(dyn Fn(ScanProgress) + Sync),
    ready: &Ready,
) -> Result<(Vec<Option<PhotoFacts>>, AnalysisSummary), String> {
    let rows = {
        let reviews = session.reviews.lock().expect("browse session");
        library_for_birds(&reviews)?.load_bird_cache().map_err(|error| error.to_string())?
    };
    let catalog = if mode.species() {
        Some(still_core::result_id(&identify::load_listing(region)?.id))
    } else { None };
    let previous: HashMap<_, _> = rows.into_iter().map(|row| {
        (row.identification.path.clone(), identify::for_catalog(row, catalog.as_deref()))
    }).collect();
    let mut cache = load_cache(cache_path);
    let mut facts = cached_facts(photos, &cache);
    let mut jobs = Vec::new();
    let mut summary = AnalysisSummary { mode, analyzed: 0, failed: 0, skipped: 0 };
    let capture = filter.filter(|filter| filter.by_capture());
    let taken_inside = |facts: Option<&PhotoFacts>| {
        capture.is_none_or(|filter| filter.includes_capture(facts.and_then(|facts| facts.captured_at.as_deref())))
    };
    for (index, photo) in photos.iter().enumerate() {
        if !eligible(photo) {
            // A video or an oversized original has no capture date to be inside the scan.
            if capture.is_none() { summary.skipped += 1; }
            continue;
        }
        let needs_facts = facts[index].is_none();
        // Already known to be taken outside the dates: nothing to read or analyze.
        if !needs_facts && !taken_inside(facts[index].as_ref()) { continue; }
        let key = still_core::scanned_review_path(&photo.path).unwrap_or_else(|| photo.path.clone());
        let cached = previous.get(&key).and_then(|row| {
            still_core::insight_for_file(row, photo.bytes, photo.modified_unix_ms).map(|insight| (row, insight))
        });
        let complete = cached.as_ref().is_some_and(|(_, insight)| {
            (!mode.species() || insight.species_analyzed) && (!mode.quality() || insight.quality_score.is_some())
        });
        // One whose capture date is still unread is counted when its header arrives.
        if complete && !needs_facts { summary.skipped += 1; }
        if needs_facts || !complete {
            jobs.push(AnalysisJob {
                index, needs_facts, needs_analysis: !complete, storage_path: key,
                previous: cached.map(|(row, _)| row),
            });
        }
    }
    let total = photos.len();
    let mut done = total - jobs.len();
    report(ScanProgress { phase: ScanPhase::Analyzing, done, total });
    // With no work left, the finished scan follows at once and says it all.
    if !jobs.is_empty() {
        let mut waits = jobs.iter().map(|job| job.index).peekable();
        ready.known((0..total).filter(|index| waits.next_if_eq(index).is_none())
            .map(|index| ReadyPhoto { index, facts: facts[index].clone(), analyzed: false }));
    }
    let next = AtomicUsize::new(0);
    let throttle = Throttle::new();
    let mut changed = false;
    std::thread::scope(|scope| {
        // Two readers, one queued original and one in inference bound RAW memory.
        let (sender, receiver) = std::sync::mpsc::sync_channel(1);
        for _ in 0..2.min(jobs.len()) {
            let sender = sender.clone();
            let jobs = &jobs;
            let next = &next;
            scope.spawn(move || {
                while !halted() {
                    let Some(job) = jobs.get(next.fetch_add(1, Ordering::Relaxed)) else { break };
                    let photo = &photos[job.index];
                    let read = read_original(Path::new(&photo.path)).ok().filter(|bytes| {
                        bytes.len() as u64 == photo.bytes && confirm_stamp(&photo.path, photo_stamp(photo)).is_ok()
                    });
                    let found = read.as_ref().filter(|_| job.needs_facts)
                        .map(|bytes| facts_from_info(still_image::camera_info(bytes)));
                    if sender.send((job, read, found)).is_err() { break; }
                }
            });
        }
        drop(sender);
        for (job, bytes, found) in receiver {
            let photo = &photos[job.index];
            // An original that could not be read has no known capture date.
            let mut inside = !job.needs_facts || capture.is_none();
            if let Some((found, keep)) = found {
                inside = taken_inside(found.as_ref());
                store_facts(&mut cache, photo, &found, keep);
                facts[job.index] = found;
                changed = true;
            }
            let mut analyzed = false;
            let mut finished = true;
            if !inside {
                // Taken outside the dates: its header is kept, and the models never see it.
            } else if !job.needs_analysis {
                summary.skipped += 1;
            } else if !halted() {
                if bytes.is_some_and(|bytes| job.analyze(session, photo, &bytes, mode, region).is_ok()) {
                    summary.analyzed += 1;
                    analyzed = true;
                } else {
                    summary.failed += 1;
                }
            } else {
                // Stopped before its analysis: the next scan takes it up again.
                finished = false;
            }
            if finished {
                ready.photo(job.index, facts[job.index].as_ref(), analyzed);
            }
            done += 1;
            if throttle.ready() || done == total {
                report(ScanProgress { phase: ScanPhase::Analyzing, done, total });
            }
        }
    });
    checkpoint(cache_path, cache, photos, changed, halted() || filter.is_some());
    Ok((facts, summary))
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::MAX_PHOTO_BYTES;
    use std::fs;
    use std::sync::Mutex;
    use still_core::{BirdIdentificationRecord, OpenedFolder, ReviewLibrary};

    #[test]
    fn one_original_read_supplies_facts_and_quality_and_cached_items_need_no_read() {
        let root = std::env::temp_dir().join(format!("still-joint-{}", std::process::id()));
        let photos = root.join("photos");
        fs::create_dir_all(&photos).unwrap();
        fs::write(photos.join("bird.heic"), include_bytes!("../../../still-image/tests/fixtures/bird.heic")).unwrap();
        fs::write(photos.join("broken.jpg"), b"broken").unwrap();
        fs::write(photos.join("clip.mp4"), []).unwrap();
        fs::File::create(photos.join("large.jpg")).unwrap().set_len(MAX_PHOTO_BYTES + 1).unwrap();
        let opened = OpenedFolder::open(&photos).unwrap();
        let photos = opened.scan().unwrap();
        let bird = &photos[0];
        let library_path = root.join("library.sqlite");
        let library = ReviewLibrary::open_read_write(&library_path).unwrap();
        // A previous detection lets the real quality analysis run without ONNX assets.
        let record = BirdIdentificationRecord {
            path: still_core::scanned_review_path(&bird.path).unwrap(), bytes: bird.bytes as i64,
            modified_at: still_core::apple_seconds(bird.modified_unix_ms),
            result_id: still_core::DETECTION_RESULT_ID.into(), level: "noBird".into(), label: "No bird found".into(),
            species_code: None, confidence: 0.0, candidates: vec![], bird_box: None, detector_score: 0.0,
            selected_species: None, model_result: None,
        };
        library.save_bird_cache(&record, None).unwrap();
        let session = BrowseSession::at(&library_path, root.join("thumbs"));
        let cache = session.thumbnails.scan_cache_path(opened.root());
        let reads = Mutex::new(Vec::new());
        let read = |path: &Path| {
            reads.lock().unwrap().push(path.file_name().unwrap().to_string_lossy().into_owned());
            fs::read(path)
        };
        let scan = || read_and_analyze(&session, &photos, &cache, AnalysisMode::Best, "", None, &read, &|| false, &|_| {}, &Ready::new(photos.len(), &|_| {})).unwrap();
        let (facts, first) = scan();
        assert!(facts[0].as_ref().unwrap().width > 0);
        assert_eq!((first.analyzed, first.failed, first.skipped), (1, 1, 2));
        reads.lock().unwrap().sort();
        assert_eq!(*reads.lock().unwrap(), ["bird.heic", "broken.jpg"]);
        assert!(library.bird_cache_for_path(&record.path).unwrap().unwrap().quality.is_some());
        reads.lock().unwrap().clear();
        let (again, second) = scan();
        assert_eq!(again, facts);
        assert_eq!((second.analyzed, second.failed, second.skipped), (0, 1, 3));
        assert_eq!(*reads.lock().unwrap(), ["broken.jpg"]);
        drop(session);
        drop(library);
        fs::remove_dir_all(root).unwrap();
    }

    /// `jpeg` with an EXIF header saying when it was taken, as `YYYY:MM:DD HH:MM:SS`.
    fn taken(jpeg: &[u8], date: &str) -> Vec<u8> {
        // IFD0 at byte 8 points to the Exif IFD at byte 26, whose one entry is DateTimeOriginal.
        let mut tiff = b"II\x2a\0\x08\0\0\0".to_vec();
        for (count, tag, kind, length, value) in [(1u16, 0x8769u16, 4u16, 1u32, 26u32), (1, 0x9003, 2, 20, 44)] {
            tiff.extend_from_slice(&count.to_le_bytes());
            tiff.extend_from_slice(&tag.to_le_bytes());
            tiff.extend_from_slice(&kind.to_le_bytes());
            tiff.extend_from_slice(&length.to_le_bytes());
            tiff.extend_from_slice(&value.to_le_bytes());
            tiff.extend_from_slice(&0u32.to_le_bytes());
        }
        tiff.extend_from_slice(date.as_bytes());
        tiff.push(0);
        let mut bytes = jpeg[..2].to_vec();
        bytes.extend_from_slice(b"\xff\xe1");
        bytes.extend_from_slice(&((tiff.len() + 8) as u16).to_be_bytes());
        bytes.extend_from_slice(b"Exif\0\0");
        bytes.extend_from_slice(&tiff);
        bytes.extend_from_slice(&jpeg[2..]);
        bytes
    }

    #[test]
    fn a_scan_by_capture_date_analyzes_only_the_photos_taken_inside_it() {
        use image::{codecs::jpeg::JpegEncoder, Rgb, RgbImage};
        let root = std::env::temp_dir().join(format!("still-joint-dates-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let photos = root.join("photos");
        fs::create_dir_all(&photos).unwrap();
        let mut jpeg = Vec::new();
        let picture = RgbImage::from_fn(96, 64, |x, y| Rgb([(x * 2) as u8, (y * 3) as u8, ((x + y) % 7 * 30) as u8]));
        JpegEncoder::new(&mut jpeg).encode_image(&picture).unwrap();
        fs::write(photos.join("april.jpg"), taken(&jpeg, "2024:04:30 18:00:00")).unwrap();
        fs::write(photos.join("may.jpg"), taken(&jpeg, "2024:05:01 07:00:00")).unwrap();
        fs::write(photos.join("undated.jpg"), &jpeg).unwrap();
        fs::write(photos.join("clip.mp4"), []).unwrap();
        let opened = OpenedFolder::open(&photos).unwrap();
        let photos = opened.scan().unwrap();
        let names: Vec<_> = photos.iter().map(|photo| photo.name.as_str()).collect();
        assert_eq!(names, ["april.jpg", "clip.mp4", "may.jpg", "undated.jpg"]);
        let library_path = root.join("library.sqlite");
        let library = ReviewLibrary::open_read_write(&library_path).unwrap();
        let key = |index: usize| still_core::scanned_review_path(&photos[index].path).unwrap();
        // A previous detection lets the real quality analysis run without ONNX assets.
        for index in [0, 2, 3] {
            library.save_bird_cache(&BirdIdentificationRecord {
                path: key(index), bytes: photos[index].bytes as i64,
                modified_at: still_core::apple_seconds(photos[index].modified_unix_ms),
                result_id: still_core::DETECTION_RESULT_ID.into(), level: "noBird".into(), label: "No bird found".into(),
                species_code: None, confidence: 0.0, candidates: vec![], bird_box: None, detector_score: 0.0,
                selected_species: None, model_result: None,
            }, None).unwrap();
        }
        let analyzed = |index: usize| library.bird_cache_for_path(&key(index)).unwrap().unwrap().quality.is_some();
        let session = BrowseSession::at(&library_path, root.join("thumbs"));
        let cache = session.thumbnails.scan_cache_path(opened.root());
        let reads = Mutex::new(Vec::new());
        let read = |path: &Path| {
            reads.lock().unwrap().push(path.file_name().unwrap().to_string_lossy().into_owned());
            fs::read(path)
        };
        let may_1 = ScanTimeFilter {
            field: crate::ScanTimeField::Captured,
            from: Some("2024-05-01".into()), to: Some("2024-05-01".into()),
            from_unix_ms: Some(1_714_492_800_000), to_exclusive_unix_ms: Some(1_714_579_200_000),
        };
        let scan = |filter: Option<&ScanTimeFilter>| {
            reads.lock().unwrap().clear();
            let result = read_and_analyze(&session, &photos, &cache, AnalysisMode::Best, "", filter, &read, &|| false, &|_| {}, &Ready::new(photos.len(), &|_| {})).unwrap();
            let mut read = reads.lock().unwrap().clone();
            read.sort();
            (result.0, result.1, read)
        };

        // Each header is read once to learn the date; only the photo taken that day reaches the analysis.
        let (facts, summary, read) = scan(Some(&may_1));
        assert_eq!(read, ["april.jpg", "may.jpg", "undated.jpg"]);
        assert_eq!((summary.analyzed, summary.failed, summary.skipped), (1, 0, 0));
        assert_eq!([analyzed(0), analyzed(2), analyzed(3)], [false, true, false]);
        assert_eq!(facts[0].as_ref().unwrap().captured_at.as_deref(), Some("2024-04-30T18:00:00"));
        assert_eq!(facts[3].as_ref().unwrap().captured_at, None);

        // The dates are remembered, so the same scan opens nothing again.
        let (again, summary, read) = scan(Some(&may_1));
        assert_eq!(again, facts);
        assert_eq!(read, [] as [&str; 0]);
        assert_eq!((summary.analyzed, summary.failed, summary.skipped), (0, 0, 1));
        assert_eq!([analyzed(0), analyzed(3)], [false, false]);

        // Without the filter the rest are analyzed, and the video counts as skipped as before.
        let (_, summary, read) = scan(None);
        assert_eq!(read, ["april.jpg", "undated.jpg"]);
        assert_eq!((summary.analyzed, summary.failed, summary.skipped), (2, 0, 2));
        assert_eq!([analyzed(0), analyzed(3)], [true, true]);
        drop(session);
        drop(library);
        fs::remove_dir_all(root).unwrap();
    }
}
