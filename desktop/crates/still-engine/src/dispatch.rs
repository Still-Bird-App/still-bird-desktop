//! Maps a command name and its JSON arguments to a `still-session` call.

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use still_session::organize::{ExportEditIn, FolderFileIn, OrganizeFileIn, RestoreOrganizeIn};
use still_session::trash_cmd::{RestoreIn, TrashFileIn};
use still_session::BrowseSession;

#[derive(Deserialize)]
struct PathArgs {
    path: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ScanArgs {
    path: String,
    analysis_mode: Option<still_session::AnalysisMode>,
    region: Option<String>,
    time_filter: Option<still_session::ScanTimeFilter>,
}

#[derive(Deserialize)]
struct ListedArgs {
    folder: String,
    root: String,
    photos: Vec<still_session::ListedPhotoIn>,
}

#[derive(Deserialize)]
struct PathsArgs {
    paths: Vec<String>,
}

#[derive(Deserialize)]
struct AnalysisArgs {
    path: String,
    folder: Option<String>,
    region: Option<String>,
    #[serde(default)]
    mode: still_session::AnalysisMode,
}

#[derive(Deserialize, Default)]
struct AnalysisStatusArgs {
    #[serde(default)]
    mode: still_session::AnalysisMode,
}

#[derive(Deserialize)]
struct DetailArgs {
    path: String,
    region: [f64; 4],
    viewport: Option<[u32; 2]>,
}

#[derive(Deserialize)]
struct ReviewArgs {
    path: String,
    rating: u8,
    mark: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StatusArgs {
    count: usize,
    first_name: String,
    thumbnail_bytes: usize,
}

#[derive(Deserialize)]
struct TrashArgs {
    files: Vec<TrashFileIn>,
}

#[derive(Deserialize)]
struct RestoreArgs {
    entries: Vec<RestoreIn>,
}

#[derive(Deserialize)]
struct SpeciesArgs {
    path: String,
    code: String,
}

#[derive(Deserialize)]
struct RegionArgs {
    region: String,
    folder: String,
}

#[derive(Deserialize)]
struct OrganizeArgs {
    files: Vec<OrganizeFileIn>,
}

#[derive(serde::Deserialize)]
struct FolderArgs {
    files: Vec<FolderFileIn>,
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct MobileReviewArgs {
    path: String,
    revision: String,
    rating: Option<u8>,
    favorite: Option<bool>,
    trashed: Option<bool>,
}

#[cfg(test)]
pub fn run(session: &BrowseSession, cmd: &str, args: Value) -> Result<Value, String> {
    run_observed(session, cmd, args, &|_, _| {})
}

// Reserve or invalidate scan tickets on the input thread, before workers contend
// for the folder lock. A cancelled queued scan must never become the newest.
pub fn prepare_scan(session: &BrowseSession, cmd: &str) -> Option<u64> {
    match cmd {
        "scan_folder" | "scan_listed" => Some(still_session::begin_scan(session)),
        "cancel_scan" => { still_session::cancel_scan(session); None }
        "stop_scan" => { still_session::stop_scan(session); None }
        _ => None,
    }
}

#[cfg(test)]
/// `run`, with `emit(name, data)` for commands that report progress before they answer.
pub fn run_observed(
    session: &BrowseSession,
    cmd: &str,
    args: Value,
    emit: &(dyn Fn(&str, Value) + Sync),
) -> Result<Value, String> {
    run_prepared(session, cmd, args, prepare_scan(session, cmd), emit)
}

pub fn run_prepared(
    session: &BrowseSession,
    cmd: &str,
    args: Value,
    scan_ticket: Option<u64>,
    emit: &(dyn Fn(&str, Value) + Sync),
) -> Result<Value, String> {
    let _operation = matches!(cmd, "identify_photo" | "set_bird_region" | "bird_species_list" | "select_bird_species" | "clear_bird_species")
        .then(|| session.folder_operation());
    match cmd {
        "ping" => reply(env!("CARGO_PKG_VERSION")),
        "library_review_count" => {
            let PathArgs { path } = parse(args)?;
            reply(still_session::library_review_count(&path)?)
        }
        "startup_folder" => reply(still_session::startup_folder()),
        "inspect_folder" => {
            let PathArgs { path } = parse(args)?;
            reply(still_session::inspect_folder(session, &path)?)
        }
        "scan_folder" => {
            let ScanArgs { path, analysis_mode, region, time_filter } = parse(args)?;
            reply(still_session::scan_folder_with_ticket(session, scan_ticket.expect("reserved scan"), &path, analysis_mode, region.as_deref(), time_filter.as_ref(), &|progress| {
                if let Ok(data) = serde_json::to_value(progress) {
                    emit("scan_progress", data);
                }
            }, &|photos| {
                if let Ok(data) = serde_json::to_value(photos) {
                    emit("scan_photos", data);
                }
            })?)
        }
        "scan_listed" => {
            let ListedArgs { folder, root, photos } = parse(args)?;
            reply(still_session::scan_listed_with_ticket(session, scan_ticket.expect("reserved scan"), &folder, &root, photos)?)
        }
        "clear_removed_marks" => {
            let PathsArgs { paths } = parse(args)?;
            reply(still_session::clear_removed_marks(session, &paths)?)
        }
        "cancel_scan" | "stop_scan" => reply(()),
        "photo_thumbnail" => {
            let PathArgs { path } = parse(args)?;
            reply(still_session::photo_thumbnail(session, &path)?)
        }
        "photo_preview" => {
            let PathArgs { path } = parse(args)?;
            reply(still_session::photo_preview(session, &path)?)
        }
        "photo_region_preview" => {
            let DetailArgs { path, region, viewport } = parse(args)?;
            reply(still_session::photo_region_preview(session, &path, region, viewport)?)
        }
        "photo_details" => {
            let PathArgs { path } = parse(args)?;
            reply(still_session::photo_details(session, &path)?)
        }
        "mobile_reviews" => reply(still_session::mobile_reviews(session)?),
        "patch_mobile_review" => {
            let MobileReviewArgs { path, revision, rating, favorite, trashed } = parse(args)?;
            let (conflict, current) = still_session::mobile_review(session, &path, Some(&revision), rating, favorite, trashed)?;
            reply(serde_json::json!({ "conflict": conflict, "current": current }))
        }
        "save_review" => {
            let ReviewArgs { path, rating, mark } = parse(args)?;
            reply(still_session::save_review(session, &path, rating, &mark)?)
        }
        "note_browse_result" => {
            let StatusArgs { count, first_name, thumbnail_bytes } = parse(args)?;
            still_session::note_browse_result(count, &first_name, thumbnail_bytes);
            reply(())
        }
        "bird_identifier_status" => {
            let args: AnalysisStatusArgs = if args.is_null() { Default::default() } else { parse(args)? };
            reply(still_session::bird_analysis_status(session, args.mode))
        },
        "identify_photo" => {
            let AnalysisArgs { path, mode, folder, region } = parse(args)?;
            if let Some(folder) = folder {
                still_session::validate_bird_context(session, &folder, region.as_deref())?;
            }
            reply(still_session::analyze_photo(session, &path, mode)?)
        }
        "plan_trash" => {
            let TrashArgs { files } = parse(args)?;
            reply(still_session::trash_cmd::plan_trash(session, files)?)
        }
        "commit_trash" => {
            let TrashArgs { files } = parse(args)?;
            reply(still_session::trash_cmd::commit_trash(session, files)?)
        }
        "restore_trash" => {
            let RestoreArgs { entries } = parse(args)?;
            reply(still_session::trash_cmd::restore_trash(session, entries)?)
        }
        "bird_species_list" => reply(still_session::bird_species_list(session)?),
        "set_bird_region" => {
            let RegionArgs { region, folder } = parse(args)?;
            still_session::validate_bird_context(session, &folder, None)?;
            reply(still_session::set_bird_region(session, &region)?)
        }
        "select_bird_species" => {
            let SpeciesArgs { path, code } = parse(args)?;
            reply(still_session::select_bird_species(session, &path, &code)?)
        }
        "clear_bird_species" => {
            let PathArgs { path } = parse(args)?;
            reply(still_session::clear_bird_species(session, &path)?)
        }
        "organize_by_date" => {
            let OrganizeArgs { files } = parse(args)?;
            reply(still_session::organize::organize_by_date(session, files)?)
        }
        "organize_into_folders" => {
            let FolderArgs { files } = parse(args)?;
            reply(still_session::organize::organize_into_folders(session, files)?)
        }
        "restore_organize" => {
            let input: RestoreOrganizeIn = parse(args)?;
            reply(still_session::organize::restore_organize(session, input)?)
        }
        "export_edit" => {
            let input: ExportEditIn = parse(args)?;
            reply(still_session::organize::export_edit(session, input)?)
        }
        "measure_photo" => {
            let PathArgs { path } = parse(args)?;
            reply(still_session::organize::measure_photo(session, &path)?)
        }
        other => Err(format!("Unknown engine command: {other}")),
    }
}

fn parse<T: DeserializeOwned>(args: Value) -> Result<T, String> {
    serde_json::from_value(args).map_err(|error| format!("Invalid arguments: {error}"))
}

fn reply<T: Serialize>(value: T) -> Result<Value, String> {
    serde_json::to_value(value).map_err(|error| error.to_string())
}

#[cfg(test)]
mod time_filter_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::path::PathBuf;

