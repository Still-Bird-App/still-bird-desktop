/// Review key for a photo path.
///
/// POSIX keys match `PhotoReviewDatabase.standardizedPath`: only literal `.`
/// and `..` components are removed, so a missing volume does not change the
/// key. Windows drive and UNC paths are accepted too, because a library
/// created by this app can store them. An existing Mac library still has a
/// check that only `/` paths satisfy; saving a drive path there fails at
/// insert time instead of rewriting that file's schema.
pub fn standardized_review_path(path: &str) -> Option<String> {
    if path.is_empty() || path.contains('\0') {
        return None;
    }
    if path.starts_with('/') {
        return canonical_absolute(path);
    }
    // Windows directory scans return verbatim drive paths after canonicalization.
    if let Some(drive) = path
        .strip_prefix(r"\\?\")
        .filter(|drive| drive.as_bytes().get(1) == Some(&b':'))
    {
        return standardized_drive(drive);
    }
    if path.starts_with(r"\\") {
        return standardized_unc(path);
    }
    standardized_drive(path)
}

/// Windows scans return verbatim drive paths. Keep the original path for I/O
/// and use the drive-letter spelling as its review and identification key.
pub fn scanned_review_path(path: &str) -> Option<String> {
    path.strip_prefix(r"\\?\").and_then(standardized_drive)
        .or_else(|| standardized_review_path(path))
}

/// Literal path cleanup matching `PhotoReviewDatabase.standardizedPath`.
/// Filesystem aliases are left alone so a missing volume does not change the key.
pub(crate) fn canonical_absolute(path: &str) -> Option<String> {
    if !path.starts_with('/') || path.contains('\0') {
        return None;
    }
    let mut components = Vec::new();
    for component in path.split('/') {
        if component.is_empty() || component == "." {
            continue;
        }
        if component == ".." {
            if !components.is_empty() {
                components.pop();
            }
            continue;
        }
        components.push(component);
    }
    Some(format!("/{}", components.join("/")))
}

fn standardized_drive(path: &str) -> Option<String> {
    let bytes = path.as_bytes();
    if bytes.len() < 3 || !bytes[0].is_ascii_alphabetic() || bytes[1] != b':' {
        return None;
    }
    if bytes[2] != b'\\' && bytes[2] != b'/' {
        return None;
    }
    let components = cleaned_components(&path[2..])?;
    let mut key = String::new();
    key.push(char::from(bytes[0]));
    key.push(':');
    key.push('\\');
    key.push_str(&components.join("\\"));
    Some(key)
}

fn standardized_unc(path: &str) -> Option<String> {
    let rest = path.strip_prefix(r"\\")?;
    if rest.is_empty() || rest.starts_with('\\') || rest.starts_with('/') {
        return None;
    }
    let mut components = Vec::new();
    for component in rest.split(['\\', '/']) {
        if component.is_empty() || component == "." {
            continue;
        }
        if component == ".." {
            // `\\server\share` is the root. Don't let `..` climb out of the share.
            if components.len() <= 2 {
                return None;
            }
            components.pop();
            continue;
        }
        if component.contains(':') {
            return None;
        }
        components.push(component);
    }
    if components.len() < 2 {
        return None;
    }
    Some(format!(r"\\{}", components.join(r"\")))
}

fn cleaned_components(path: &str) -> Option<Vec<&str>> {
    let mut components = Vec::new();
    for component in path.split(['\\', '/']) {
        if component.is_empty() || component == "." {
            continue;
        }
        if component == ".." {
            if components.is_empty() {
                return None;
            }
            components.pop();
            continue;
        }
        if component.contains(':') {
            return None;
        }
        components.push(component);
    }
    Some(components)
}

#[cfg(test)]
mod tests {
    use super::{canonical_absolute, standardized_review_path};

    #[test]
    fn cleans_dot_segments_without_touching_the_filesystem() {
        assert_eq!(canonical_absolute("/a/b").as_deref(), Some("/a/b"));
        assert_eq!(canonical_absolute("/a/./b").as_deref(), Some("/a/b"));
        assert_eq!(canonical_absolute("/a/../b").as_deref(), Some("/b"));
        assert_eq!(canonical_absolute("relative"), None);
        assert_eq!(canonical_absolute("/a/\0/b"), None);
    }

    #[test]
    fn accepts_windows_drive_and_unc_keys() {
        assert_eq!(
            standardized_review_path(r"C:\Photos\a.jpg").as_deref(),
            Some(r"C:\Photos\a.jpg")
        );
        assert_eq!(
            standardized_review_path("C:/Photos/./nested/../a.jpg").as_deref(),
            Some(r"C:\Photos\a.jpg")
        );
        assert_eq!(
            standardized_review_path(r"\\nas\photos\a.jpg").as_deref(),
            Some(r"\\nas\photos\a.jpg")
        );
        assert_eq!(
            standardized_review_path(r"\\nas\photos\folder\..\a.jpg").as_deref(),
            Some(r"\\nas\photos\a.jpg")
        );
        assert_eq!(standardized_review_path(r"C:relative"), None);
        assert_eq!(standardized_review_path(r"\\nas\..\photos\a.jpg"), None);
        assert_eq!(
            standardized_review_path(r"\\?\C:\Photos\a.jpg").as_deref(),
            Some(r"C:\Photos\a.jpg")
        );
        assert_eq!(standardized_review_path(r"\\?\C:relative"), None);
        // Existing network review keys keep their original representation.
        assert_eq!(
            standardized_review_path(r"\\?\UNC\nas\photos\a.jpg").as_deref(),
            Some(r"\\?\UNC\nas\photos\a.jpg")
        );
        assert_eq!(super::scanned_review_path(r"\\?\C:\Photos\a.jpg").as_deref(), Some(r"C:\Photos\a.jpg"));
        assert_eq!(standardized_review_path("photos/a.jpg"), None);
    }
}
