//! `scan_folder` narrowed to the photos created, modified, or taken between two days.

use super::tests::{scratch_session, tiny_png};
use super::*;
use serde_json::json;
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const HOUR: u64 = 3_600_000;
const DAY: u64 = 24 * HOUR;
/// 2024-05-01T00:00:00+08:00: where that day starts for a window in UTC+8.
const MAY_1: u64 = 1_714_492_800_000;

fn set_modified(path: &Path, unix_ms: u64) {
    let file = std::fs::File::options().write(true).open(path).unwrap();
    file.set_modified(UNIX_EPOCH + Duration::from_millis(unix_ms)).unwrap();
}

/// Days as the window sends them: the calendar dates, and the instants they start and end at.
fn days(field: &str, from: Option<(&str, u64)>, to: Option<(&str, u64)>) -> Value {
    let mut filter = json!({ "field": field });
    if let Some((day, instant)) = from {
        filter["from"] = json!(day);
        filter["fromUnixMs"] = json!(instant);
    }
    if let Some((day, instant)) = to {
        filter["to"] = json!(day);
        filter["toExclusiveUnixMs"] = json!(instant);
    }
    filter
}

fn names(scan: &Value) -> Vec<String> {
    scan["photos"].as_array().unwrap().iter().map(|photo| photo["name"].as_str().unwrap().to_string()).collect()
}

/// The names of the files whose header facts are saved for `folder`: every photo a scan has opened.
fn remembered(root: &Path, folder: &Path) -> BTreeSet<String> {
    let cache = still_core::ThumbnailStore::new(root.join("thumbs")).scan_cache_path(&folder.canonicalize().unwrap());
    let Ok(bytes) = std::fs::read(cache) else { return BTreeSet::new() };
    let saved: serde_json::Map<String, Value> = serde_json::from_slice(&bytes).unwrap();
    saved.keys().map(|path| Path::new(path).file_name().unwrap().to_string_lossy().into_owned()).collect()
}

fn set(names: &[&str]) -> BTreeSet<String> {
    names.iter().map(|name| name.to_string()).collect()
}

fn folder_of(root: &Path, files: &[(&str, Vec<u8>)]) -> PathBuf {
    let folder = root.join("photos");
    std::fs::create_dir_all(&folder).unwrap();
    for (name, bytes) in files {
        std::fs::write(folder.join(name), bytes).unwrap();
    }
    folder
}

/// A JPEG whose EXIF header says when it was taken (`YYYY:MM:DD HH:MM:SS`), with the UTC offset when given.
fn taken(date: &str, offset: Option<&str>) -> Vec<u8> {
    let jpeg = include_bytes!("../../../still-image/tests/fixtures/sample.jpg");
    let entry = |tiff: &mut Vec<u8>, tag: u16, kind: u16, count: u32, value: u32| {
        tiff.extend_from_slice(&tag.to_le_bytes());
        tiff.extend_from_slice(&kind.to_le_bytes());
        tiff.extend_from_slice(&count.to_le_bytes());
        tiff.extend_from_slice(&value.to_le_bytes());
    };
    // IFD0 at byte 8 points to the Exif IFD at byte 26; the text follows that IFD.
    let mut tiff = b"II\x2a\0\x08\0\0\0".to_vec();
    tiff.extend_from_slice(&1u16.to_le_bytes());
    entry(&mut tiff, 0x8769, 4, 1, 26);
    tiff.extend_from_slice(&0u32.to_le_bytes());
    let entries = 1 + u32::from(offset.is_some());
    let text = 26 + 2 + entries * 12 + 4;
    tiff.extend_from_slice(&(entries as u16).to_le_bytes());
    entry(&mut tiff, 0x9003, 2, 20, text);
    if offset.is_some() {
        entry(&mut tiff, 0x9011, 2, 7, text + 20);
    }
    tiff.extend_from_slice(&0u32.to_le_bytes());
    assert_eq!(date.len(), 19);
    tiff.extend_from_slice(date.as_bytes());
    tiff.push(0);
    if let Some(offset) = offset {
        assert_eq!(offset.len(), 6);
        tiff.extend_from_slice(offset.as_bytes());
        tiff.push(0);
    }
    let mut bytes = jpeg[..2].to_vec();
    bytes.extend_from_slice(b"\xff\xe1");
    bytes.extend_from_slice(&((tiff.len() + 8) as u16).to_be_bytes());
    bytes.extend_from_slice(b"Exif\0\0");
    bytes.extend_from_slice(&tiff);
    bytes.extend_from_slice(&jpeg[2..]);
    bytes
}