    /// A session on a throwaway library, never the user's own.
    pub(super) fn scratch_session(name: &str) -> (BrowseSession, PathBuf) {
        let root = std::env::temp_dir().join(format!("still-engine-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        (BrowseSession::at(&root.join("library.sqlite"), root.join("thumbs")), root)
    }

    #[test]
    fn unknown_commands_are_reported() {
        let (session, _) = scratch_session("unknown");
        let error = run(&session, "format_disk", Value::Null).unwrap_err();
        assert!(error.contains("format_disk"));
    }

    #[test]
    fn bad_arguments_are_reported_without_panicking() {
        let (session, _) = scratch_session("arguments");
        let error = run(&session, "scan_folder", json!({ "folder": 3 })).unwrap_err();
        assert!(error.starts_with("Invalid arguments"));
    }

    #[test]
    fn ping_answers_with_the_engine_version() {
        let (session, _) = scratch_session("ping");
        assert_eq!(run(&session, "ping", Value::Null).unwrap(), json!(env!("CARGO_PKG_VERSION")));
    }

    #[test]
    fn mobile_review_uses_scanned_paths_and_restricted_atomic_merge() {
        let (session, root) = scratch_session("mobile-review");
        let photo = root.join("bird.png");
        std::fs::write(&photo, tiny_png()).unwrap();
        let path = photo.to_string_lossy().to_string();
        assert!(run(&session, "patch_mobile_review", json!({ "path": path, "revision": "0", "rating": 2 })).is_err());
        let scan = run(&session, "scan_folder", json!({ "path": root })).unwrap();
        let reviews = run(&session, "mobile_reviews", json!({})).unwrap();
        assert_eq!(reviews[0]["path"], scan["photos"][0]["path"]);
        let revision = reviews[0]["revision"].clone();
        assert!(run(&session, "patch_mobile_review", json!({ "path": path, "revision": revision, "mark": "none", "rating": 5 })).is_err());
        run(&session, "save_review", json!({ "path": path, "rating": 3, "mark": "trash" })).unwrap();
        let conflict = run(&session, "patch_mobile_review", json!({ "path": path, "revision": revision, "rating": 5 })).unwrap();
        assert_eq!(conflict["conflict"], true);
        let saved = run(&session, "patch_mobile_review", json!({ "path": path, "revision": conflict["current"]["revision"], "rating": 5 })).unwrap();
        assert_eq!(saved["conflict"], false);
        assert_eq!(saved["current"]["mark"], "trash");
        assert_eq!(saved["current"]["rating"], 5);
    }

    #[test]
    fn saving_requires_an_opened_folder() {
        let (session, _) = scratch_session("save");
        let error = run(&session, "save_review", json!({ "path": "/nowhere/a.jpg", "rating": 3, "mark": "keep" })).unwrap_err();
        assert!(error.contains("Open the photo's folder"));
    }

    #[test]
    fn a_scanned_folder_lists_photos_and_saves_reviews() {
        let (session, root) = scratch_session("scan");
        let photos = root.join("photos");
        std::fs::create_dir_all(&photos).unwrap();
        let photo = photos.join("heron.png");
        std::fs::write(&photo, tiny_png()).unwrap();
        let folder = photos.to_string_lossy().into_owned();
        let scan = run(&session, "scan_folder", json!({ "path": folder })).unwrap();
        let listed = scan["photos"].as_array().unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0]["name"], "heron.png");
        assert_eq!(listed[0]["rating"], 0);
        let path = listed[0]["path"].as_str().unwrap().to_string();

        run(&session, "save_review", json!({ "path": path, "rating": 4, "mark": "keep" })).unwrap();
        let again = run(&session, "scan_folder", json!({ "path": folder })).unwrap();
        assert_eq!(again["photos"][0]["rating"], 4);
        assert_eq!(again["photos"][0]["mark"], "keep");

        let thumb = run(&session, "photo_thumbnail", json!({ "path": path })).unwrap();
        assert!(thumb["jpegBase64"].as_str().is_some_and(|text| !text.is_empty()));
        assert!(thumb["width"].as_u64().unwrap() > 0);
    }

