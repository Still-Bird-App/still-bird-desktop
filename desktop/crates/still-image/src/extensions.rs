//! Installation guidance for Windows folders, including scans served from cache.

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ImageExtension {
    Heif,
    Raw,
}

/// Each pair is a library file's path and filename extension.
pub fn missing_image_extensions<'a>(
    photos: impl Iterator<Item = (&'a str, &'a str)>,
) -> Vec<ImageExtension> {
    #[cfg(windows)]
    {
        collect_missing(photos, package_absent, super::platform::missing_wic_decoder)
    }
    #[cfg(not(windows))]
    {
        let _ = photos;
        Vec::new()
    }
}

#[cfg(any(windows, test))]
fn collect_missing<'a>(
    photos: impl Iterator<Item = (&'a str, &'a str)>,
    mut package_absent: impl FnMut(ImageExtension) -> bool,
    mut missing_decoder: impl FnMut(&str, ImageExtension) -> bool,
) -> Vec<ImageExtension> {
    use crate::{library_kind, ImageKind};
    let (mut heif_absent, mut raw_absent) = (None, None);
    let mut missing = Vec::new();
    for (path, suffix) in photos {
        let (kind, absent) = match library_kind(suffix) {
            Some(ImageKind::Heic) => (ImageExtension::Heif, &mut heif_absent),
            Some(ImageKind::Raw) => (ImageExtension::Raw, &mut raw_absent),
            _ => continue,
        };
        if !missing.contains(&kind) && *absent.get_or_insert_with(|| package_absent(kind))
            && missing_decoder(path, kind)
        {
            missing.push(kind);
            if missing.len() == 2 { break; }
        }
    }
    missing
}

#[cfg(windows)]
fn package_absent(kind: ImageExtension) -> bool {
    use windows::core::w;
    use windows::Win32::{Foundation::ERROR_SUCCESS, Storage::Packaging::Appx::GetPackagesByPackageFamily};
    let family = match kind {
        ImageExtension::Heif => w!("Microsoft.HEIFImageExtension_8wekyb3d8bbwe"),
        ImageExtension::Raw => w!("Microsoft.RawImageExtension_8wekyb3d8bbwe"),
    };
    let (mut count, mut length) = (0, 0);
    // A size query needs a buffer if a package is present. Only a successful
    // empty result establishes absence; lookup errors stay silent.
    let status = unsafe { GetPackagesByPackageFamily(family, &mut count, None, &mut length, None) };
    status == ERROR_SUCCESS && count == 0
}

#[cfg(test)]
mod tests {
    use super::*;
    use ImageExtension::*;

    #[test]
    fn reports_once_per_missing_package_only_when_a_photo_lacks_a_decoder() {
        let files = [("jpeg", "jpg"), ("supported", "dng"), ("raw", "NEF"), ("raw2", "cr3"), ("heif", "HEIC")];
        let mut packages = Vec::new();
        let mut probes = Vec::new();
        let result = collect_missing(files.into_iter(), |kind| { packages.push(kind); true }, |path, _| {
            probes.push(path.to_owned());
            path != "supported"
        });
        assert_eq!(result, [Raw, Heif]);
        assert_eq!(packages, [Raw, Heif]);
        assert_eq!(probes, ["supported", "raw", "heif"]);
    }

    #[test]
    fn installed_packages_and_ordinary_folders_need_no_decoder_probe() {
        assert!(collect_missing([("", "png")].into_iter(), |_| panic!(), |_, _| panic!()).is_empty());
        assert!(collect_missing([("", "heif"), ("", "arw")].into_iter(), |_| false, |_, _| panic!()).is_empty());
    }

    #[cfg(windows)]
    #[test]
    fn a_readable_jpeg_and_an_inaccessible_file_do_not_report_missing_codecs() {
        let jpeg = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/sample.jpg");
        let missing = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/nonexistent.heic");
        let files = [(jpeg, "heic"), (missing, "heic")];
        assert!(collect_missing(files.into_iter(), |_| true, crate::platform::missing_wic_decoder).is_empty());
    }

    #[cfg(not(windows))]
    #[test]
    fn other_platforms_do_not_even_inspect_files() {
        assert!(missing_image_extensions(std::iter::from_fn(|| panic!())).is_empty());
    }
}
