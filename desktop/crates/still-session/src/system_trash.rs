//! System Trash on macOS and the Recycle Bin on Windows.
//!
//! Local drives go through the platform Trash so the file can be restored.
//! Network paths have no Trash; the caller asks before deleting those.

use std::fs;
use std::path::{Path, PathBuf};

pub fn trash_label() -> &'static str {
    if cfg!(windows) {
        "Recycle Bin"
    } else {
        "Trash"
    }
}

pub fn delete_permanently(path: &Path) -> Result<(), String> {
    let metadata = fs::symlink_metadata(path).map_err(|error| error.to_string())?;
    if !metadata.file_type().is_file() {
        return Err("The file changed since scanning. Scan the folder again before removing it.".into());
    }
    fs::remove_file(path).map_err(|error| error.to_string())
}

pub fn restore_from_trash(from: &Path, to: &Path) -> Result<(), String> {
    relocate(from, to)?;
    #[cfg(windows)]
    if let Some(info) = crate::recycle_info::info_path_for_data(from) {
        let _ = fs::remove_file(info);
    }
    Ok(())
}

fn relocate(from: &Path, to: &Path) -> Result<(), String> {
    if let Some(parent) = to.parent() {
        if !parent.as_os_str().is_empty() && fs::symlink_metadata(parent).is_err() {
            return Err("The original folder is no longer available.".into());
        }
    }
    match fs::rename(from, to) {
        Ok(()) => Ok(()),
        Err(error) if crosses_devices(&error) => {
            fs::copy(from, to).map_err(|error| error.to_string())?;
            fs::remove_file(from).map_err(|error| error.to_string())?;
            Ok(())
        }
        Err(error) => Err(error.to_string()),
    }
}

fn crosses_devices(error: &std::io::Error) -> bool {
    error.kind() == std::io::ErrorKind::CrossesDevices || error.raw_os_error() == Some(18)
}

const UNKNOWN_DRIVE: &str = "Could not determine whether this drive has Trash. Reconnect the drive and try again.";

#[cfg(target_os = "macos")]
pub fn requires_permanent_deletion(path: &Path) -> Result<bool, String> {
    let probe = if fs::symlink_metadata(path).is_ok() {
        path.to_path_buf()
    } else {
        path.parent()
            .filter(|parent| !parent.as_os_str().is_empty())
            .map(Path::to_path_buf)
            .unwrap_or_else(|| path.to_path_buf())
    };
    if fs::symlink_metadata(&probe).is_err() {
        return Err(UNKNOWN_DRIVE.into());
    }
    volume_is_remote(&probe)
}

#[cfg(target_os = "macos")]
fn volume_is_remote(path: &Path) -> Result<bool, String> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;

    let c_path = CString::new(path.as_os_str().as_bytes()).map_err(|_| UNKNOWN_DRIVE.to_string())?;
    let mut info = std::mem::MaybeUninit::<libc::statfs>::zeroed();
    let rc = unsafe { libc::statfs(c_path.as_ptr(), info.as_mut_ptr()) };
    if rc != 0 {
        return Err(UNKNOWN_DRIVE.into());
    }
    let info = unsafe { info.assume_init() };
    Ok(info.f_flags & (libc::MNT_LOCAL as u32) == 0)
}

#[cfg(target_os = "macos")]
pub fn move_to_system_trash(path: &Path) -> Result<Option<PathBuf>, String> {
    use objc2_foundation::{NSCocoaErrorDomain, NSFileManager, NSFileWriteNoPermissionError, NSURL};
    use std::os::unix::fs::MetadataExt;

    let original = fs::symlink_metadata(path).map_err(|error| error.to_string())?;
    objc2::rc::autoreleasepool(|_| {
        let url = NSURL::from_file_path(path).ok_or("This file path cannot be moved to Trash.")?;
        let manager = NSFileManager::defaultManager();
        let mut destination = None;
        let error = match manager.trashItemAtURL_resultingItemURL_error(&url, Some(&mut destination)) {
            Ok(()) => return Ok(destination.and_then(|url| url.to_file_path())),
            Err(error) => error,
        };
        // A Finder-launched app can modify an iCloud photo but be denied
        // access to the provider's Trash. Ask macOS to use the volume Trash.
        if error.code() != NSFileWriteNoPermissionError
            || *error.domain() != *unsafe { NSCocoaErrorDomain }
            || !manager.isUbiquitousItemAtURL(&url)
        {
            return Err(error.localizedDescription().to_string());
        }
        let current = fs::symlink_metadata(path).map_err(|error| error.to_string())?;
        let stamp = |m: &fs::Metadata| (m.dev(), m.ino(), m.len(), m.mtime(), m.mtime_nsec());
        if !current.is_file() || stamp(&current) != stamp(&original) {
            return Err("The file changed since scanning. Scan the folder again before removing it.".into());
        }
        move_to_volume_trash(path).map_err(|_| error.localizedDescription().to_string())
    })
}