    #[test]
    fn a_scan_reports_progress_and_reuses_what_it_read() {
        let (session, root) = scratch_session("progress");
        let folder = root.join("photos");
        std::fs::create_dir_all(folder.join("day")).unwrap();
        for name in ["a.png", "b.png", "day/c.png"] {
            std::fs::write(folder.join(name), tiny_png()).unwrap();
        }
        let events = std::sync::Mutex::new(Vec::new());
        let emit = |name: &str, data: Value| events.lock().unwrap().push((name.to_string(), data));
        let args = json!({ "path": folder.to_string_lossy() });
        let first = run_observed(&session, "scan_folder", args.clone(), &emit).unwrap();
        let mut seen = std::mem::take(&mut *events.lock().unwrap());
        seen.retain(|(name, _)| name == "scan_progress");
        assert_eq!(seen.first().unwrap().1, json!({ "phase": "listing", "done": 0, "total": 0 }));
        // Nothing was known yet, so reading starts from zero and ends on the full count.
        assert!(seen.iter().any(|(_, data)| *data == json!({ "phase": "reading", "done": 0, "total": 3 })));
        assert_eq!(seen.last().unwrap().1, json!({ "phase": "reading", "done": 3, "total": 3 }));
        assert!(first["photos"][0]["width"].as_u64().unwrap() > 0);

        // The second scan answers from the saved facts: reading starts already complete.
        let again = run_observed(&session, "scan_folder", args.clone(), &emit).unwrap();
        let seen = std::mem::take(&mut *events.lock().unwrap());
        let reading: Vec<_> = seen.iter().filter(|(_, data)| data["phase"] == "reading").collect();
        assert_eq!(reading.first().unwrap().1, json!({ "phase": "reading", "done": 3, "total": 3 }));
        assert_eq!(again["photos"], first["photos"]);

        // A changed file is read again instead of trusted.
        let bigger = {
            use image::{DynamicImage, RgbImage};
            let mut bytes = Vec::new();
            DynamicImage::ImageRgb8(RgbImage::new(9, 5))
                .write_to(&mut std::io::Cursor::new(&mut bytes), image::ImageFormat::Png)
                .unwrap();
            bytes
        };
        std::fs::write(folder.join("a.png"), bigger).unwrap();
        let changed = run_observed(&session, "scan_folder", args, &emit).unwrap();
        let photo = changed["photos"].as_array().unwrap().iter().find(|photo| photo["name"] == "a.png").unwrap();
        assert_eq!((photo["width"].as_u64(), photo["height"].as_u64()), (Some(9), Some(5)));
    }

    /// The paths in a list of photos, sorted.
    fn paths_of(photos: &Value) -> Vec<String> {
        let mut paths: Vec<_> = photos.as_array().unwrap().iter().map(|photo| photo["path"].as_str().unwrap().to_string()).collect();
        paths.sort();
        paths
    }

    #[test]
    fn a_scan_shows_the_photos_it_has_finished_before_it_ends() {
        let (session, root) = scratch_session("shown-early");
        let (folder, other) = (root.join("photos"), root.join("other"));
        for directory in [&folder, &other] {
            std::fs::create_dir_all(directory).unwrap();
        }
        for name in ["a.png", "b.png"] {
            std::fs::write(folder.join(name), tiny_png()).unwrap();
        }
        std::fs::write(other.join("z.png"), tiny_png()).unwrap();
        let args = json!({ "path": folder.to_string_lossy() });
        let first = run(&session, "scan_folder", args.clone()).unwrap();
        let known = paths_of(&first["photos"]);
        run(&session, "save_review", json!({ "path": known[0], "rating": 4, "mark": "keep" })).unwrap();
        // Another folder is the open one when the first is scanned again with a new photo in it.
        run(&session, "scan_folder", json!({ "path": other.to_string_lossy() })).unwrap();
        assert!(run(&session, "photo_thumbnail", json!({ "path": known[0] })).is_err());
        std::fs::write(folder.join("c.png"), tiny_png()).unwrap();

        let shown = std::sync::Mutex::new(Vec::new());
        let emit = |name: &str, data: Value| {
            if name != "scan_photos" { return; }
            // While the scan runs, the window can already draw and review what it was handed.
            for photo in data["photos"].as_array().unwrap() {
                let path = photo["path"].as_str().unwrap();
                assert!(run(&session, "photo_thumbnail", json!({ "path": path })).is_ok(), "{path}");
                assert!(run(&session, "photo_preview", json!({ "path": path })).is_ok(), "{path}");
                assert!(run(&session, "photo_details", json!({ "path": path })).is_ok(), "{path}");
                assert!(run(&session, "save_review", json!({ "path": path, "rating": photo["rating"], "mark": photo["mark"] })).is_ok());
            }
            shown.lock().unwrap().push(data);
        };
        let scan = run_observed(&session, "scan_folder", args.clone(), &emit).unwrap();
        let shown = shown.into_inner().unwrap();
        // The two photos read last time are shown at once, with their reviews. The new one
        // is read within the same moment, so it arrives with the scan's answer.
        assert_eq!(paths_of(&shown[0]["photos"]), known);
        let reviewed = shown[0]["photos"].as_array().unwrap().iter().find(|photo| photo["path"] == known[0].as_str()).unwrap();
        assert_eq!((reviewed["rating"].as_u64(), reviewed["mark"].as_str()), (Some(4), Some("keep")));
        assert!(reviewed["width"].as_u64().unwrap() > 0);
        let last = paths_of(&scan["photos"]);
        assert_eq!(last.len(), 3);
        assert!(shown.iter().all(|batch| paths_of(&batch["photos"]).iter().all(|path| last.contains(path))));
        assert!(scan.get("unscanned").is_none());

        // A scan with nothing left to read says it all in its answer.
        let quiet = |name: &str, _: Value| assert_ne!(name, "scan_photos");
        run_observed(&session, "scan_folder", args.clone(), &quiet).unwrap();

        // A cancelled scan leaves the session on the open folder alone.
        run(&session, "scan_folder", json!({ "path": other.to_string_lossy() })).unwrap();
        std::fs::write(folder.join("d.png"), tiny_png()).unwrap();
        let cancel = |name: &str, _: Value| {
            if name == "scan_photos" { run(&session, "cancel_scan", Value::Null).unwrap(); }
        };
        let error = run_observed(&session, "scan_folder", args, &cancel).unwrap_err();
        assert!(error.contains("cancelled"), "{error}");
        assert!(run(&session, "photo_thumbnail", json!({ "path": known[0] })).is_err());
        assert!(run(&session, "photo_thumbnail", json!({ "path": other.join("z.png").to_string_lossy() })).is_ok());
    }

    #[test]
    fn a_stopped_scan_opens_the_folder_on_the_photos_it_finished() {
        let (session, root) = scratch_session("stopped");
        let (folder, other) = (root.join("photos"), root.join("other"));
        for directory in [&folder, &other] {
            std::fs::create_dir_all(directory).unwrap();
        }
        for name in ["a.png", "b.png"] {
            std::fs::write(folder.join(name), tiny_png()).unwrap();
        }
        std::fs::write(other.join("z.png"), tiny_png()).unwrap();
        let args = json!({ "path": folder.to_string_lossy() });
        let known = paths_of(&run(&session, "scan_folder", args.clone()).unwrap()["photos"]);
        run(&session, "scan_folder", json!({ "path": other.to_string_lossy() })).unwrap();
        for name in ["c.png", "d.png", "e.png"] {
            std::fs::write(folder.join(name), tiny_png()).unwrap();
        }

        // Stop as soon as the first photos are shown, before any new one is read.
        let stop = |name: &str, _: Value| {
            if name == "scan_photos" { run(&session, "stop_scan", Value::Null).unwrap(); }
        };
        let stopped = run_observed(&session, "scan_folder", args.clone(), &stop).unwrap();
        assert_eq!(paths_of(&stopped["photos"]), known);
        assert_eq!(stopped["unscanned"], 3);
        // The folder is open on those photos: they can be drawn and reviewed, the rest cannot.
        assert!(run(&session, "photo_thumbnail", json!({ "path": known[0] })).is_ok());
        assert!(run(&session, "save_review", json!({ "path": known[1], "rating": 2, "mark": "none" })).is_ok());
        let unread = folder.join("c.png");
        assert!(run(&session, "save_review", json!({ "path": unread.to_string_lossy(), "rating": 1, "mark": "none" })).is_err());
        assert_eq!(run(&session, "inspect_folder", json!({ "path": folder })).unwrap()["isFirstOpen"], false);

        // The next scan reads the rest and keeps what was saved meanwhile.
        let rest = run(&session, "scan_folder", args).unwrap();
        assert_eq!(rest["photos"].as_array().unwrap().len(), 5);
        assert!(rest.get("unscanned").is_none());
        let rated = rest["photos"].as_array().unwrap().iter().find(|photo| photo["path"] == known[1].as_str()).unwrap();
        assert_eq!(rated["rating"], 2);
    }

