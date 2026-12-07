//! Move photos that are already marked for Trash.
//!
//! Marking a photo does not touch the file. A later confirmation asks the
//! platform layer to put local files in the system Trash, or to permanently
//! delete files on drives that have no Trash. The callbacks here are the only
//! place those system calls happen, so tests can substitute a directory.

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use crate::browse::modified_unix_ms;

const CHANGED: &str = "The file changed since scanning. Scan the folder again before removing it.";
const PERMANENT_REQUIRED: &str = "This drive has no system Trash. Choose removal again to confirm permanent deletion; this cannot be undone.";

/// One scanned file the window is allowed to remove.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemovalRequest {
    pub path: PathBuf,
    pub bytes: u64,
    pub modified_unix_ms: u64,
    /// The user confirmed permanent deletion for this file in the current dialog.
    pub permanent: bool,
}

/// A file the system Trash accepted.
///
/// `trash_path` is absent when the platform removed the file but did not say
/// where it landed. Those files leave the grid and cannot be undone here.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MovedFile {
    pub path: PathBuf,
    pub trash_path: Option<PathBuf>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct RemovalReport {
    pub moved: Vec<MovedFile>,
    pub deleted: Vec<PathBuf>,
    pub missing: Vec<PathBuf>,
    pub failures: Vec<String>,
}

/// Whether a path would be permanently deleted.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClassifiedFile {
    pub path: PathBuf,
    pub permanent: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RestoreRequest {
    pub from: PathBuf,
    pub to: PathBuf,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct RestoreReport {
    pub restored: Vec<PathBuf>,
    pub failures: Vec<String>,
}

#[derive(Debug)]
enum Fault {
    Missing,
    Changed,
    Failed(String),
}

impl Fault {
    fn message(self, name: &str) -> String {
        match self {
            Self::Missing => format!("{name}: The file is no longer in the folder."),
            Self::Changed => format!("{name}: {CHANGED}"),
            Self::Failed(reason) => format!("{name}: {reason}"),
        }
    }
}

/// Byte size and modification time, using the same clock rounding as a folder scan.
pub fn file_stamp(path: &Path) -> Result<(u64, u64), String> {
    let metadata = fs::symlink_metadata(path).map_err(|error| error.to_string())?;
    if !metadata.file_type().is_file() {
        return Err(CHANGED.to_string());
    }
    Ok((metadata.len(), modified_unix_ms(&metadata)))
}

/// Split files by whether their drive has a system Trash.
///
/// A classifier error stops the whole request, so the dialog is not shown
/// until every drive can be identified.
pub fn classify_removal<C>(paths: &[PathBuf], mut classify: C) -> Result<Vec<ClassifiedFile>, String>
where
    C: FnMut(&Path) -> Result<bool, String>,
{
    let mut classified = Vec::new();
    let mut seen = HashSet::new();
    for path in paths {
        let key = dedupe_key(path);
        if !seen.insert(key) {
            continue;
        }
        let permanent = classify(path)?;
        classified.push(ClassifiedFile {
            path: path.clone(),
            permanent,
        });
    }
    Ok(classified)
}

/// Move or delete each file. `classify` returns true when the drive has no Trash.
///
/// `trash` returns the system Trash path when the platform provides one.
pub fn apply_removal<C, T, D>(files: &[RemovalRequest], mut classify: C, mut trash: T, mut delete: D) -> RemovalReport
where
    C: FnMut(&Path) -> Result<bool, String>,
    T: FnMut(&Path) -> Result<Option<PathBuf>, String>,
    D: FnMut(&Path) -> Result<(), String>,
{
    let mut report = RemovalReport::default();
    let mut seen = HashSet::new();
    for file in files {
        let name = display_name(&file.path);
        let key = match dedupe_for_removal(&file.path) {
            Ok(key) => key,
            Err(Fault::Missing) => {
                if seen.insert(file.path.clone()) {
                    report.missing.push(file.path.clone());
                }
                continue;
            }
            Err(fault) => {
                report.failures.push(fault.message(&name));
                continue;
            }
        };
        if !seen.insert(key) {
            continue;
        }
        if let Err(fault) = check_stamp(&file.path, file.bytes, file.modified_unix_ms) {
            push_fault(&mut report, &file.path, fault);
            continue;
        }
        let permanent = match classify(&file.path) {
            Ok(permanent) => permanent,
            Err(reason) => {
                report.failures.push(format!("{name}: {reason}"));
                continue;
            }
        };
        if let Err(fault) = check_stamp(&file.path, file.bytes, file.modified_unix_ms) {
            push_fault(&mut report, &file.path, fault);
            continue;
        }
        if permanent && !file.permanent {
            report.failures.push(format!("{name}: {PERMANENT_REQUIRED}"));
            continue;
        }
        if permanent {
            match delete(&file.path) {
                Ok(()) => report.deleted.push(file.path.clone()),
                Err(reason) => report.failures.push(format!("{name}: {reason}")),
            }
        } else {
            match trash(&file.path) {
                Ok(trash_path) => report.moved.push(MovedFile {
                    path: file.path.clone(),
                    trash_path,
                }),
                Err(reason) => report.failures.push(format!("{name}: {reason}")),
            }
        }
    }
    report
}

/// Put files back only when the original name is still free.
pub fn restore_removal<R>(entries: &[RestoreRequest], mut restore: R) -> RestoreReport
where
    R: FnMut(&Path, &Path) -> Result<(), String>,
{
    let mut report = RestoreReport::default();
    for entry in entries {
        let name = display_name(&entry.to);
        if fs::symlink_metadata(&entry.to).is_ok() {
            report.failures.push(format!(
                "{name}: A file already exists at the original location. Restore this photo from the system Trash."
            ));
            continue;
        }
        match restore(&entry.from, &entry.to) {
            Ok(()) => report.restored.push(entry.to.clone()),
            Err(reason) => report.failures.push(format!("{name}: {reason}")),
        }
    }
    report
}

fn push_fault(report: &mut RemovalReport, path: &Path, fault: Fault) {
    match fault {
        Fault::Missing => report.missing.push(path.to_path_buf()),
        other => report.failures.push(other.message(&display_name(path))),
    }
}

fn check_stamp(path: &Path, bytes: u64, modified_unix_ms: u64) -> Result<(), Fault> {
    let metadata = fs::symlink_metadata(path).map_err(fault_from_io)?;
    if !metadata.file_type().is_file() || metadata.len() != bytes || modified_unix_ms != crate::browse::modified_unix_ms(&metadata)
    {
        return Err(Fault::Changed);
    }
    Ok(())
}

fn dedupe_for_removal(path: &Path) -> Result<PathBuf, Fault> {
    let metadata = fs::symlink_metadata(path).map_err(fault_from_io)?;
    if !metadata.file_type().is_file() {
        return Err(Fault::Changed);
    }
    fs::canonicalize(path).map_err(fault_from_io)
}

fn dedupe_key(path: &Path) -> PathBuf {
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.file_type().is_file() => fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf()),
        _ => path.to_path_buf(),
    }
}

fn fault_from_io(error: std::io::Error) -> Fault {
    if error.kind() == std::io::ErrorKind::NotFound {
        Fault::Missing
    } else {
        Fault::Failed(error.to_string())
    }
}

fn display_name(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.display().to_string())
}