#[cfg(target_os = "macos")]
fn move_to_volume_trash(path: &Path) -> Result<Option<PathBuf>, ()> {
    use std::ffi::{CStr, CString, OsStr};
    use std::os::unix::ffi::OsStrExt;

    // CoreServices' legacy volume operation returns the actual destination for
    // Undo and fails on a volume without Trash.
    #[link(name = "CoreServices", kind = "framework")]
    extern "C" {
        fn FSPathMoveObjectToTrashSync(
            source: *const libc::c_char,
            destination: *mut *mut libc::c_char,
            options: u32,
        ) -> i32;
    }
    let source = CString::new(path.as_os_str().as_bytes()).map_err(|_| ())?;
    let mut destination = std::ptr::null_mut();
    let status = unsafe { FSPathMoveObjectToTrashSync(source.as_ptr(), &mut destination, 0) };
    if status != 0 {
        return Err(());
    }
    if destination.is_null() {
        return Ok(None);
    }
    // On success CoreServices transfers a malloc-allocated, NUL-terminated path.
    let bytes = unsafe { CStr::from_ptr(destination) }.to_bytes();
    let trashed = PathBuf::from(OsStr::from_bytes(bytes));
    unsafe { libc::free(destination.cast()) };
    Ok(Some(trashed))
}

pub fn is_network_folder(path: &Path) -> bool {
    #[cfg(target_os = "macos")]
    return volume_is_remote(path).unwrap_or(false);
    #[cfg(windows)]
    return drive_type(path) == Some(windows::Win32::System::WindowsProgramming::DRIVE_REMOTE);
    #[cfg(not(any(target_os = "macos", windows)))]
    { let _ = path; false }
}

#[cfg(windows)]
fn drive_type(path: &Path) -> Option<u32> {
    use std::path::{Component, Prefix};
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::GetDriveTypeW;
    use windows::Win32::System::WindowsProgramming::DRIVE_REMOTE;

    let Some(Component::Prefix(prefix)) = path.components().next() else { return None };
    if matches!(prefix.kind(), Prefix::UNC(..) | Prefix::VerbatimUNC(..)) {
        return Some(DRIVE_REMOTE);
    }
    let root = drive_root(&path.to_string_lossy())?;
    let wide: Vec<u16> = std::ffi::OsStr::new(&root).encode_wide().chain(Some(0)).collect();
    Some(unsafe { GetDriveTypeW(PCWSTR(wide.as_ptr())) })
}

#[cfg(windows)]
pub fn requires_permanent_deletion(path: &Path) -> Result<bool, String> {
    use windows::Win32::System::WindowsProgramming::{
        DRIVE_CDROM, DRIVE_FIXED, DRIVE_NO_ROOT_DIR, DRIVE_RAMDISK, DRIVE_REMOTE, DRIVE_REMOVABLE, DRIVE_UNKNOWN,
    };
    let kind = drive_type(path).ok_or_else(|| UNKNOWN_DRIVE.to_string())?;
    match kind {
        DRIVE_FIXED | DRIVE_REMOVABLE => Ok(false),
        DRIVE_REMOTE | DRIVE_CDROM | DRIVE_RAMDISK => Ok(true),
        DRIVE_UNKNOWN | DRIVE_NO_ROOT_DIR => Err(UNKNOWN_DRIVE.into()),
        _ => Err(UNKNOWN_DRIVE.into()),
    }
}

#[cfg(windows)]
fn drive_root(path: &str) -> Option<String> {
    let root = crate::recycle_info::windows_recycle_root(path)?;
    Some(root.strip_suffix("$Recycle.Bin").unwrap_or(&root).to_string())
}

#[cfg(windows)]
pub fn move_to_system_trash(path: &Path) -> Result<Option<PathBuf>, String> {
    use std::time::SystemTime;

    let started = SystemTime::now();
    recycle_with_shell(path)?;
    if fs::symlink_metadata(path).is_ok() {
        return Err("Windows could not move this file to the Recycle Bin.".into());
    }
    let Some(root) = crate::recycle_info::windows_recycle_root(&path.to_string_lossy()) else {
        return Ok(None);
    };
    Ok(crate::recycle_info::find_recycled_item(Path::new(&root), path, started).map(|item| item.data))
}