    #[test]
    fn stopping_a_scan_that_has_finished_nothing_cancels_it() {
        let (session, root) = scratch_session("stopped-early");
        let (open, slow) = (root.join("open"), root.join("slow"));
        for folder in [&open, &slow] {
            std::fs::create_dir_all(folder).unwrap();
            std::fs::write(folder.join("heron.png"), tiny_png()).unwrap();
        }
        let scan = run(&session, "scan_folder", json!({ "path": open.to_string_lossy() })).unwrap();
        let path = scan["photos"][0]["path"].as_str().unwrap().to_string();
        let stop = |_: &str, _: Value| {
            run(&session, "stop_scan", Value::Null).unwrap();
        };
        let error = run_observed(&session, "scan_folder", json!({ "path": slow.to_string_lossy() }), &stop).unwrap_err();
        assert!(error.contains("cancelled"), "{error}");
        assert!(run(&session, "photo_thumbnail", json!({ "path": path })).is_ok());
        // A stop meant for that scan does not end the next one.
        let next = run(&session, "scan_folder", json!({ "path": slow.to_string_lossy() })).unwrap();
        assert_eq!(next["photos"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn inspection_uses_canonical_paths_and_recognizes_legacy_folder_state() {
        let (session, root) = scratch_session("inspect");
        let library = still_core::ReviewLibrary::open_read_write(&root.join("library.sqlite")).unwrap();
        let folder = root.join("photos");
        std::fs::create_dir_all(&folder).unwrap();
        let path = std::fs::canonicalize(&folder).unwrap();
        let key = path.to_str().unwrap();
        let args = json!({ "path": folder.join(".") });
        let inspect = || run(&session, "inspect_folder", args.clone()).unwrap();
        let first = inspect();
        assert_eq!(first["canonicalPath"], key);
        assert_eq!(first["isFirstOpen"], true);
        assert_eq!(first["isNetworkFolder"], false);
        assert_eq!(first["confirmedRegion"], Value::Null);
        assert!(!library.has_opened_folder(key).unwrap());
        let cache = still_core::ThumbnailStore::new(root.join("thumbs")).scan_cache_path(&path);
        std::fs::create_dir_all(cache.parent().unwrap()).unwrap();
        std::fs::write(&cache, "{}").unwrap();
        assert_eq!(inspect()["isFirstOpen"], false);
        std::fs::remove_file(cache).unwrap();
        assert_eq!(inspect()["isFirstOpen"], true);
        let scanned = run(&session, "scan_folder", args.clone()).unwrap();
        assert!(scanned.get("analysisSummary").is_none());
        assert!(library.has_opened_folder(key).unwrap());
        assert_eq!(inspect()["isFirstOpen"], false);

        let old = root.join("with-region");
        std::fs::create_dir(&old).unwrap();
        let old = old.canonicalize().unwrap();
        library.set_folder_bird_region(old.to_str().unwrap(), "malaysia").unwrap();
        let saved = run(&session, "inspect_folder", json!({ "path": old })).unwrap();
        assert_eq!(saved["isFirstOpen"], false);
        assert_eq!(saved["confirmedRegion"], "malaysia");
        assert!(run(&session, "inspect_folder", json!({ "path": root.join("library.sqlite") })).is_err());
    }

    #[test]
    fn a_cancelled_queued_scan_cannot_replace_a_later_open() {
        let (session, root) = scratch_session("queued-scan");
        let abandoned = root.join("abandoned");
        std::fs::create_dir(&abandoned).unwrap();
        let ticket = prepare_scan(&session, "scan_folder");
        run(&session, "cancel_scan", Value::Null).unwrap();
        run(&session, "scan_folder", json!({ "path": root })).unwrap();
        let stale = run_prepared(&session, "scan_folder", json!({ "path": abandoned }), ticket, &|_, _| panic!("stale progress"));
        assert!(stale.unwrap_err().contains("cancelled"));
        assert_eq!(run(&session, "inspect_folder", json!({ "path": abandoned })).unwrap()["isFirstOpen"], true);
        assert_eq!(run(&session, "bird_species_list", Value::Null).unwrap()["folder"], json!(root.canonicalize().unwrap()));
    }

    #[test]
    fn cancelled_joint_scan_resumes_saved_facts_and_birds_without_switching_folders() {
        let (session, root) = scratch_session("joint-resume");
        let next = root.join("new");
        std::fs::create_dir(&next).unwrap();
        run(&session, "scan_folder", json!({ "path": root })).unwrap();
        std::fs::write(next.join("bird.png"), tiny_png()).unwrap();
        let args = json!({ "path": next, "analysisMode": "best" });
        let inspect = || run(&session, "inspect_folder", json!({ "path": next })).unwrap();
        if inspect()["qualityReady"] != true {
            assert!(run(&session, "scan_folder", args).is_err());
            assert_eq!(inspect()["isFirstOpen"], true);
            return;
        }
        let cancel = |_: &str, event: Value| {
            if event["phase"] == "analyzing" && event["done"] == 1 {
                run(&session, "cancel_scan", Value::Null).unwrap();
            }
        };
        assert!(run_observed(&session, "scan_folder", args.clone(), &cancel).unwrap_err().contains("cancelled"));
        assert_eq!(inspect()["isFirstOpen"], true);
        assert_eq!(run(&session, "bird_species_list", Value::Null).unwrap()["folder"], json!(root.canonicalize().unwrap()));
        let resumed = run_observed(&session, "scan_folder", args, &|_, event| {
            if event["phase"] == "analyzing" { assert_eq!(event["done"], 1); }
        }).unwrap();
        assert_eq!(resumed["analysisSummary"], json!({ "mode": "best", "analyzed": 0, "skipped": 1, "failed": 0 }));
        assert_eq!(resumed["photos"][0]["width"], 24);
        assert!(resumed["birds"][0]["qualityScore"].is_number());
        assert_eq!(inspect()["isFirstOpen"], false);
    }

    #[test]
    fn a_cancelled_scan_keeps_the_folder_that_was_open() {
        let (session, root) = scratch_session("cancel");
        let open = root.join("open");
        let slow = root.join("slow");
        for folder in [&open, &slow] {
            std::fs::create_dir_all(folder).unwrap();
            std::fs::write(folder.join("heron.png"), tiny_png()).unwrap();
        }
        let scan = run(&session, "scan_folder", json!({ "path": open.to_string_lossy() })).unwrap();
        let path = scan["photos"][0]["path"].as_str().unwrap().to_string();

        // Cancel as soon as the scan says it started, the way the window's button does.
        let cancel = |_: &str, _: Value| {
            run(&session, "cancel_scan", Value::Null).unwrap();
        };
        let error = run_observed(&session, "scan_folder", json!({ "path": slow.to_string_lossy() }), &cancel).unwrap_err();
        assert!(error.contains("cancelled"), "{error}");
        assert_eq!(run(&session, "inspect_folder", json!({ "path": slow })).unwrap()["isFirstOpen"], true);
        // Thumbnails still come from the folder that finished scanning.
        assert!(run(&session, "photo_thumbnail", json!({ "path": path })).is_ok());
        let other = slow.join("heron.png");
        assert!(run(&session, "photo_thumbnail", json!({ "path": other.to_string_lossy() })).is_err());
    }

    #[test]
    fn quality_only_round_trips_through_the_engine_and_reopened_library() {
        let (session, root) = scratch_session("quality-only");
        let photo = root.join("bird.png");
        std::fs::write(&photo, tiny_png()).unwrap();
        let scan = run(&session, "scan_folder", json!({ "path": root })).unwrap();
        let file = &scan["photos"][0];
        let path = file["path"].as_str().unwrap();
        let record = still_core::BirdIdentificationRecord {
            path: still_core::standardized_review_path(path).unwrap(),
            bytes: file["bytes"].as_i64().unwrap(),
            modified_at: still_core::apple_seconds(file["modifiedUnixMs"].as_u64().unwrap()),
            result_id: still_core::DETECTION_RESULT_ID.into(), level: "unknown".into(),
            label: "Bird detected".into(), species_code: None, confidence: 0.0, candidates: vec![],
            bird_box: Some(still_core::NormalizedBox { x: 0.0, y: 0.0, width: 1.0, height: 1.0 }),
            detector_score: 0.9, selected_species: None, model_result: None,
        };
        let library = still_core::ReviewLibrary::open_read_write(&root.join("library.sqlite")).unwrap();
        library.save_bird_cache(&record, None).unwrap();
        drop(library);
        let result = run(&session, "identify_photo", json!({ "path": path, "mode": "best" })).unwrap();
        assert_eq!(result["speciesAnalyzed"], false);
        assert!(result["qualityScore"].is_number());
        assert_eq!(result["recommendedDelete"], true);
        assert!(result["deleteReasons"].as_array().unwrap().contains(&json!("blurry")));
        assert!(result["speciesCode"].is_null());
        drop(session);
        let reopened = BrowseSession::at(&root.join("library.sqlite"), root.join("thumbs"));
        let scan = run(&reopened, "scan_folder", json!({ "path": root })).unwrap();
        assert_eq!(scan["birds"][0], result);
        let repeated = run(&reopened, "identify_photo", json!({ "path": path, "mode": "best" })).unwrap();
        assert_eq!(repeated, result);
    }

    #[test]
    fn folder_regions_require_confirmation_persist_and_reject_stale_tasks() {
        let (session, root) = scratch_session("folder-regions");
        let a = root.join("A");
        let b = root.join("B");
        for folder in [&a, &b] {
            std::fs::create_dir_all(folder).unwrap();
            std::fs::write(folder.join("bird.png"), tiny_png()).unwrap();
        }
        let scan = run(&session, "scan_folder", json!({ "path": a })).unwrap();
        let path = scan["photos"][0]["path"].as_str().unwrap();
        let initial = run(&session, "bird_species_list", Value::Null).unwrap();
        assert_eq!(initial["confirmed"], false, "legacy default is only a preselection");
        let error = run(&session, "identify_photo", json!({ "path": path, "mode": "identify" })).unwrap_err();
        assert!(error.contains("Choose a bird region"));
        assert_eq!(run(&session, "bird_species_list", Value::Null).unwrap()["confirmed"], false);
        assert!(run(&session, "set_bird_region", json!({ "folder": a, "region": "not-installed" })).is_err());
        run(&session, "set_bird_region", json!({ "folder": a, "region": "singapore" })).unwrap();
        run(&session, "save_review", json!({ "path": path, "rating": 5, "mark": "keep" })).unwrap();
        let code = initial["species"][0]["code"].as_str().unwrap();
        let manual = run(&session, "select_bird_species", json!({ "path": path, "code": code })).unwrap();
        run(&session, "scan_folder", json!({ "path": b })).unwrap();
        assert_eq!(run(&session, "bird_species_list", Value::Null).unwrap()["confirmed"], false);
        run(&session, "set_bird_region", json!({ "folder": b, "region": "sichuan" })).unwrap();
        let stale = run(&session, "identify_photo", json!({ "path": path, "folder": a, "region": "singapore" })).unwrap_err();
        assert!(stale.contains("folder changed"));
        assert!(run(&session, "set_bird_region", json!({ "folder": a, "region": "malaysia" })).is_err());
        run(&session, "scan_folder", json!({ "path": a })).unwrap();
        assert_eq!(run(&session, "bird_species_list", Value::Null).unwrap()["regionId"], "singapore");
        run(&session, "set_bird_region", json!({ "folder": a, "region": "malaysia" })).unwrap();
        let stale = run(&session, "identify_photo", json!({ "path": path, "folder": a, "region": "singapore" })).unwrap_err();
        assert!(stale.contains("region changed"));
        let scan = run(&session, "scan_folder", json!({ "path": a })).unwrap();
        assert_eq!(scan["photos"][0]["rating"], 5);
        assert_eq!(scan["photos"][0]["mark"], "keep");
        assert_eq!(scan["birds"][0]["speciesCode"], manual["speciesCode"]);
        assert_eq!(scan["birds"][0]["manual"], true);
        drop(session);
        let reopened = BrowseSession::at(&root.join("library.sqlite"), root.join("thumbs"));
        for (folder, region) in [(&a, "malaysia"), (&b, "sichuan")] {
            run(&reopened, "scan_folder", json!({ "path": folder.join(".") })).unwrap();
            let list = run(&reopened, "bird_species_list", Value::Null).unwrap();
            assert_eq!(list["regionId"], region);
            assert_eq!(list["confirmed"], true);
        }
    }

    #[test]
    fn analysis_modes_are_validated_and_legacy_calls_default_to_both() {
        let legacy: AnalysisArgs = parse(json!({ "path": "/photo.jpg" })).unwrap();
        assert_eq!(legacy.mode, still_session::AnalysisMode::Both);
        for mode in ["identify", "best", "both"] {
            assert!(parse::<AnalysisArgs>(json!({ "path": "/photo.jpg", "mode": mode })).is_ok());
        }
        assert!(parse::<AnalysisArgs>(json!({ "path": "/photo.jpg", "mode": "typo" })).is_err());
    }

    #[test]
    fn videos_are_listed_but_never_identified() {
        let (session, root) = scratch_session("video");
        let folder = root.join("photos");
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("clip.MOV"), b"not really a movie").unwrap();
        std::fs::write(folder.join("heron.png"), tiny_png()).unwrap();
        let scan = run(&session, "scan_folder", json!({ "path": folder.to_string_lossy() })).unwrap();
        let photos = scan["photos"].as_array().unwrap();
        assert_eq!(photos.len(), 2);
        let clip = photos.iter().find(|photo| photo["name"] == "clip.MOV").unwrap();
        assert_eq!(clip["media"], "video");
        assert_eq!(photos.iter().find(|photo| photo["name"] == "heron.png").unwrap()["media"], "photo");
        let error = run(&session, "identify_photo", json!({ "path": clip["path"] })).unwrap_err();
        assert!(error.contains("video"));
    }

    #[test]
    fn a_chosen_species_survives_a_rescan_and_can_be_cleared() {
        let (session, root) = scratch_session("species");
        let folder = root.join("photos");
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("heron.png"), tiny_png()).unwrap();
        let scan = run(&session, "scan_folder", json!({ "path": folder.to_string_lossy() })).unwrap();
        let path = scan["photos"][0]["path"].as_str().unwrap().to_string();
        let list = run(&session, "bird_species_list", Value::Null).unwrap();
        let species = list["species"].as_array().unwrap();
        assert!(species.len() > 100, "the Singapore list is installed");
        assert!(species.iter().any(|bird| bird["chineseName"].is_string()));
        let code = species[0]["code"].as_str().unwrap();
        let chosen = run(&session, "select_bird_species", json!({ "path": path, "code": code })).unwrap();
        assert_eq!(chosen["manual"], true);
        assert_eq!(chosen["speciesCode"], code);
        assert_eq!(chosen["level"], "species");
        let again = run(&session, "scan_folder", json!({ "path": folder.to_string_lossy() })).unwrap();
        assert_eq!(again["birds"][0]["speciesCode"], code);
        assert_eq!(again["birds"][0]["manual"], true);
        // No model result was saved under the choice, so clearing removes the row.
        assert_eq!(run(&session, "clear_bird_species", json!({ "path": path })).unwrap(), Value::Null);
        let cleared = run(&session, "scan_folder", json!({ "path": folder.to_string_lossy() })).unwrap();
        assert!(cleared["birds"].as_array().unwrap().is_empty());
        assert!(run(&session, "select_bird_species", json!({ "path": path, "code": "notabird" })).is_err());
    }

    #[test]
    fn organizing_moves_files_and_their_reviews_and_undo_moves_them_back() {
        let (session, root) = scratch_session("organize");
        let folder = root.join("photos");
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("heron.png"), tiny_png()).unwrap();
        let scan = run(&session, "scan_folder", json!({ "path": folder.to_string_lossy() })).unwrap();
        let photo = &scan["photos"][0];
        let path = photo["path"].as_str().unwrap().to_string();
        run(&session, "save_review", json!({ "path": path, "rating": 5, "mark": "keep" })).unwrap();
        let organized = run(&session, "organize_by_date", json!({ "files": [{
            "path": path, "bytes": photo["bytes"], "modifiedUnixMs": photo["modifiedUnixMs"], "day": "2024-05-01"
        }] })).unwrap();
        assert_eq!(organized["failures"].as_array().unwrap().len(), 0);
        let moved_to = organized["moved"][0]["to"].as_str().unwrap().to_string();
        assert!(moved_to.ends_with("2024-05-01/heron.png") || moved_to.ends_with("2024-05-01\\heron.png"));
        assert!(!std::path::Path::new(&path).exists());
        let rescanned = run(&session, "scan_folder", json!({ "path": folder.to_string_lossy() })).unwrap();
        assert_eq!(rescanned["photos"][0]["relativePath"], "2024-05-01/heron.png");
        assert_eq!(rescanned["photos"][0]["rating"], 5);
        let restored = run(&session, "restore_organize", json!({
            "moved": organized["moved"], "createdFolders": organized["createdFolders"]
        })).unwrap();
        assert_eq!(restored["moved"].as_array().unwrap().len(), 1);
        assert!(std::path::Path::new(&path).exists());
        assert!(!folder.join("2024-05-01").exists(), "the empty date folder is removed");
        let back = run(&session, "scan_folder", json!({ "path": folder.to_string_lossy() })).unwrap();
        assert_eq!(back["photos"][0]["rating"], 5);
    }

