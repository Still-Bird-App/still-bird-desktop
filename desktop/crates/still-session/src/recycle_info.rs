//! Windows Recycle Bin `$I` / `$R` records.
//!
//! The parser and the lookup are plain filesystem code so they can be tested
//! on macOS. Only the shell call that creates these records is Windows-specific.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RecycledItem {
    pub data: PathBuf,
    pub info: PathBuf,
}

/// `$Recycle.Bin` on the drive that contains `path`.
///
/// Network paths have no per-drive Recycle Bin.
pub fn windows_recycle_root(path: &str) -> Option<String> {
    let path = path.trim().strip_prefix(r"\\?\").unwrap_or(path.trim());
    if path.starts_with(r"\\") || path.starts_with("//") {
        return None;
    }
    let bytes = path.as_bytes();
    if bytes.len() < 3 || !bytes[0].is_ascii_alphabetic() || bytes[1] != b':' {
        return None;
    }
    if bytes[2] != b'\\' && bytes[2] != b'/' {
        return None;
    }
    let mut root = String::new();
    root.push(bytes[0].to_ascii_uppercase() as char);
    root.push(':');
    root.push('\\');
    root.push_str("$Recycle.Bin");
    Some(root)
}

/// The `$I` record that sits beside a `$R` file.
pub fn info_path_for_data(data: &Path) -> Option<PathBuf> {
    let name = data.file_name()?.to_str()?;
    let rest = name.strip_prefix("$R")?;
    let mut info = data.to_path_buf();
    info.set_file_name(format!("$I{rest}"));
    Some(info)
}

/// Original path stored in a Vista (`1`) or Windows 10 (`2`) `$I` file.
pub fn original_path_from_info(bytes: &[u8]) -> Option<String> {
    if bytes.len() < 24 {
        return None;
    }
    let version = u64::from_le_bytes(bytes[0..8].try_into().ok()?);
    let encoded = match version {
        1 => {
            let end = bytes.len().min(24 + 520);
            Some(&bytes[24..end])
        }
        2 => version2_path_bytes(bytes),
        _ => None,
    }?;
    decode_utf16_path(encoded)
}

/// Newest Recycle Bin entry for `original` that was written at or after `started`.
pub fn find_recycled_item(recycle_root: &Path, original: &Path, started: SystemTime) -> Option<RecycledItem> {
    let cutoff = started.checked_sub(Duration::from_secs(5)).unwrap_or(UNIX_EPOCH);
    let mut best: Option<(SystemTime, RecycledItem)> = None;
    visit(recycle_root, 0, original, cutoff, &mut best);
    best.map(|(_, item)| item)
}

fn visit(
    directory: &Path,
    depth: u8,
    original: &Path,
    cutoff: SystemTime,
    best: &mut Option<(SystemTime, RecycledItem)>,
) {
    let entries = match fs::read_dir(directory) {
        Ok(entries) => entries,
        Err(_) => return,
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if name.starts_with('.') {
            continue;
        }
        let path = entry.path();
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_dir() {
            if depth == 0 {
                visit(&path, 1, original, cutoff, best);
            }
            continue;
        }
        if file_type.is_symlink() || !name.starts_with("$I") {
            continue;
        }
        let Ok(metadata) = entry.metadata() else {
            continue;
        };
        let Ok(modified) = metadata.modified() else {
            continue;
        };
        if modified < cutoff {
            continue;
        }
        let Ok(bytes) = fs::read(&path) else {
            continue;
        };
        let Some(stored) = original_path_from_info(&bytes) else {
            continue;
        };
        if !windows_paths_equal(&stored, original) {
            continue;
        }
        let Some(data) = data_path_for_info(&path) else {
            continue;
        };
        if !data.is_file() {
            continue;
        }
        let replace = best.as_ref().is_none_or(|(when, _)| modified >= *when);
        if replace {
            *best = Some((
                modified,
                RecycledItem {
                    data,
                    info: path,
                },
            ));
        }
    }
}

fn data_path_for_info(info: &Path) -> Option<PathBuf> {
    let name = info.file_name()?.to_str()?;
    let rest = name.strip_prefix("$I")?;
    let mut data = info.to_path_buf();
    data.set_file_name(format!("$R{rest}"));
    Some(data)
}

fn version2_path_bytes(bytes: &[u8]) -> Option<&[u8]> {
    if bytes.len() < 28 {
        return None;
    }
    let count = u32::from_le_bytes(bytes[24..28].try_into().ok()?) as usize;
    if count == 0 {
        return None;
    }
    let rest = &bytes[28..];
    if count % 2 == 0 && rest.len() == count {
        return Some(rest);
    }
    if rest.len() == count.saturating_mul(2) {
        return Some(rest);
    }
    if count % 2 == 0 && rest.len() > count && rest.len() != count.saturating_mul(2) {
        return Some(&rest[..count]);
    }
    let chars = count.saturating_mul(2);
    if chars > 0 && rest.len() > chars {
        return Some(&rest[..chars]);
    }
    None
}

fn decode_utf16_path(bytes: &[u8]) -> Option<String> {
    if bytes.len() < 2 || bytes.len() % 2 != 0 {
        return None;
    }
    let units = bytes
        .chunks_exact(2)
        .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
        .take_while(|unit| *unit != 0)
        .collect::<Vec<_>>();
    let path = String::from_utf16(&units).ok()?;
    if path.is_empty() {
        None
    } else {
        Some(path)
    }
}

fn windows_paths_equal(stored: &str, original: &Path) -> bool {
    normalize_windows_path(stored) == normalize_windows_path(&original.to_string_lossy())
}

fn normalize_windows_path(path: &str) -> String {
    let path = path.trim().strip_prefix(r"\\?\").unwrap_or(path.trim());
    path.replace('/', "\\").trim_end_matches('\\').to_ascii_lowercase()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn encode_utf16(path: &str) -> Vec<u8> {
        path.encode_utf16().flat_map(|unit| unit.to_le_bytes()).collect()
    }

    #[test]
    fn recycle_roots_follow_the_drive_and_skip_network_paths() {
        assert_eq!(windows_recycle_root(r"C:\Photos\a.jpg").as_deref(), Some(r"C:\$Recycle.Bin"));
        assert_eq!(windows_recycle_root("d:/yard/b.jpg").as_deref(), Some(r"D:\$Recycle.Bin"));
        assert_eq!(windows_recycle_root(r"\\server\share\a.jpg"), None);
        assert_eq!(windows_recycle_root("relative.jpg"), None);
    }

    #[test]
    fn info_files_round_trip_to_the_recycled_bytes() {
        let data = PathBuf::from("S-1-5-21").join("$RABC123.jpg");
        let info = info_path_for_data(&data).unwrap();
        assert_eq!(info.file_name().unwrap(), "$IABC123.jpg");
        assert_eq!(data_path_for_info(&info).unwrap(), data);
    }

    #[test]
    fn version1_and_version2_records_keep_the_original_path() {
        let path = r"C:\Photos\Kingfisher.jpg";
        let mut version1 = vec![0; 24];
        version1[0] = 1;
        version1.extend(encode_utf16(path));
        version1.extend([0, 0]);
        assert_eq!(original_path_from_info(&version1).as_deref(), Some(path));

        let encoded = encode_utf16(path);
        let mut version2_bytes = Vec::new();
        version2_bytes.extend(2u64.to_le_bytes());
        version2_bytes.extend(12u64.to_le_bytes());
        version2_bytes.extend(0u64.to_le_bytes());
        version2_bytes.extend((encoded.len() as u32).to_le_bytes());
        version2_bytes.extend(&encoded);
        assert_eq!(original_path_from_info(&version2_bytes).as_deref(), Some(path));

        let mut version2_chars = Vec::new();
        version2_chars.extend(2u64.to_le_bytes());
        version2_chars.extend(12u64.to_le_bytes());
        version2_chars.extend(0u64.to_le_bytes());
        version2_chars.extend((path.encode_utf16().count() as u32).to_le_bytes());
        version2_chars.extend(&encoded);
        assert_eq!(original_path_from_info(&version2_chars).as_deref(), Some(path));
    }

    #[test]
    fn lookup_picks_the_newest_matching_record() {
        let root = std::env::temp_dir().join(format!(
            "still-recycle-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let sid = root.join("S-1-5-21");
        fs::create_dir_all(&sid).unwrap();
        let original = PathBuf::from(r"C:\Photos\A.JPG");
        let old_info = sid.join("$IOLD.jpg");
        let new_info = sid.join("$INEW.jpg");
        let old_data = sid.join("$ROLD.jpg");
        let new_data = sid.join("$RNEW.jpg");
        fs::write(&old_data, b"old").unwrap();
        fs::write(&new_data, b"new").unwrap();
        fs::write(&old_info, info_bytes(r"C:\Photos\a.jpg")).unwrap();
        fs::write(&new_info, info_bytes(r"C:\photos\A.JPG")).unwrap();
        let started = SystemTime::now();
        file_time(&old_info, started - Duration::from_secs(3600));
        file_time(&new_info, started);
        let other = sid.join("$IOTHER.jpg");
        fs::write(&other, info_bytes(r"D:\elsewhere.jpg")).unwrap();
        fs::write(sid.join("$ROTHER.jpg"), b"no").unwrap();
        file_time(&other, started);

        let found = find_recycled_item(&root, &original, started).unwrap();
        assert_eq!(found.data, new_data);
        assert_eq!(fs::read(&found.data).unwrap(), b"new");
        let _ = fs::remove_dir_all(&root);
    }

    fn info_bytes(path: &str) -> Vec<u8> {
        let encoded = encode_utf16(path);
        let mut bytes = Vec::new();
        bytes.extend(2u64.to_le_bytes());
        bytes.extend(4u64.to_le_bytes());
        bytes.extend(0u64.to_le_bytes());
        bytes.extend((encoded.len() as u32).to_le_bytes());
        bytes.extend(encoded);
        bytes
    }

    fn file_time(path: &Path, when: SystemTime) {
        let file = fs::File::options().write(true).open(path).unwrap();
        file.set_modified(when).unwrap();
    }
}
