use std::io::Cursor;

use image::{DynamicImage, Rgb, RgbImage, Rgba, RgbaImage};
use still_image::{identify_image, thumbnail_jpeg, ImageError, ImageKind};

fn encode(image: DynamicImage, format: image::ImageFormat) -> Vec<u8> {
    let mut bytes = Vec::new();
    image.write_to(&mut Cursor::new(&mut bytes), format).unwrap();
    bytes
}

#[test]
fn png_thumbnail_keeps_the_aspect_and_a_flat_color() {
    let mut image = RgbImage::new(400, 200);
    for pixel in image.pixels_mut() {
        *pixel = Rgb([220, 10, 10]);
    }
    let thumb = thumbnail_jpeg(&encode(DynamicImage::ImageRgb8(image), image::ImageFormat::Png), 100).unwrap();
    assert_eq!((thumb.width, thumb.height), (100, 50));
    assert_eq!((thumb.source_width, thumb.source_height), (400, 200));
    assert!(thumb.jpeg.starts_with(&[0xFF, 0xD8, 0xFF]));
    let decoded = image::load_from_memory(&thumb.jpeg).unwrap().to_rgb8();
    let pixel = decoded.get_pixel(decoded.width() / 2, decoded.height() / 2);
    assert!(pixel[0] > 200 && pixel[1] < 40 && pixel[2] < 40);
}

#[test]
fn transparent_png_is_composited_on_white() {
    let image = RgbaImage::from_pixel(8, 8, Rgba([0, 0, 0, 0]));
    let thumb = thumbnail_jpeg(&encode(DynamicImage::ImageRgba8(image), image::ImageFormat::Png), 8).unwrap();
    let decoded = image::load_from_memory(&thumb.jpeg).unwrap().to_rgb8();
    let pixel = decoded.get_pixel(0, 0);
    assert!(pixel[0] >= 250 && pixel[1] >= 250 && pixel[2] >= 250);
}

#[test]
fn gif_thumbnail_uses_only_the_first_frame() {
    let mut bytes = Vec::new();
    {
        let mut encoder = gif::Encoder::new(&mut bytes, 2, 1, &[]).unwrap();
        let red = gif::Frame::from_rgb(2, 1, &[255, 0, 0, 255, 0, 0]);
        encoder.write_frame(&red).unwrap();
        let blue = gif::Frame::from_rgb(2, 1, &[0, 0, 255, 0, 0, 255]);
        encoder.write_frame(&blue).unwrap();
    }
    assert_eq!(identify_image(&bytes), ImageKind::Gif);
    let thumb = thumbnail_jpeg(&bytes, 16).unwrap();
    let decoded = image::load_from_memory(&thumb.jpeg).unwrap().to_rgb8();
    let pixel = decoded.get_pixel(0, 0);
    assert!(pixel[0] > 200 && pixel[2] < 40, "first frame stays red, got {pixel:?}");
}

#[test]
fn bmp_webp_and_tiff_round_trip_into_a_jpeg() {
    let image = DynamicImage::ImageRgb8(RgbImage::from_pixel(12, 6, Rgb([10, 20, 200])));
    for format in [image::ImageFormat::Bmp, image::ImageFormat::WebP, image::ImageFormat::Tiff] {
        let thumb = thumbnail_jpeg(&encode(image.clone(), format), 12).unwrap();
        assert_eq!((thumb.width, thumb.height), (12, 6), "{format:?}");
        assert!(thumb.jpeg.starts_with(&[0xFF, 0xD8, 0xFF]));
    }
}

#[test]
fn heic_and_raw_headers_ask_for_the_platform_decoder() {
    let mut heic = vec![0, 0, 0, 0x18];
    heic.extend_from_slice(b"ftypheic");
    assert!(matches!(
        thumbnail_jpeg(&heic, 100),
        Err(ImageError::NeedsPlatformDecoder { kind: ImageKind::Heic })
    ));

    let mut cr2 = b"II*\x00\x10\x00\x00\x00".to_vec();
    cr2.extend_from_slice(b"CR");
    assert!(matches!(
        thumbnail_jpeg(&cr2, 100),
        Err(ImageError::NeedsPlatformDecoder { kind: ImageKind::Raw })
    ));
    assert!(matches!(thumbnail_jpeg(b"not an image", 32), Err(ImageError::Unsupported)));
}