    #[test]
    fn organizing_into_nested_folders_creates_them_and_undo_removes_them() {
        let (session, root) = scratch_session("organize-nested");
        let folder = root.join("photos");
        std::fs::create_dir_all(folder.join("Passeriformes")).unwrap();
        std::fs::write(folder.join("bulbul.png"), tiny_png()).unwrap();
        std::fs::write(folder.join("odd.png"), tiny_png()).unwrap();
        let scan = run(&session, "scan_folder", json!({ "path": folder.to_string_lossy() })).unwrap();
        let photo = |name: &str| scan["photos"].as_array().unwrap().iter().find(|p| p["name"] == name).unwrap().clone();
        let (bulbul, odd) = (photo("bulbul.png"), photo("odd.png"));
        run(&session, "save_review", json!({ "path": bulbul["path"], "rating": 4, "mark": "none" })).unwrap();
        let organized = run(&session, "organize_into_folders", json!({ "files": [
            { "path": bulbul["path"], "bytes": bulbul["bytes"], "modifiedUnixMs": bulbul["modifiedUnixMs"],
              "folder": ["Passeriformes", "鹎科 Pycnonotidae", "Pycnonotus"] },
            { "path": odd["path"], "bytes": odd["bytes"], "modifiedUnixMs": odd["modifiedUnixMs"], "folder": ["..", "escape"] },
        ] })).unwrap();
        assert_eq!(organized["moved"].as_array().unwrap().len(), 1);
        assert!(organized["failures"][0].as_str().unwrap().contains("odd.png"), "a folder name that climbs out is refused");
        // The order folder already existed, so only the two below it are new.
        assert_eq!(organized["createdFolders"].as_array().unwrap().len(), 2);
        let rescanned = run(&session, "scan_folder", json!({ "path": folder.to_string_lossy() })).unwrap();
        let moved = rescanned["photos"].as_array().unwrap().iter().find(|p| p["name"] == "bulbul.png").unwrap().clone();
        assert_eq!(moved["relativePath"], "Passeriformes/鹎科 Pycnonotidae/Pycnonotus/bulbul.png");
        assert_eq!(moved["rating"], 4);
        let restored = run(&session, "restore_organize", json!({
            "moved": organized["moved"], "createdFolders": organized["createdFolders"]
        })).unwrap();
        assert_eq!(restored["moved"].as_array().unwrap().len(), 1);
        assert!(folder.join("bulbul.png").exists());
        assert!(!folder.join("Passeriformes").join("鹎科 Pycnonotidae").exists(), "the folders organizing made are removed");
        assert!(folder.join("Passeriformes").exists(), "a folder that was already there stays");
    }

