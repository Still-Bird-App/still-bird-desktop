//! Confirm and perform Trash moves for photos scanned in this window.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use still_core::{
    apply_removal, classify_removal, restore_removal, scanned_review_path, RemovalRequest, RestoreRequest,
    ReviewMark,
};

use crate::system_trash;
use crate::BrowseSession;

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashFileIn {
    path: String,
    bytes: u64,
    modified_unix_ms: u64,
    #[serde(default)]
    permanent: bool,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct TrashPlanItem {
    path: String,
    bytes: u64,
    modified_unix_ms: u64,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashPlanOut {
    trash_label: String,
    local: Vec<TrashPlanItem>,
    permanent: Vec<TrashPlanItem>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct MovedOut {
    path: String,
    trash_path: Option<String>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashCommitOut {
    moved: Vec<MovedOut>,
    deleted: Vec<String>,
    missing: Vec<String>,
    failures: Vec<String>,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreIn {
    path: String,
    trash_path: String,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreOut {
    restored: Vec<String>,
    failures: Vec<String>,
}

struct Prepared {
    requested: String,
    review_key: String,
    rating: u8,
    request: RemovalRequest,
}

/// Classify trash-marked photos before the confirmation dialog.
pub fn plan_trash(session: &BrowseSession, files: Vec<TrashFileIn>) -> Result<TrashPlanOut, String> {
    crate::require_disk_folder(session)?;
    let prepared = prepare(&session, &files, true)?;
    if prepared.is_empty() {
        return Err("Mark a photo for Trash before moving it.".into());
    }
    let paths: Vec<PathBuf> = prepared.iter().map(|file| file.request.path.clone()).collect();
    let classified = classify_removal(&paths, system_trash::requires_permanent_deletion)?;
    let mut local = Vec::new();
    let mut permanent = Vec::new();
    for item in classified {
        let Some(file) = prepared.iter().find(|file| file.request.path == item.path) else {
            continue;
        };
        let planned = TrashPlanItem {
            path: file.requested.clone(),
            bytes: file.request.bytes,
            modified_unix_ms: file.request.modified_unix_ms,
        };
        if item.permanent {
            permanent.push(planned);
        } else {
            local.push(planned);
        }
    }
    if local.is_empty() && permanent.is_empty() {
        return Err("Mark a photo for Trash before moving it.".into());
    }
    Ok(TrashPlanOut {
        trash_label: system_trash::trash_label().to_string(),
        local,
        permanent,
    })
}

/// Move confirmed photos into the system Trash, or delete them when that was confirmed.
pub fn commit_trash(session: &BrowseSession, files: Vec<TrashFileIn>) -> Result<TrashCommitOut, String> {
    crate::require_disk_folder(session)?;
    let prepared = prepare(&session, &files, false)?;
    let mut failures = Vec::new();
    let actionable: Vec<Prepared> = prepared
        .into_iter()
        .filter_map(|file| {
            if file.review_key.is_empty() {
                failures.push(format!("{}: This photo is not marked for Trash.", file_name(&file.requested)));
                None
            } else {
                Some(file)
            }
        })
        .collect();
    if actionable.is_empty() && failures.is_empty() {
        return Err("Mark a photo for Trash before moving it.".into());
    }
    let requests: Vec<RemovalRequest> = actionable.iter().map(|file| file.request.clone()).collect();
    let report = apply_removal(
        &requests,
        system_trash::requires_permanent_deletion,
        system_trash::move_to_system_trash,
        system_trash::delete_permanently,
    );
    failures.extend(report.failures);
    let mut moved = Vec::new();
    for item in report.moved {
        if let Some(file) = find_prepared(&actionable, &item.path) {
            if let Err(error) = clear_mark(&session, &file.review_key, file.rating) {
                failures.push(format!("{}: {error}", file_name(&file.requested)));
            }
            if let Some(trash_path) = &item.trash_path {
                session
                    .trashed
                    .lock()
                    .expect("browse session")
                    .insert(file.requested.clone(), trash_path.clone());
            }
        }
        moved.push(MovedOut {
            path: find_prepared(&actionable, &item.path)
                .map(|file| file.requested.clone())
                .unwrap_or_else(|| path_text(&item.path)),
            trash_path: item.trash_path.as_ref().map(|path| path_text(path)),
        });
    }
    let deleted = report
        .deleted
        .iter()
        .map(|path| requested_path(&actionable, path))
        .collect::<Vec<_>>();
    let missing = report
        .missing
        .iter()
        .map(|path| requested_path(&actionable, path))
        .collect::<Vec<_>>();
    for path in report.deleted.iter().chain(report.missing.iter()) {
        if let Some(file) = find_prepared(&actionable, path) {
            if let Err(error) = clear_mark(&session, &file.review_key, file.rating) {
                failures.push(format!("{}: {error}", file_name(&file.requested)));
            }
        }
    }
    Ok(TrashCommitOut {
        moved,
        deleted,
        missing,
        failures,
    })
}

/// Move files back from the system Trash for the current session.
pub fn restore_trash(session: &BrowseSession, entries: Vec<RestoreIn>) -> Result<RestoreOut, String> {
    crate::require_disk_folder(session)?;
    let folder = crate::opened_folder(session)?;
    let mut restored = Vec::new();
    let mut failures = Vec::new();
    for entry in entries {
        let to = PathBuf::from(&entry.path);
        if !to.starts_with(folder.root()) || to == folder.root() {
            failures.push(format!(
                "{}: Open the photo's folder before restoring it.",
                file_name(&entry.path)
            ));
            continue;
        }
        let expected = session.trashed.lock().expect("browse session").get(&entry.path).cloned();
        let Some(expected) = expected else {
            failures.push(format!(
                "{}: This file was not moved to Trash in this session.",
                file_name(&entry.path)
            ));
            continue;
        };
        if path_text(&expected) != entry.trash_path {
            failures.push(format!(
                "{}: This file was not moved to Trash in this session.",
                file_name(&entry.path)
            ));
            continue;
        }
        let report = restore_removal(
            &[RestoreRequest {
                from: expected,
                to: to.clone(),
            }],
            system_trash::restore_from_trash,
        );
        if report.restored.is_empty() {
            failures.extend(report.failures);
            continue;
        }
        session.trashed.lock().expect("browse session").remove(&entry.path);
        restored.push(entry.path);
    }
    Ok(RestoreOut { restored, failures })
}

/// `require_mark` drops files that are not marked Trash. Commit keeps them as failures.
fn prepare(session: &BrowseSession, files: &[TrashFileIn], require_mark: bool) -> Result<Vec<Prepared>, String> {
    if files.is_empty() {
        return Err("Mark a photo for Trash before moving it.".into());
    }
    let reviews = load_reviews(session)?;
    let mut prepared = Vec::new();
    for file in files {
        let resolved = resolve(session, &file.path)?;
        let marked = marked_trash(&reviews, &resolved.keys);
        if marked.is_none() && require_mark {
            continue;
        }
        let (review_key, rating) = marked.unwrap_or_default();
        prepared.push(Prepared {
            requested: file.path.clone(),
            review_key,
            rating,
            request: RemovalRequest {
                path: PathBuf::from(&file.path),
                bytes: file.bytes,
                modified_unix_ms: file.modified_unix_ms,
                permanent: file.permanent,
            },
        });
    }
    Ok(prepared)
}

struct Resolved {
    keys: Vec<String>,
}

fn resolve(session: &BrowseSession, requested: &str) -> Result<Resolved, String> {
    if requested.is_empty() || requested.contains('\0') {
        return Err("Open the photo's folder before moving it to Trash.".into());
    }
    let folder = crate::opened_folder(session)?;
    let path = PathBuf::from(requested);
    let metadata = match fs::symlink_metadata(&path) {
        Ok(metadata) => Some(metadata),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
        Err(error) => return Err(format!("{}: {error}", file_name(requested))),
    };
    let canonical = if let Some(metadata) = metadata {
        if !metadata.file_type().is_file() {
            return Err(format!(
                "{}: The file changed since scanning. Scan the folder again before removing it.",
                file_name(requested)
            ));
        }
        let canonical = fs::canonicalize(&path).map_err(|error| format!("{}: {error}", file_name(requested)))?;
        if !inside(folder.root(), &canonical) {
            return Err("Open the photo's folder before moving it to Trash.".into());
        }
        Some(canonical)
    } else {
        if !inside(folder.root(), &path) {
            return Err("Open the photo's folder before moving it to Trash.".into());
        }
        None
    };
    let keys = review_keys(requested, canonical.as_deref());
    let allowed = session.allowed.lock().expect("browse session");
    if !keys.iter().any(|key| allowed.contains_key(key)) {
        return Err("Open the photo's folder before moving it to Trash.".into());
    }
    Ok(Resolved { keys })
}

fn review_keys(requested: &str, canonical: Option<&Path>) -> Vec<String> {
    let mut keys = Vec::new();
    if let Some(key) = scanned_review_path(requested) {
        keys.push(key);
    }
    if let Some(path) = canonical {
        if let Some(key) = scanned_review_path(&path.to_string_lossy()) {
            if !keys.iter().any(|existing| existing == &key) {
                keys.push(key);
            }
        }
    }
    keys
}

fn marked_trash(reviews: &HashMap<String, (u8, ReviewMark)>, keys: &[String]) -> Option<(String, u8)> {
    if keys
        .iter()
        .any(|key| reviews.get(key).is_some_and(|(_, mark)| *mark == ReviewMark::Keep))
    {
        return None;
    }
    keys.iter().find_map(|key| {
        reviews.get(key).and_then(|(rating, mark)| {
            (*mark == ReviewMark::Trash).then_some((key.clone(), *rating))
        })
    })
}

fn load_reviews(session: &BrowseSession) -> Result<HashMap<String, (u8, ReviewMark)>, String> {
    let reviews = session.reviews.lock().expect("browse session");
    let library = reviews.library.as_ref().ok_or_else(|| {
        reviews
            .open_error
            .clone()
            .unwrap_or_else(|| "The review database is unavailable.".to_string())
    })?;
    let rows = library.load_reviews().map_err(|error| error.to_string())?;
    Ok(rows
        .into_iter()
        .map(|review| (review.path, (review.rating, review.mark)))
        .collect())
}

fn clear_mark(session: &BrowseSession, key: &str, rating: u8) -> Result<(), String> {
    let reviews = session.reviews.lock().expect("browse session");
    let library = reviews.library.as_ref().ok_or_else(|| {
        reviews
            .open_error
            .clone()
            .unwrap_or_else(|| "The review database is unavailable.".to_string())
    })?;
    library
        .save_review(key, rating, ReviewMark::None)
        .map_err(|error| error.to_string())
}

fn find_prepared<'a>(files: &'a [Prepared], path: &Path) -> Option<&'a Prepared> {
    files.iter().find(|file| file.request.path == path)
}

fn requested_path(files: &[Prepared], path: &Path) -> String {
    find_prepared(files, path)
        .map(|file| file.requested.clone())
        .unwrap_or_else(|| path_text(path))
}

fn inside(root: &Path, path: &Path) -> bool {
    path.starts_with(root) && path != root
}

fn file_name(path: &str) -> String {
    Path::new(path)
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.to_string())
}

fn path_text(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}