#[cfg(target_os = "macos")]
#[test]
fn a_real_heic_decodes_through_imageio() {
    let bytes = std::fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/bird.heic")).unwrap();
    assert_eq!(identify_image(&bytes), ImageKind::Heic);
    let thumb = thumbnail_jpeg(&bytes, 48).unwrap();
    assert_eq!((thumb.source_width, thumb.source_height), (96, 64));
    assert_eq!((thumb.width, thumb.height), (48, 32));
    assert!(thumb.jpeg.starts_with(&[0xFF, 0xD8, 0xFF]));
    let decoded = still_image::decode_rgb(&bytes, 400).unwrap();
    assert_eq!((decoded.source_width, decoded.source_height), (96, 64));
    assert_eq!(still_image::platform_dimensions(&bytes), Some((96, 64)));
}

#[test]
fn a_raw_without_a_system_decoder_uses_its_embedded_preview() {
    let preview = {
        let image = image::RgbImage::from_pixel(60, 40, image::Rgb([200, 90, 40]));
        let mut out = Vec::new();
        image::codecs::jpeg::JpegEncoder::new(&mut out).encode_image(&image).unwrap();
        out
    };
    // A Canon CR2 header followed by an embedded JPEG preview.
    let mut cr2 = b"II*\x00\x10\x00\x00\x00CR\x02\x00\x00\x00\x00\x00".to_vec();
    cr2.extend_from_slice(&preview);
    cr2.extend_from_slice(&[0x55; 64]);
    assert_eq!(identify_image(&cr2), ImageKind::Raw);
    let thumb = thumbnail_jpeg(&cr2, 30).unwrap();
    assert_eq!((thumb.source_width, thumb.source_height), (60, 40));
    assert_eq!((thumb.width, thumb.height), (30, 20));
}

#[cfg(target_os = "macos")]
#[test]
fn heic_metadata_reports_the_pixel_size() {
    let bytes = std::fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/bird.heic")).unwrap();
    let info = still_image::camera_info(&bytes);
    assert_eq!((info.width, info.height), (96, 64));
}

#[test]
fn region_preview_preserves_raster_source_resolution() {
    let original = DynamicImage::ImageRgb8(RgbImage::from_pixel(100, 60, Rgb([10, 20, 200])));
    for format in [image::ImageFormat::Png, image::ImageFormat::Tiff, image::ImageFormat::Bmp, image::ImageFormat::WebP] {
        let bytes = encode(original.clone(), format);
        let detail = still_image::region_jpeg(&bytes, false, [0.5, 0.5, 0.5, 0.5], None).unwrap();
        assert_eq!(detail.source, still_image::RegionSource::Original);
        assert_eq!((detail.source_width, detail.source_height), (100, 60));
        assert_eq!(detail.pixel_rect, [50, 30, 50, 30]);
    }
}

#[cfg(target_os = "macos")]
#[test]
fn heic_region_uses_original_pixels_without_resampling() {
    let bytes = std::fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/bird.heic")).unwrap();
    let detail = still_image::region_jpeg(&bytes, false, [0.5, 0.5, 0.5, 0.5], None).unwrap();
    assert_eq!(detail.source, still_image::RegionSource::Original);
    assert_eq!((detail.source_width, detail.source_height), (96, 64));
    assert_eq!(detail.pixel_rect, [48, 32, 48, 32]);
}

#[test]
fn detail_of_a_24mp_photo_retains_single_pixel_texture_beyond_the_preview_limit() {
    let image = RgbImage::from_fn(6000, 4000, |x, y| {
        let tone = if (2400..3000).contains(&x) && (1600..2000).contains(&y) {
            if (x + y) % 2 == 0 { 20 } else { 230 }
        } else { 128 };
        Rgb([tone, tone, tone])
    });
    let bytes = encode(DynamicImage::ImageRgb8(image), image::ImageFormat::Png);
    let detail = still_image::region_jpeg(&bytes, false, [0.4, 0.4, 0.1, 0.1], None).unwrap();
    assert_eq!((detail.source_width, detail.source_height), (6000, 4000));
    assert_eq!(detail.pixel_rect, [2400, 1600, 600, 400]);
    let pixels = image::load_from_memory(&detail.jpeg).unwrap().to_rgb8();
    assert!(pixels.get_pixel(100, 100)[0] < 40);
    assert!(pixels.get_pixel(101, 100)[0] > 210);
}