    #[test]
    fn an_edited_copy_is_saved_next_to_the_original() {
        let (session, root) = scratch_session("edit");
        let folder = root.join("photos");
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("heron.png"), tiny_png()).unwrap();
        let scan = run(&session, "scan_folder", json!({ "path": folder.to_string_lossy() })).unwrap();
        let path = scan["photos"][0]["path"].as_str().unwrap().to_string();
        let destination = folder.join("heron edited.jpg");
        let existing_part = folder.join(format!(".still-edit-{}.part", std::process::id()));
        std::fs::write(&existing_part, b"another save").unwrap();
        let saved = run(&session, "export_edit", json!({
            "path": path,
            "edit": { "quarterTurns": 1, "crop": [0.0, 0.0, 1.0, 0.5] },
            "format": "jpeg",
            "destination": destination.to_string_lossy(),
        })).unwrap();
        assert_eq!(saved, json!(destination.to_string_lossy()));
        let copy = image::open(&destination).unwrap();
        // 24×16 turned is 16×24; the top half is 16×12.
        assert_eq!((copy.width(), copy.height()), (16, 12));
        let saved_bytes = std::fs::read(&destination).unwrap();
        let collision = run(&session, "export_edit", json!({
            "path": path, "edit": {}, "format": "png", "destination": destination,
        })).unwrap_err();
        assert!(collision.contains("already exists"));
        assert_eq!(std::fs::read(&destination).unwrap(), saved_bytes);
        assert_eq!(std::fs::read(existing_part).unwrap(), b"another save");
        let same = run(&session, "export_edit", json!({
            "path": path, "edit": {}, "format": "png", "destination": path,
        }));
        assert!(same.is_err());