#[test]
fn a_scan_by_modification_date_opens_only_the_files_inside_it() {
    let (session, root) = scratch_session("filter-modified");
    let folder = folder_of(&root, &[
        ("before.png", tiny_png()), ("first.png", tiny_png()), ("last.png", tiny_png()), ("after.png", tiny_png()), ("clip.mp4", Vec::new()),
    ]);
    set_modified(&folder.join("before.png"), MAY_1 - 1);
    set_modified(&folder.join("first.png"), MAY_1);
    set_modified(&folder.join("last.png"), MAY_1 + 2 * DAY - 1);
    set_modified(&folder.join("after.png"), MAY_1 + 2 * DAY);
    set_modified(&folder.join("clip.mp4"), MAY_1 + HOUR);
    let events = std::sync::Mutex::new(Vec::new());
    let emit = |_: &str, data: Value| events.lock().unwrap().push(data);
    let scan = |filter: Value| run_observed(&session, "scan_folder", json!({ "path": folder, "timeFilter": filter }), &emit).unwrap();

    // Both days are included whole; the instants on either side are not. A video has a file date too.
    let both = scan(days("modified", Some(("2024-05-01", MAY_1)), Some(("2024-05-02", MAY_1 + 2 * DAY))));
    assert_eq!(names(&both), ["clip.mp4", "first.png", "last.png"]);
    assert_eq!(both["photos"][1]["modifiedUnixMs"], MAY_1);
    // Reading counted only the files inside, and nothing was saved about the others: they were never opened.
    let reading: Vec<_> = std::mem::take(&mut *events.lock().unwrap()).into_iter().filter(|event| event["phase"] == "reading").collect();
    assert_eq!(reading.first().unwrap(), &json!({ "phase": "reading", "done": 1, "total": 3 }));
    assert_eq!(reading.last().unwrap(), &json!({ "phase": "reading", "done": 3, "total": 3 }));
    assert_eq!(remembered(&root, &folder), set(&["first.png", "last.png"]));
    // The session knows the folder as those photos only.
    let outside = folder.canonicalize().unwrap().join("before.png");
    assert!(run(&session, "photo_details", json!({ "path": outside })).is_err());
    assert!(run(&session, "photo_details", json!({ "path": both["photos"][1]["path"] })).is_ok());

    let from_only = scan(days("modified", Some(("2024-05-02", MAY_1 + DAY)), None));
    assert_eq!(names(&from_only), ["after.png", "last.png"]);
    let to_only = scan(days("modified", None, Some(("2024-04-30", MAY_1))));
    assert_eq!(names(&to_only), ["before.png"]);
    assert_eq!(remembered(&root, &folder), set(&["after.png", "before.png", "first.png", "last.png"]));

    // No file inside the dates is a finished scan of nothing, and the folder is the open one.
    let none = scan(days("modified", Some(("2030-01-01", MAY_1 + 3000 * DAY)), None));
    assert_eq!(names(&none), [] as [&str; 0]);
    assert_eq!(run(&session, "bird_species_list", Value::Null).unwrap()["folder"], json!(folder.canonicalize().unwrap()));
}

#[test]
fn a_scan_by_creation_date_uses_the_file_system_s_creation_time() {
    let (session, root) = scratch_session("filter-created");
    let folder = folder_of(&root, &[("old.png", tiny_png()), ("new.png", tiny_png())]);
    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_millis() as u64;
    // A modification date long past says nothing about when the file was created.
    #[cfg(not(target_os = "macos"))]
    set_modified(&folder.join("new.png"), MAY_1);
    let scan = |filter: Value| run(&session, "scan_folder", json!({ "path": folder, "timeFilter": filter })).unwrap();
    // File dates are compared as instants, so the calendar dates may be left out.
    let today = json!({ "field": "created", "fromUnixMs": now - HOUR, "toExclusiveUnixMs": now + HOUR });
    let has_creation_time = std::fs::metadata(folder.join("new.png")).and_then(|metadata| metadata.created()).is_ok();
    if !has_creation_time {
        // Without creation times nothing can be said to be inside the dates.
        assert_eq!(names(&scan(today)), [] as [&str; 0]);
        assert!(run(&session, "scan_folder", json!({ "path": folder })).unwrap()["photos"][0].get("createdUnixMs").is_none());
        return;
    }
    let found = scan(today.clone());
    assert_eq!(names(&found), ["new.png", "old.png"]);
    let created = found["photos"][0]["createdUnixMs"].as_u64().unwrap();
    assert!((now - HOUR..now + HOUR).contains(&created), "{created} is not near {now}");
    assert_eq!(names(&scan(json!({ "field": "created", "toExclusiveUnixMs": now - HOUR }))), [] as [&str; 0]);

    // Where a test can set the creation time, a file created on another day is left out unopened.
    #[cfg(any(target_os = "macos", windows))]
    {
        #[cfg(target_os = "macos")]
        use std::os::macos::fs::FileTimesExt;
        #[cfg(windows)]
        use std::os::windows::fs::FileTimesExt;
        let (session, root) = scratch_session("filter-created-set");
        let folder = folder_of(&root, &[("old.png", tiny_png()), ("new.png", tiny_png())]);
        let old = std::fs::File::options().write(true).open(folder.join("old.png")).unwrap();
        old.set_times(std::fs::FileTimes::new().set_created(UNIX_EPOCH + Duration::from_millis(MAY_1 + HOUR))).unwrap();
        drop(old);
        let scan = |filter: Value| run(&session, "scan_folder", json!({ "path": folder, "timeFilter": filter })).unwrap();
        assert_eq!(names(&scan(today)), ["new.png"]);
        assert_eq!(remembered(&root, &folder), set(&["new.png"]));
        let may = scan(json!({ "field": "created", "fromUnixMs": MAY_1, "toExclusiveUnixMs": MAY_1 + DAY }));
        assert_eq!(names(&may), ["old.png"]);
        assert_eq!(may["photos"][0]["createdUnixMs"], MAY_1 + HOUR);
        // The file was written today; only its creation time is in May.
        assert!(may["photos"][0]["modifiedUnixMs"].as_u64().unwrap() > now - HOUR);
        assert_eq!(names(&scan(json!({ "field": "modified", "fromUnixMs": MAY_1, "toExclusiveUnixMs": MAY_1 + DAY }))), [] as [&str; 0]);
    }
}

