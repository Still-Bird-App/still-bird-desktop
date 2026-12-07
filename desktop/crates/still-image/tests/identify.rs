use still_image::{identify_image, library_kind, ImageKind};

#[test]
fn identifies_jpeg_heic_and_raw_headers() {
    assert_eq!(identify_image(&[0xFF, 0xD8, 0xFF, 0xD9]), ImageKind::Jpeg);

    let mut heic = vec![0, 0, 0, 0x18];
    heic.extend_from_slice(b"ftypheic");
    assert_eq!(identify_image(&heic), ImageKind::Heic);

    let mut avif = vec![0, 0, 0, 0x18];
    avif.extend_from_slice(b"ftypavif");
    assert_eq!(identify_image(&avif), ImageKind::Unsupported);

    let mut cr3 = vec![0, 0, 0, 0x18];
    cr3.extend_from_slice(b"ftypcrx ");
    assert_eq!(identify_image(&cr3), ImageKind::Raw);

    let mut cr2 = b"II*\x00\x10\x00\x00\x00".to_vec();
    cr2.extend_from_slice(b"CR");
    assert_eq!(identify_image(&cr2), ImageKind::Raw);
    assert_eq!(identify_image(b"FUJIFILMCCD-RAW "), ImageKind::Raw);
    assert_eq!(identify_image(b"II\x55\x00rest"), ImageKind::Raw);
    assert_eq!(identify_image(b"II*\x00plain-tiff"), ImageKind::Tiff);
    assert_eq!(identify_image(b"MM\x00*tiff"), ImageKind::Tiff);
    assert_eq!(identify_image(b"\x89PNG\r\n\x1a\nrest"), ImageKind::Png);
    assert_eq!(identify_image(b"GIF89a"), ImageKind::Gif);
    assert_eq!(identify_image(b"GIF87a"), ImageKind::Gif);
    let mut bmp = b"BM".to_vec();
    bmp.extend(std::iter::repeat(0).take(12));
    assert_eq!(identify_image(&bmp), ImageKind::Bmp);
    let mut webp = b"RIFF".to_vec();
    webp.extend_from_slice(&32u32.to_le_bytes());
    webp.extend_from_slice(b"WEBP");
    assert_eq!(identify_image(&webp), ImageKind::Webp);
    assert_eq!(identify_image(b"not an image"), ImageKind::Unsupported);
    assert_eq!(library_kind("JPEG"), Some(ImageKind::Jpeg));
    assert_eq!(library_kind("heif"), Some(ImageKind::Heic));
    assert_eq!(library_kind("cr2"), Some(ImageKind::Raw));
    assert_eq!(library_kind("gif"), None);
}

#[test]
fn identifies_fixture_files() {
    let root = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let jpeg = std::fs::read(root.join("sample.jpg")).unwrap();
    let heic = std::fs::read(root.join("sample.heic")).unwrap();
    let raw = std::fs::read(root.join("sample.cr2")).unwrap();
    assert_eq!(identify_image(&jpeg), ImageKind::Jpeg);
    assert_eq!(identify_image(&heic), ImageKind::Heic);
    assert_eq!(identify_image(&raw), ImageKind::Raw);
}