        // Overwrite an existing copy in another folder when overwrite is true.
        let other_dir = root.join("exports");
        std::fs::create_dir_all(&other_dir).unwrap();
        let copy_dest = other_dir.join("heron copy.jpg");
        std::fs::write(&copy_dest, b"old bytes").unwrap();
        let overwritten_copy = run(&session, "export_edit", json!({
            "path": path,
            "edit": { "quarterTurns": 1 },
            "format": "jpeg",
            "destination": copy_dest.to_string_lossy(),
            "overwrite": true,
        })).unwrap();
        assert_eq!(overwritten_copy, json!(copy_dest.to_string_lossy()));
        assert_eq!((image::open(&copy_dest).unwrap().width(), image::open(&copy_dest).unwrap().height()), (16, 24));

        // Overwriting the original in place requires matching format, preserves reviews, and updates dimensions.
        run(&session, "save_review", json!({ "path": path, "rating": 5, "mark": "keep" })).unwrap();
        let original_bytes = std::fs::read(&path).unwrap();
        let wrong_format = run(&session, "export_edit", json!({
            "path": path, "edit": { "quarterTurns": 1 }, "format": "jpeg", "destination": path, "overwrite": true,
        })).unwrap_err();
        assert!(wrong_format.contains("JPEG, PNG, and TIFF"));
        assert_eq!(std::fs::read(&path).unwrap(), original_bytes);

        let overwritten = run(&session, "export_edit", json!({
            "path": path,
            "edit": { "quarterTurns": 1, "crop": [0.0, 0.0, 1.0, 0.5] },
            "format": "png",
            "destination": path,
            "overwrite": true,
        })).unwrap();
        assert_eq!(overwritten, json!(path));
        let edited_original = image::open(&path).unwrap();
        assert_eq!((edited_original.width(), edited_original.height()), (16, 12));
        let details = run(&session, "photo_details", json!({ "path": path })).unwrap();
        assert_eq!((details["width"].as_u64(), details["height"].as_u64()), (Some(16), Some(12)));
        let thumb = run(&session, "photo_thumbnail", json!({ "path": path })).unwrap();
        assert_eq!((thumb["width"].as_u64(), thumb["height"].as_u64()), (Some(16), Some(12)));
        let rescan = run(&session, "scan_folder", json!({ "path": folder.to_string_lossy() })).unwrap();
        let heron_after = rescan["photos"].as_array().unwrap().iter()
            .find(|p| p["path"] == json!(path)).unwrap();
        assert_eq!(heron_after["width"], 16);
        assert_eq!(heron_after["height"], 12);
        assert_eq!(heron_after["rating"], 5);
        assert_eq!(heron_after["mark"], "keep");

        // Non-writable original formats (such as HEIC) cannot be overwritten in place.
        let heic = folder.join("bird.heic");
        std::fs::write(&heic, tiny_png()).unwrap();
        let heic_scan = run(&session, "scan_folder", json!({ "path": folder.to_string_lossy() })).unwrap();
        let heic_path = heic_scan["photos"].as_array().unwrap().iter()
            .find(|p| p["name"] == "bird.heic").unwrap()["path"].as_str().unwrap().to_string();
        assert!(run(&session, "export_edit", json!({
            "path": heic_path, "edit": {}, "format": "jpeg", "destination": heic_path, "overwrite": true,
        })).is_err());

        let measured = run(&session, "measure_photo", json!({ "path": path })).unwrap();
        assert!(measured["focusScore"].as_i64().is_some());
    }

    #[test]
    fn region_command_returns_source_pixels_and_validates_arguments() {
        let (session, root) = scratch_session("detail");
        let folder = root.join("photos");
        std::fs::create_dir_all(&folder).unwrap();
        let path = folder.join("bird.png");
        std::fs::write(&path, tiny_png()).unwrap();
        run(&session, "scan_folder", json!({ "path": folder })).unwrap();
        let result = run(&session, "photo_region_preview", json!({
            "path": path, "region": [0.5, 0.5, 0.5, 0.5]
        })).unwrap();
        assert_eq!(result["source"], "original");
        assert_eq!(result["sourceWidth"], 24);
        assert_eq!(result["sourceHeight"], 16);
        assert_eq!(result["width"], 12);
        assert_eq!(result["height"], 8);
        assert_eq!(result["pixelRect"], json!([12, 8, 12, 8]));
        assert!(!result["jpegBase64"].as_str().unwrap().is_empty());
        for args in [json!({ "path": path }), json!({ "path": path, "region": [0, 0, 2, 1] }),
            json!({ "path": path, "region": [0, 0, 1, 1], "viewport": [99999, 10] })] {
            assert!(run(&session, "photo_region_preview", args).is_err());
        }
        let raw = folder.join("bird.nef");
        let mut jpeg = Vec::new();
        image::codecs::jpeg::JpegEncoder::new(&mut jpeg)
            .encode_image(&image::load_from_memory(&tiny_png()).unwrap().to_rgb8()).unwrap();
        let mut bytes = b"II*\0\x08\0\0\0padding".to_vec();
        bytes.extend(jpeg);
        std::fs::write(&raw, bytes).unwrap();
        let result = run(&session, "photo_region_preview", json!({
            "path": raw, "region": [0, 0, 1, 1], "viewport": [2000, 1000]
        })).unwrap();
        assert_eq!(result["source"], "embedded_preview");
        assert_eq!(result["sourceWidth"], 24);
        assert_eq!(result["width"], 24);
        std::fs::write(&raw, b"II*\0 no preview").unwrap();
        assert!(run(&session, "photo_region_preview", json!({ "path": raw, "region": [0, 0, 1, 1] }))
            .unwrap_err().contains("no usable embedded JPEG preview"));
    }

