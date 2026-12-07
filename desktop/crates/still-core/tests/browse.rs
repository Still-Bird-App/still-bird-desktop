use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};

use image::{DynamicImage, Rgb, RgbImage};
use still_core::{BrowseError, OpenedFolder, ThumbnailStore};
use still_image::ImageKind;

struct TempTree {
    path: PathBuf,
}

impl TempTree {
    fn new(label: &str) -> Self {
        let path = std::env::temp_dir().join(format!(
            "still-browse-{label}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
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

fn write_png(path: &Path, width: u32, height: u32, color: [u8; 3]) {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    let image = DynamicImage::ImageRgb8(RgbImage::from_pixel(width, height, Rgb(color)));
    let mut bytes = Vec::new();
    image.write_to(&mut Cursor::new(&mut bytes), image::ImageFormat::Png).unwrap();
    fs::write(path, bytes).unwrap();
}

#[test]
fn scan_lists_nested_photos_and_skips_hidden_gif_and_text() {
    let tree = TempTree::new("scan");
    let root = tree.path();
    write_png(&root.join("C.PNG"), 20, 10, [0, 128, 0]);
    write_png(&root.join("b.png"), 8, 8, [0, 0, 255]);
    write_png(&root.join("nested").join("a.jpg"), 4, 4, [255, 0, 0]);
    fs::write(root.join("notes.txt"), b"not a photo").unwrap();
    fs::write(root.join("anim.gif"), b"GIF89a").unwrap();
    fs::write(root.join(".hidden.png"), b"secret").unwrap();
    let mut heic = vec![0, 0, 0, 0x18];
    heic.extend_from_slice(b"ftypheic");
    fs::write(root.join("bird.heic"), heic).unwrap();

    let folder = OpenedFolder::open(root).unwrap();
    let photos = folder.scan().unwrap();
    let names: Vec<_> = photos.iter().map(|photo| photo.relative_path.as_str()).collect();
    assert_eq!(names, ["b.png", "bird.heic", "C.PNG", "nested/a.jpg"]);
    assert_eq!(photos[3].extension, "jpg");
    assert!(photos[3].bytes > 0);

    let cache = TempTree::new("thumbs");
    let store = ThumbnailStore::new(cache.path());
    let png = photos.iter().find(|photo| photo.relative_path == "b.png").unwrap();
    let thumb = folder.thumbnail(&store, Path::new(&png.path)).unwrap();
    assert!(thumb.jpeg.starts_with(&[0xFF, 0xD8, 0xFF]));
    assert_eq!((thumb.width, thumb.height), (8, 8));

    let heic = photos.iter().find(|photo| photo.relative_path == "bird.heic").unwrap();
    let error = folder.thumbnail(&store, Path::new(&heic.path)).unwrap_err();
    assert!(matches!(
        error,
        BrowseError::Image(still_image::ImageError::NeedsPlatformDecoder { kind: ImageKind::Heic })
    ));
}

#[test]
fn thumbnail_cache_survives_a_same_size_rewrite_and_rejects_other_folders() {
    let tree = TempTree::new("cache");
    let elsewhere = TempTree::new("outside");
    let root = tree.path();
    let photo = root.join("bird.png");
    write_png(&photo, 30, 10, [240, 20, 20]);
    write_png(&elsewhere.path().join("other.png"), 4, 4, [1, 2, 3]);

    let folder = OpenedFolder::open(root).unwrap();
    let store = ThumbnailStore::new(root.join("cache"));
    let first = folder.thumbnail(&store, &photo).unwrap();
    let modified = fs::metadata(&photo).unwrap().modified().unwrap();
    let length = fs::metadata(&photo).unwrap().len();
    fs::write(&photo, vec![0_u8; usize::try_from(length).unwrap()]).unwrap();
    fs::File::options().write(true).open(&photo).unwrap().set_modified(modified).unwrap();
    let second = folder.thumbnail(&store, &photo).unwrap();
    assert_eq!(first, second);

    let outside = folder.thumbnail(&store, &elsewhere.path().join("other.png")).unwrap_err();
    assert!(matches!(outside, BrowseError::OutsideFolder));
    assert!(matches!(OpenedFolder::open(&photo), Err(BrowseError::NotAFolder)));
}

#[test]
fn preview_jpeg_keeps_a_longer_edge_than_the_grid_thumbnail() {
    let tree = TempTree::new("preview");
    let photo = tree.path().join("wide.png");
    write_png(&photo, 3000, 30, [10, 20, 30]);
    let folder = OpenedFolder::open(tree.path()).unwrap();
    let cache = TempTree::new("preview-cache");
    let store = ThumbnailStore::new(cache.path());
    let thumb = folder.thumbnail(&store, &photo).unwrap();
    let preview = folder.preview(&store, &photo).unwrap();
    assert_eq!((thumb.width, thumb.height), (600, 6));
    assert_eq!((preview.width, preview.height), (2048, 20));
    assert!(preview.jpeg.starts_with(&[0xFF, 0xD8, 0xFF]));
    assert_ne!(preview.jpeg, thumb.jpeg);
    let cached = folder.preview(&store, &photo).unwrap();
    assert_eq!(cached, preview);
}

#[cfg(unix)]
#[test]
fn scan_does_not_follow_symlinks() {
    let tree = TempTree::new("links");
    let outside = TempTree::new("link-target");
    let root = tree.path();
    write_png(&root.join("inside.png"), 6, 6, [9, 9, 9]);
    write_png(&outside.path().join("secret.png"), 6, 6, [1, 1, 1]);
    std::os::unix::fs::symlink(outside.path().join("secret.png"), root.join("alias.png")).unwrap();
    std::os::unix::fs::symlink(root, root.join("loop")).unwrap();

    let photos = OpenedFolder::open(root).unwrap().scan().unwrap();
    assert_eq!(photos.len(), 1);
    assert_eq!(photos[0].relative_path, "inside.png");
}

#[test]
fn concurrent_requests_for_one_thumbnail_all_succeed() {
    let tree = TempTree::new("concurrent");
    let root = tree.path();
    let photo = root.join("bird.png");
    write_png(&photo, 64, 48, [10, 120, 40]);
    let folder = OpenedFolder::open(root).unwrap();
    let store = ThumbnailStore::new(root.join("cache"));
    std::thread::scope(|scope| {
        let handles: Vec<_> = (0..8).map(|_| scope.spawn(|| folder.thumbnail(&store, &photo))).collect();
        for handle in handles {
            assert!(handle.join().unwrap().is_ok());
        }
    });
}

#[test]
fn detail_reads_are_confined_and_never_modify_originals() {
    let tree = TempTree::new("detail");
    let folder_path = tree.path().join("photos");
    let photo = folder_path.join("bird.png");
    write_png(&photo, 120, 80, [20, 40, 80]);
    let folder = OpenedFolder::open(&folder_path).unwrap();
    let before = fs::read(&photo).unwrap();
    let modified = fs::metadata(&photo).unwrap().modified().unwrap();
    let detail = folder.region_preview(&photo, [0.5, 0.5, 0.5, 0.5], None).unwrap();
    assert_eq!(detail.pixel_rect, [60, 40, 60, 40]);
    assert_eq!(fs::read(&photo).unwrap(), before);
    assert_eq!(fs::metadata(&photo).unwrap().modified().unwrap(), modified);
    let outside = tree.path().join("outside.png");
    write_png(&outside, 8, 8, [0, 0, 0]);
    assert!(matches!(folder.region_preview(&outside, [0.0, 0.0, 1.0, 1.0], None), Err(BrowseError::OutsideFolder)));
    #[cfg(unix)] {
        let link = folder_path.join("escape.png");
        std::os::unix::fs::symlink(&outside, &link).unwrap();
        assert!(matches!(folder.region_preview(&link, [0.0, 0.0, 1.0, 1.0], None), Err(BrowseError::OutsideFolder)));
    }
    let raw = folder_path.join("bird.nef");
    let mut bytes = b"II*\0\x08\0\0\0padding".to_vec();
    bytes.extend(still_image::thumbnail_jpeg(&before, 1000).unwrap().jpeg);
    fs::write(&raw, &bytes).unwrap();
    let detail = folder.region_preview(&raw, [0.0, 0.0, 1.0, 1.0], None).unwrap();
    assert_eq!(detail.source, still_image::RegionSource::EmbeddedPreview);
    assert_eq!((detail.source_width, detail.source_height), (120, 80));
    assert_eq!(fs::read(&raw).unwrap(), bytes);
}