#[test]
fn a_scan_by_capture_date_reads_headers_and_keeps_the_photos_taken_inside_it() {
    let (session, root) = scratch_session("filter-captured");
    let folder = folder_of(&root, &[
        ("eve.jpg", taken("2024:04:30 23:30:00", None)),
        ("day.jpg", taken("2024:05:01 07:00:00", None)),
        // 09:00 on 1 May in UTC+8, though the camera's own clock still said 30 April.
        ("zone-in.jpg", taken("2024:04:30 20:00:00", Some("-05:00"))),
        // 12:30 on 2 May in UTC+8, though the camera's own clock said 1 May.
        ("zone-out.jpg", taken("2024:05:01 23:30:00", Some("-05:00"))),
        ("undated.png", tiny_png()),
        ("clip.mp4", Vec::new()),
    ]);
    // File dates inside the day don't make a photo taken that day.
    for name in ["eve.jpg", "undated.png", "clip.mp4"] {
        set_modified(&folder.join(name), MAY_1 + HOUR);
    }
    let events = std::sync::Mutex::new(Vec::new());
    let emit = |_: &str, data: Value| events.lock().unwrap().push(data);
    let scan = |args: Value| run_observed(&session, "scan_folder", args, &emit).unwrap();
    let filtered = |filter: Value| scan(json!({ "path": folder, "timeFilter": filter }));

    let day = filtered(days("captured", Some(("2024-05-01", MAY_1)), Some(("2024-05-01", MAY_1 + DAY))));
    assert_eq!(names(&day), ["day.jpg", "zone-in.jpg"]);
    assert_eq!(day["photos"][0]["capturedAt"], "2024-05-01T07:00:00");
    assert_eq!(day["photos"][1]["capturedAt"], "2024-04-30T20:00:00-05:00");
    // Every photo's header was read to learn its date, and is remembered.
    assert_eq!(remembered(&root, &folder), set(&["day.jpg", "eve.jpg", "undated.png", "zone-in.jpg", "zone-out.jpg"]));

    events.lock().unwrap().clear();
    let from_only = filtered(days("captured", Some(("2024-05-01", MAY_1)), None));
    assert_eq!(names(&from_only), ["day.jpg", "zone-in.jpg", "zone-out.jpg"]);
    // Those dates came from what the first scan saved: reading starts complete.
    let reading: Vec<_> = std::mem::take(&mut *events.lock().unwrap()).into_iter().filter(|event| event["phase"] == "reading").collect();
    assert_eq!(reading.first().unwrap(), &json!({ "phase": "reading", "done": 6, "total": 6 }));
    let to_only = filtered(days("captured", None, Some(("2024-04-30", MAY_1))));
    assert_eq!(names(&to_only), ["eve.jpg"]);

    // A photo with no capture date, and a video, are in the folder but in no scan by capture date.
    let all = scan(json!({ "path": folder }));
    assert_eq!(names(&all), ["clip.mp4", "day.jpg", "eve.jpg", "undated.png", "zone-in.jpg", "zone-out.jpg"]);
    let reading: Vec<_> = std::mem::take(&mut *events.lock().unwrap()).into_iter().filter(|event| event["phase"] == "reading").collect();
    assert_eq!(reading.first().unwrap(), &json!({ "phase": "reading", "done": 6, "total": 6 }));
}

