use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};

use still_core::{apply_removal, classify_removal, file_stamp, restore_removal, RemovalRequest, RestoreRequest};

struct TempTree {
    path: PathBuf,
}

impl TempTree {
    fn new(label: &str) -> Self {
        let path = std::env::temp_dir().join(format!(
            "still-trash-{label}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        fs::create_dir_all(&path).unwrap();
        Self { path }
    }

    fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for TempTree {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

fn write_photo(path: &Path, bytes: &[u8]) {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    fs::write(path, bytes).unwrap();
}

fn request(path: &Path, permanent: bool) -> RemovalRequest {
    let (bytes, modified_unix_ms) = file_stamp(path).unwrap();
    RemovalRequest {
        path: path.to_path_buf(),
        bytes,
        modified_unix_ms,
        permanent,
    }
}

#[test]
fn local_file_moves_once_and_can_be_restored() {
    let tree = TempTree::new("local");
    let photo = tree.path().join("yard.jpg");
    write_photo(&photo, b"bird");
    let trash_dir = tree.path().join("trash");
    fs::create_dir_all(&trash_dir).unwrap();
    let calls = AtomicUsize::new(0);
    let result = apply_removal(
        &[request(&photo, false), request(&photo, false)],
        |_| Ok(false),
        |path| {
            calls.fetch_add(1, Ordering::SeqCst);
            let destination = trash_dir.join(path.file_name().unwrap());
            fs::rename(path, &destination).map_err(|error| error.to_string())?;
            Ok(Some(destination))
        },
        |_| panic!("a local file must not be deleted"),
    );
    assert!(result.failures.is_empty(), "{:?}", result.failures);
    assert_eq!(result.moved.len(), 1);
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert!(!photo.exists());
    let trash_path = result.moved[0].trash_path.clone().unwrap();
    assert_eq!(fs::read(&trash_path).unwrap(), b"bird");

    let restored = restore_removal(
        &[RestoreRequest {
            from: trash_path.clone(),
            to: photo.clone(),
        }],
        |from, to| fs::rename(from, to).map_err(|error| error.to_string()),
    );
    assert!(restored.failures.is_empty(), "{:?}", restored.failures);
    assert_eq!(fs::read(&photo).unwrap(), b"bird");
    assert!(!trash_path.exists());
}

#[test]
fn changed_missing_and_linked_files_stay_put() {
    let tree = TempTree::new("guard");
    let changed = tree.path().join("changed.jpg");
    let missing = tree.path().join("missing.jpg");
    write_photo(&changed, b"original");
    write_photo(&missing, b"gone");
    let changed_request = request(&changed, true);
    write_photo(&changed, b"replaced contents");
    fs::remove_file(&missing).unwrap();
    let missing_request = RemovalRequest {
        path: missing.clone(),
        bytes: 4,
        modified_unix_ms: 1,
        permanent: true,
    };

    let result = apply_removal(
        &[changed_request.clone(), missing_request],
        |_| panic!("a changed file is not classified"),
        |_| panic!("a changed file is not trashed"),
        |_| panic!("a changed file is not deleted"),
    );
    assert_eq!(result.missing, vec![missing]);
    assert_eq!(result.failures.len(), 1);
    assert!(result.failures[0].contains("changed.jpg"));
    assert!(result.failures[0].contains("changed since scanning"));
    assert_eq!(fs::read(&changed).unwrap(), b"replaced contents");

    #[cfg(unix)]
    {
        let target = tree.path().join("target.jpg");
        let link = tree.path().join("link.jpg");
        write_photo(&target, b"keep");
        std::os::unix::fs::symlink(&target, &link).unwrap();
        let linked = RemovalRequest {
            path: link.clone(),
            bytes: 4,
            modified_unix_ms: 0,
            permanent: true,
        };
        let result = apply_removal(
            &[linked],
            |_| panic!("a symlink is not classified"),
            |_| panic!("a symlink is not trashed"),
            |_| panic!("a symlink is not deleted"),
        );
        assert!(result.moved.is_empty());
        assert!(result.deleted.is_empty());
        assert_eq!(fs::read(&target).unwrap(), b"keep");
        assert!(fs::symlink_metadata(&link).unwrap().file_type().is_symlink());
    }
}

#[test]
fn remote_files_require_permanent_confirmation() {
    let tree = TempTree::new("remote");
    let remote = tree.path().join("remote.jpg");
    let local = tree.path().join("local.jpg");
    write_photo(&remote, b"remote");
    write_photo(&local, b"local");
    let unconfirmed = apply_removal(
        &[request(&remote, false)],
        |_| Ok(true),
        |_| panic!("remote files are not sent to Trash"),
        |_| panic!("remote files are not deleted without confirmation"),
    );
    assert!(unconfirmed.deleted.is_empty());
    assert!(unconfirmed.moved.is_empty());
    assert!(unconfirmed.failures[0].contains("permanent deletion"));
    assert_eq!(fs::read(&remote).unwrap(), b"remote");

    let confirmed = apply_removal(
        &[request(&remote, true), request(&local, false)],
        |path| Ok(path.file_name().unwrap() == "remote.jpg"),
        |path| {
            let destination = tree.path().join("trashed-local.jpg");
            fs::rename(path, &destination).map_err(|error| error.to_string())?;
            Ok(Some(destination))
        },
        |path| fs::remove_file(path).map_err(|error| error.to_string()),
    );
    assert!(confirmed.failures.is_empty(), "{:?}", confirmed.failures);
    assert_eq!(confirmed.deleted, vec![remote.clone()]);
    assert_eq!(confirmed.moved.len(), 1);
    assert!(!remote.exists());
    assert!(!local.exists());
}

#[test]
fn a_file_that_changes_during_classification_is_left_alone() {
    let tree = TempTree::new("race");
    let photo = tree.path().join("race.jpg");
    write_photo(&photo, b"stable");
    let stamped = request(&photo, true);
    let result = apply_removal(
        &[stamped],
        |_| {
            write_photo(&photo, b"edited while confirming");
            Ok(true)
        },
        |_| panic!("a changed file is not trashed"),
        |_| panic!("a changed file is not deleted"),
    );
    assert!(result.deleted.is_empty());
    assert!(result.failures[0].contains("changed since scanning"));
    assert_eq!(fs::read(&photo).unwrap(), b"edited while confirming");
}

#[test]
fn restore_refuses_to_replace_a_new_file() {
    let tree = TempTree::new("restore");
    let original = tree.path().join("bird.jpg");
    let trashed = tree.path().join("in-trash.jpg");
    write_photo(&original, b"new arrival");
    write_photo(&trashed, b"original");
    let result = restore_removal(
        &[RestoreRequest {
            from: trashed.clone(),
            to: original.clone(),
        }],
        |_, _| panic!("an occupied name is not restored"),
    );
    assert_eq!(result.restored.len(), 0);
    assert!(result.failures[0].contains("already exists"));
    assert_eq!(fs::read(&original).unwrap(), b"new arrival");
    assert_eq!(fs::read(&trashed).unwrap(), b"original");
}

#[test]
fn classification_stops_when_a_drive_cannot_be_identified() {
    let local = PathBuf::from("/photos/local.jpg");
    let remote = PathBuf::from("/photos/remote.jpg");
    let error = classify_removal(&[local, remote], |path| {
        if path.ends_with("remote.jpg") {
            Err("Could not determine whether this drive has Trash. Reconnect the drive and try again.".into())
        } else {
            Ok(false)
        }
    });
    assert!(error.unwrap_err().contains("Could not determine"));
}

#[test]
fn an_unknown_trash_location_is_still_a_move() {
    let tree = TempTree::new("unlisted");
    let photo = tree.path().join("quiet.jpg");
    write_photo(&photo, b"x");
    let result = apply_removal(
        &[request(&photo, false)],
        |_| Ok(false),
        |path| {
            fs::remove_file(path).map_err(|error| error.to_string())?;
            Ok(None)
        },
        |_| panic!("not a permanent delete"),
    );
    assert!(result.failures.is_empty(), "{:?}", result.failures);
    assert_eq!(result.moved.len(), 1);
    assert!(result.moved[0].trash_path.is_none());
    assert!(!photo.exists());
}