#[cfg(windows)]
fn recycle_with_shell(path: &Path) -> Result<(), String> {
    use std::ffi::OsString;
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    use std::path::{Component, Prefix};
    use windows::core::PCWSTR;
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED,
    };
    use windows::Win32::UI::Shell::{
        FileOperation, IFileOperation, IShellItem, SHCreateItemFromParsingName, FOFX_RECYCLEONDELETE,
        FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT, FOF_WANTNUKEWARNING,
    };

    struct ComGuard;
    impl Drop for ComGuard {
        fn drop(&mut self) {
            unsafe { CoUninitialize() };
        }
    }

    let mut wide: Vec<u16> = path.as_os_str().encode_wide().collect();
    if wide.is_empty() || wide.contains(&0) {
        return Err("This file path cannot be moved to the Recycle Bin.".into());
    }
    // The Shell parser needs a DOS drive path. Only unwrap a verbatim drive
    // path when the DOS spelling still resolves to the original file.
    if matches!(path.components().next(), Some(Component::Prefix(prefix))
        if matches!(prefix.kind(), Prefix::VerbatimDisk(_)))
    {
        let dos_path = OsString::from_wide(&wide[4..]);
        let has_dos_alias = path.components().any(|component| {
            matches!(component, Component::Normal(name)
                if matches!(name.encode_wide().last(), Some(0x20 | 0x2e)))
        });
        if has_dos_alias || fs::canonicalize(Path::new(&dos_path)).ok().as_deref() != Some(path) {
            return Err("Windows cannot safely send this file path to the Recycle Bin.".into());
        }
        wide.drain(..4);
    }
    wide.push(0);
    let recycle = || -> windows::core::Result<bool> {
        unsafe {
            CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?;
            let _com = ComGuard;
            let item: IShellItem = SHCreateItemFromParsingName(PCWSTR(wide.as_ptr()), None)?;
            let operation: IFileOperation = CoCreateInstance(&FileOperation, None, CLSCTX_INPROC_SERVER)?;
            operation.SetOperationFlags(
                FOFX_RECYCLEONDELETE | FOF_NOCONFIRMATION | FOF_NOERRORUI | FOF_SILENT | FOF_WANTNUKEWARNING,
            )?;
            operation.DeleteItem(&item, None)?;
            operation.PerformOperations()?;
            Ok(operation.GetAnyOperationsAborted()?.as_bool())
        }
    };
    if recycle().map_err(|error| format!("Windows could not move this file to the Recycle Bin ({error})."))? {
        return Err("The move to the Recycle Bin was cancelled.".into());
    }
    Ok(())
}

#[cfg(not(any(target_os = "macos", windows)))]
pub fn requires_permanent_deletion(path: &Path) -> Result<bool, String> {
    let known = fs::symlink_metadata(path).is_ok()
        || path
            .parent()
            .is_some_and(|parent| !parent.as_os_str().is_empty() && fs::symlink_metadata(parent).is_ok());
    if known {
        Ok(true)
    } else {
        Err(UNKNOWN_DRIVE.into())
    }
}

#[cfg(not(any(target_os = "macos", windows)))]
pub fn move_to_system_trash(_path: &Path) -> Result<Option<PathBuf>, String> {
    Err("This system has no Trash. Choose removal again to confirm permanent deletion; this cannot be undone.".into())
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    #[test]
    fn a_local_temp_file_uses_trash() {
        assert!(!requires_permanent_deletion(&std::env::temp_dir()).unwrap());
    }

    #[test]
    fn mac_trash_round_trip() {
        check_round_trip(|photo| move_to_system_trash(photo).expect("system Trash"));
    }

    #[test]
    fn volume_trash_round_trip() {
        check_round_trip(|photo| move_to_volume_trash(photo).expect("volume Trash"));
    }

    fn check_round_trip(trash: impl FnOnce(&Path) -> Option<PathBuf>) {
        let directory = std::env::temp_dir().join(format!(
            "still-live-trash-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        fs::create_dir_all(&directory).unwrap();
        let photo = directory.join("still-trash-roundtrip.jpg");
        fs::write(&photo, b"kingfisher").unwrap();
        struct Guard {
            trash: Option<PathBuf>,
            original: PathBuf,
            directory: PathBuf,
        }
        impl Drop for Guard {
            fn drop(&mut self) {
                if let Some(trash) = self.trash.take() {
                    let _ = restore_from_trash(&trash, &self.original);
                }
                let _ = fs::remove_file(&self.original);
                let _ = fs::remove_dir_all(&self.directory);
            }
        }
        let mut guard = Guard {
            trash: None,
            original: photo.clone(),
            directory,
        };
        let trashed = trash(&photo).expect("Trash location");
        guard.trash = Some(trashed.clone());
        assert!(!photo.exists());
        assert!(trashed.is_file());
        restore_from_trash(&trashed, &photo).unwrap();
        guard.trash = None;
        assert_eq!(fs::read(&photo).unwrap(), b"kingfisher");
        assert!(!trashed.exists());
    }
}