#[test]
fn a_narrowed_scan_keeps_what_is_remembered_about_the_photos_it_leaves_out() {
    let (session, root) = scratch_session("filter-cache");
    let folder = folder_of(&root, &[("april.png", tiny_png()), ("may.png", tiny_png()), ("june.png", tiny_png())]);
    set_modified(&folder.join("april.png"), MAY_1 - 10 * DAY);
    set_modified(&folder.join("may.png"), MAY_1 + HOUR);
    set_modified(&folder.join("june.png"), MAY_1 + 40 * DAY);
    let everything = set(&["april.png", "june.png", "may.png"]);
    let events = std::sync::Mutex::new(Vec::new());
    let emit = |_: &str, data: Value| events.lock().unwrap().push(data);
    let scan = |args: Value| run_observed(&session, "scan_folder", args, &emit).unwrap();
    let may = days("modified", Some(("2024-05-01", MAY_1)), Some(("2024-05-01", MAY_1 + DAY)));

    scan(json!({ "path": folder }));
    assert_eq!(remembered(&root, &folder), everything);
    assert_eq!(names(&scan(json!({ "path": folder, "timeFilter": may }))), ["may.png"]);
    assert_eq!(remembered(&root, &folder), everything);

    // A photo inside the dates that changed is read again; the others are untouched.
    let bigger = {
        let image = image::RgbImage::new(9, 5);
        let mut bytes = std::io::Cursor::new(Vec::new());
        image.write_to(&mut bytes, image::ImageFormat::Png).unwrap();
        bytes.into_inner()
    };
    std::fs::write(folder.join("may.png"), bigger).unwrap();
    set_modified(&folder.join("may.png"), MAY_1 + 2 * HOUR);
    let changed = scan(json!({ "path": folder, "timeFilter": may }));
    assert_eq!((changed["photos"][0]["width"].as_u64(), changed["photos"][0]["height"].as_u64()), (Some(9), Some(5)));
    assert_eq!(remembered(&root, &folder), everything);
    // By capture date the whole folder is listed, and still nothing is forgotten.
    let captured = days("captured", Some(("2024-05-01", MAY_1)), None);
    assert_eq!(names(&scan(json!({ "path": folder, "timeFilter": captured }))), [] as [&str; 0]);
    assert_eq!(remembered(&root, &folder), everything);

    // Scanning everything again reads no header a second time.
    events.lock().unwrap().clear();
    let all = scan(json!({ "path": folder }));
    assert_eq!(names(&all), ["april.png", "june.png", "may.png"]);
    let reading: Vec<_> = std::mem::take(&mut *events.lock().unwrap()).into_iter().filter(|event| event["phase"] == "reading").collect();
    assert_eq!(reading.first().unwrap(), &json!({ "phase": "reading", "done": 3, "total": 3 }));

    // Only a scan of the whole folder forgets a file that is gone.
    std::fs::remove_file(folder.join("june.png")).unwrap();
    scan(json!({ "path": folder, "timeFilter": may }));
    assert_eq!(remembered(&root, &folder), everything);
    scan(json!({ "path": folder }));
    assert_eq!(remembered(&root, &folder), set(&["april.png", "may.png"]));
}

#[test]
fn a_scan_without_days_is_the_whole_folder_and_a_half_given_filter_is_refused() {
    let (session, root) = scratch_session("filter-none");
    let folder = folder_of(&root, &[("a.png", tiny_png()), ("b.png", tiny_png())]);
    set_modified(&folder.join("a.png"), MAY_1);
    let plain = run(&session, "scan_folder", json!({ "path": folder })).unwrap();
    assert_eq!(names(&plain), ["a.png", "b.png"]);
    for filter in [Value::Null, json!({ "field": "modified" }), json!({ "field": "captured", "from": null, "to": null })] {
        let scan = run(&session, "scan_folder", json!({ "path": folder, "timeFilter": filter })).unwrap();
        assert_eq!(scan["photos"], plain["photos"]);
    }

    let refused = |filter: Value| run(&session, "scan_folder", json!({ "path": folder, "timeFilter": filter })).unwrap_err();
    assert!(refused(json!({ "field": "taken", "fromUnixMs": MAY_1 })).starts_with("Invalid arguments"));
    assert!(refused(json!({ "field": "modified", "from": "2024-05-01" })).starts_with("Invalid arguments"));
    assert!(refused(json!({ "field": "captured", "fromUnixMs": MAY_1 })).starts_with("Invalid arguments"));
    assert!(refused(days("modified", Some(("2024-05-02", MAY_1 + DAY)), Some(("2024-05-01", MAY_1)))).starts_with("Invalid arguments"));
    // A refused scan leaves the session on the folder it had.
    assert_eq!(run(&session, "bird_species_list", Value::Null).unwrap()["folder"], json!(folder.canonicalize().unwrap()));
    assert!(run(&session, "photo_details", json!({ "path": plain["photos"][0]["path"] })).is_ok());
}