    #[test]
    fn a_listed_library_opens_before_its_originals_are_on_disk() {
        let (session, root) = scratch_session("listed");
        let assets = root.join("library").join("assets");
        let album = root.join("library").join("albums").join("a1").join("Birds");
        std::fs::create_dir_all(&assets).unwrap();
        std::fs::create_dir_all(&album).unwrap();
        let listing = |favorite: bool| json!({ "folder": album, "root": assets, "photos": [
            { "relativePath": "AAAA/L0/001/IMG_1.PNG", "name": "IMG_1.PNG", "bytes": 1234, "modifiedUnixMs": 1_700_000_000_000u64,
              "width": 4000, "height": 3000, "capturedAt": "2024-05-01T10:00:00.250+08:00", "latitude": 1.3, "longitude": 103.8, "favorite": favorite },
            { "relativePath": "BBBB/L0/001/clip.MOV", "name": "clip.MOV", "bytes": 99, "modifiedUnixMs": 1u64, "duration": 12.5 },
            { "relativePath": "AAAA/L0/001/IMG_1.PNG", "name": "IMG_1.PNG", "bytes": 1234, "modifiedUnixMs": 1u64 },
            { "relativePath": "../escape/x.jpg", "name": "x.jpg", "bytes": 1, "modifiedUnixMs": 1u64 },
            { "relativePath": "CCCC/L0/001/notes.txt", "name": "notes.txt", "bytes": 1, "modifiedUnixMs": 1u64 },
        ]});
        let scan = run(&session, "scan_listed", listing(true)).unwrap();
        let photos = scan["photos"].as_array().unwrap();
        assert_eq!(photos.len(), 2, "duplicates, escapes, and other files are left out");
        let expected = assets.canonicalize().unwrap().join("AAAA").join("L0").join("001").join("IMG_1.PNG");
        let path = photos[0]["path"].as_str().unwrap().to_string();
        assert_eq!(path, expected.to_string_lossy());
        assert_eq!(photos[0]["relativePath"], "IMG_1.PNG");
        assert_eq!((photos[0]["width"].as_u64(), photos[0]["height"].as_u64()), (Some(4000), Some(3000)));
        assert_eq!(photos[0]["capturedAt"], "2024-05-01T10:00:00.250+08:00");
        assert_eq!(photos[0]["latitude"], 1.3);
        assert_eq!(photos[0]["mark"], "keep", "the library's favorite is the Favorite mark");
        assert_eq!(photos[1]["media"], "video");
        assert_eq!(photos[1]["duration"], 12.5);
        assert!(photos[0].get("duration").is_none());

        // The album is the folder for its bird region, though every album shares the originals' root.
        let list = run(&session, "bird_species_list", Value::Null).unwrap();
        assert_eq!(list["folder"], json!(album.canonicalize().unwrap()));
        run(&session, "set_bird_region", json!({ "folder": album, "region": "singapore" })).unwrap();
        assert!(run(&session, "set_bird_region", json!({ "folder": assets, "region": "singapore" })).is_err());

        // Reviews and a species choice are saved while the original is still in the library.
        assert!(!expected.exists());
        run(&session, "save_review", json!({ "path": path, "rating": 4, "mark": "trash" })).unwrap();
        let code = list["species"][0]["code"].as_str().unwrap();
        let chosen = run(&session, "select_bird_species", json!({ "path": path, "code": code })).unwrap();
        assert_eq!(chosen["manual"], true);
        let again = run(&session, "scan_listed", listing(true)).unwrap();
        assert_eq!(again["photos"][0]["rating"], 4);
        assert_eq!(again["photos"][0]["mark"], "trash", "a Trash mark is kept here, whatever the library's favorite says");
        assert_eq!(again["birds"][0]["speciesCode"], chosen["speciesCode"]);

        // The library's originals are not this app's to move or delete.
        let file = json!({ "path": path, "bytes": 1234, "modifiedUnixMs": 1_700_000_000_000u64 });
        assert!(run(&session, "plan_trash", json!({ "files": [file.clone()] })).unwrap_err().contains("library"));
        assert!(run(&session, "commit_trash", json!({ "files": [file] })).unwrap_err().contains("library"));
        let organize = json!({ "files": [{ "path": path, "bytes": 1234, "modifiedUnixMs": 1_700_000_000_000u64, "day": "2024-05-01" }] });
        assert!(run(&session, "organize_by_date", organize).unwrap_err().contains("library"));

        // After the library deletes the photo, its Trash mark goes and its rating stays.
        run(&session, "clear_removed_marks", json!({ "paths": [path] })).unwrap();
        let saved = run(&session, "mobile_reviews", json!({})).unwrap();
        let review = saved.as_array().unwrap().iter().find(|review| review["path"] == json!(path)).unwrap();
        assert_eq!((review["mark"].as_str(), review["rating"].as_u64()), (Some("none"), Some(4)));
        run(&session, "save_review", json!({ "path": path, "rating": 4, "mark": "keep" })).unwrap();
        let unfavorited = run(&session, "scan_listed", listing(false)).unwrap();
        assert_eq!(unfavorited["photos"][0]["mark"], "none", "unfavorited in the library since it was saved here");

        // Once an original is fetched, the engine reads it like any file, whatever size the library reported.
        assert!(run(&session, "photo_thumbnail", json!({ "path": path })).is_err());
        std::fs::create_dir_all(expected.parent().unwrap()).unwrap();
        std::fs::write(&expected, tiny_png()).unwrap();
        let thumb = run(&session, "photo_thumbnail", json!({ "path": path })).unwrap();
        assert!(thumb["width"].as_u64().unwrap() > 0);
        assert_eq!(run(&session, "photo_details", json!({ "path": path })).unwrap()["width"], 24);
        assert!(run(&session, "measure_photo", json!({ "path": path })).unwrap()["score"].is_number());
        let outside = root.join("elsewhere.png");
        std::fs::write(&outside, tiny_png()).unwrap();
        assert!(run(&session, "photo_thumbnail", json!({ "path": outside })).is_err());

        // Listed libraries cannot overwrite their cached original, while exporting a copy to disk works.
        assert!(run(&session, "export_edit", json!({
            "path": path, "edit": {}, "format": "png", "destination": path, "overwrite": true,
        })).unwrap_err().contains("library"));
        let disk_copy = root.join("exported.jpg");
        assert!(run(&session, "export_edit", json!({
            "path": path, "edit": {}, "format": "jpeg", "destination": disk_copy,
        })).is_ok());

        // A folder on disk opened afterwards is checked against the disk again.
        let folder = root.join("photos");
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join("heron.png"), tiny_png()).unwrap();
        let disk = run(&session, "scan_folder", json!({ "path": folder })).unwrap();
        let heron = disk["photos"][0].clone();
        let file = json!({ "path": heron["path"], "bytes": heron["bytes"], "modifiedUnixMs": heron["modifiedUnixMs"] });
        run(&session, "save_review", json!({ "path": heron["path"], "rating": 0, "mark": "trash" })).unwrap();
        assert!(run(&session, "plan_trash", json!({ "files": [file] })).is_ok());
        assert!(run(&session, "save_review", json!({ "path": path, "rating": 1, "mark": "none" })).is_ok(), "scanned earlier in this session");
    }

    #[test]
    fn a_listed_library_needs_its_folders() {
        let (session, root) = scratch_session("listed-missing");
        let args = json!({ "folder": root.join("album"), "root": root.join("assets"), "photos": [] });
        assert!(run(&session, "scan_listed", args).is_err());
    }

    /// A small green PNG.
    pub(super) fn tiny_png() -> Vec<u8> {
        let image = image::RgbImage::from_pixel(24, 16, image::Rgb([60, 120, 80]));
        let mut bytes = std::io::Cursor::new(Vec::new());
        image.write_to(&mut bytes, image::ImageFormat::Png).unwrap();
        bytes.into_inner()
    }
}
