//! Identify photo containers and decode the formats the grid can thumbnail
//! without a platform API.
//!
//! JPEG, PNG, WebP, TIFF, BMP, and the first GIF frame go through the `image`
//! crate, so the same bytes work on Windows and macOS. HEIC and camera RAW go
//! through ImageIO on macOS and WIC on Windows; a RAW file the system can't
//! decode falls back to the JPEG preview the camera embedded in it. GIF files
//! are not part of the library scan.

mod camera;
mod extensions;
pub use extensions::{missing_image_extensions, ImageExtension};
mod edit;
mod metrics;
mod platform;
mod raw_preview;
mod region;
mod tensor;

pub use edit::{apply_edit, export_edit, ExportFormat, PhotoEdit};
pub use raw_preview::largest_embedded_jpeg;
pub use region::{region_jpeg, RegionJpeg, RegionSource};

pub use camera::{camera_info, camera_info_from_reader, CameraInfo, MetadataStatus};

use std::io::Cursor;

use image::{AnimationDecoder, DynamicImage, GenericImageView};

pub use metrics::{measure_rgb, metrics_from_luma, ImageMetrics};
pub use tensor::{crop_rgb, detector_tensor, encoder_tensor, DETECTOR_EDGE, ENCODER_EDGE};

/// Longest side of a grid thumbnail, matching the Swift thumbnail store.
pub const GRID_THUMBNAIL_EDGE: u32 = 600;

/// Longest side of a review preview. Large enough to judge the photo,
/// and inside the 1600–2560 px range planned for the desktop preview.
pub const PREVIEW_LONG_EDGE: u32 = 2048;

const MAX_EDGE: u32 = 4096;
const MAX_PIXELS: u64 = 40_000_000;
/// Bird identification decodes one photo at a time, so a modern camera file
/// can be larger than a grid thumbnail.
const BIRD_MAX_PIXELS: u64 = 80_000_000;

/// The kind of file a reader can route to a decoder.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ImageKind {
    Jpeg,
    Png,
    Webp,
    Tiff,
    Bmp,
    Gif,
    Heic,
    Raw,
    Unsupported,
}

impl ImageKind {
    /// Formats that go through ImageIO, WIC, or the embedded RAW preview.
    pub fn needs_platform_decoder(self) -> bool {
        matches!(self, Self::Heic | Self::Raw)
    }

    fn label(self) -> &'static str {
        match self {
            Self::Jpeg => "JPEG",
            Self::Png => "PNG",
            Self::Webp => "WebP",
            Self::Tiff => "TIFF",
            Self::Bmp => "BMP",
            Self::Gif => "GIF",
            Self::Heic => "HEIC",
            Self::Raw => "RAW",
            Self::Unsupported => "unsupported image",
        }
    }
}

impl std::fmt::Display for ImageKind {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(self.label())
    }
}

/// Why a thumbnail could not be produced.
#[derive(Debug, Error, PartialEq, Eq)]
pub enum ImageError {
    #[error("this computer can't decode {kind} files")]
    NeedsPlatformDecoder { kind: ImageKind },
    #[error("the file is not a supported image")]
    Unsupported,
    #[error("the image could not be decoded: {message}")]
    Invalid { message: String },
}

use thiserror::Error;

/// Upright RGB pixels. `source_width` and `source_height` are the oriented
/// size before the long-edge limit, which the subject-size score needs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DecodedRgb {
    pub source_width: u32,
    pub source_height: u32,
    pub image: image::RgbImage,
}

/// A JPEG the grid can show. Transparency has already been composited on white.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ThumbnailJpeg {
    pub width: u32,
    pub height: u32,
    pub source_width: u32,
    pub source_height: u32,
    pub jpeg: Vec<u8>,
}

/// Extension used by the Mac library scan, without the leading dot.
pub fn library_kind(extension: &str) -> Option<ImageKind> {
    Some(match extension.to_ascii_lowercase().as_str() {
        "jpg" | "jpeg" | "jpe" => ImageKind::Jpeg,
        "png" => ImageKind::Png,
        "webp" => ImageKind::Webp,
        "tif" | "tiff" => ImageKind::Tiff,
        "bmp" => ImageKind::Bmp,
        "heic" | "heif" => ImageKind::Heic,
        "dng" | "cr2" | "cr3" | "nef" | "arw" | "raf" | "orf" | "rw2" | "pef" | "srw" => {
            ImageKind::Raw
        }
        _ => return None,
    })
}

/// Identify a photo container from its header.
pub fn identify_image(bytes: &[u8]) -> ImageKind {
    if bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
        return ImageKind::Jpeg;
    }
    if bytes.len() >= 8 && bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return ImageKind::Png;
    }
    if bytes.len() >= 6 && (bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a")) {
        return ImageKind::Gif;
    }
    if bytes.len() >= 14 && bytes.starts_with(b"BM") {
        return ImageKind::Bmp;
    }
    if bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" {
        return ImageKind::Webp;
    }
    if let Some(brand) = ftyp_brand(bytes) {
        if matches!(&brand, b"heic" | b"heix" | b"hevc" | b"hevx" | b"mif1") {
            return ImageKind::Heic;
        }
        // Canon CR3 is an ISO BMFF file whose major brand is "crx ".
        if brand == *b"crx " {
            return ImageKind::Raw;
        }
    }
    if bytes.starts_with(b"FUJIFILMCCD-RAW") || bytes.starts_with(b"II\x55\x00") {
        return ImageKind::Raw;
    }
    // Canon CR2 is a little-endian TIFF whose first bytes after the header are "CR".
    if bytes.len() >= 10 && bytes.starts_with(b"II*\x00") && &bytes[8..10] == b"CR" {
        return ImageKind::Raw;
    }
    if is_tiff(bytes) {
        return ImageKind::Tiff;
    }
    ImageKind::Unsupported
}

/// Decode an upright RGB image whose longer side is at most `max_edge`.
/// Transparency is composited on white, the same way a thumbnail is.
pub fn decode_rgb(bytes: &[u8], max_edge: u32) -> Result<DecodedRgb, ImageError> {
    let max_edge = max_edge.clamp(1, MAX_EDGE);
    let (image, source_width, source_height) = decode_oriented_limited(bytes, BIRD_MAX_PIXELS, max_edge)?;
    let (decoded_width, decoded_height) = image.dimensions();
    let (width, height) = fitted_size(decoded_width, decoded_height, max_edge);
    let resized = if (width, height) == (decoded_width, decoded_height) {
        image
    } else {
        image.resize_exact(width, height, image::imageops::FilterType::Triangle)
    };
    Ok(DecodedRgb {
        source_width,
        source_height,
        image: flatten_on_white(&resized),
    })
}

/// Decode `bytes` and encode a JPEG whose longer side is at most `max_edge`.
pub fn thumbnail_jpeg(bytes: &[u8], max_edge: u32) -> Result<ThumbnailJpeg, ImageError> {
    let max_edge = max_edge.clamp(1, MAX_EDGE);
    let (image, source_width, source_height) = decode_oriented_limited(bytes, MAX_PIXELS, max_edge)?;
    let (decoded_width, decoded_height) = image.dimensions();
    let (width, height) = fitted_size(decoded_width, decoded_height, max_edge);
    let resized = if (width, height) == (decoded_width, decoded_height) {
        image
    } else {
        image.resize_exact(width, height, image::imageops::FilterType::Triangle)
    };
    let flattened = flatten_on_white(&resized);
    let (width, height) = flattened.dimensions();
    let mut jpeg = Vec::new();
    let mut encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 80);
    encoder.encode_image(&flattened).map_err(invalid)?;
    Ok(ThumbnailJpeg {
        width,
        height,
        source_width,
        source_height,
        jpeg,
    })
}

/// Width and height of a JPEG, including a thumbnail read back from the cache.
pub fn jpeg_dimensions(bytes: &[u8]) -> Result<(u32, u32), ImageError> {
    image::ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .map_err(invalid)?
        .into_dimensions()
        .map_err(invalid)
}

/// Decode upright pixels for any library format, with the oriented size of the original.
/// HEIC and RAW may come back already reduced to about `max_edge`; other formats are full size.
fn decode_oriented_limited(bytes: &[u8], max_pixels: u64, max_edge: u32) -> Result<(DynamicImage, u32, u32), ImageError> {
    let kind = identify_image(bytes);
    if kind.needs_platform_decoder() {
        return decode_platform(bytes, kind, max_pixels, max_edge);
    }
    if kind == ImageKind::Unsupported {
        return Err(ImageError::Unsupported);
    }
    let mut image = decode_image(bytes, kind)?;
    if let Some(orientation) = read_orientation(bytes) {
        image = apply_orientation(image, orientation);
    }
    let (width, height) = image.dimensions();
    check_pixels(width, height, max_pixels)?;
    Ok((image, width, height))
}

fn check_pixels(width: u32, height: u32, max_pixels: u64) -> Result<(), ImageError> {
    if width == 0 || height == 0 || u64::from(width) * u64::from(height) > max_pixels {
        return Err(ImageError::Invalid {
            message: "the image is too large to decode".into(),
        });
    }
    Ok(())
}

fn decode_platform(bytes: &[u8], kind: ImageKind, max_pixels: u64, max_edge: u32) -> Result<(DynamicImage, u32, u32), ImageError> {
    if let Some(decoded) = platform::decode(bytes, max_edge) {
        let mut image = DynamicImage::ImageRgb8(decoded.image);
        let (mut source_width, mut source_height) = (decoded.source_width, decoded.source_height);
        if !decoded.oriented {
            if let Some(orientation) = read_orientation(bytes) {
                image = apply_orientation(image, orientation);
                if (5..=8).contains(&orientation) {
                    std::mem::swap(&mut source_width, &mut source_height);
                }
            }
        }
        return Ok((image, source_width, source_height));
    }
    if kind == ImageKind::Raw {
        if let Some(preview) = raw_preview::largest_embedded_jpeg(bytes) {
            let mut image = image::load_from_memory_with_format(preview, image::ImageFormat::Jpeg).map_err(invalid)?;
            // The RAW container's orientation applies to its preview. CR3 and RAF
            // aren't TIFF, so fall back to the preview's own EXIF.
            if let Some(orientation) = read_orientation(bytes).or_else(|| read_orientation(preview)) {
                image = apply_orientation(image, orientation);
            }
            let (width, height) = image.dimensions();
            check_pixels(width, height, max_pixels)?;
            return Ok((image, width, height));
        }
    }
    Err(ImageError::NeedsPlatformDecoder { kind })
}

/// Oriented pixel size of a HEIC or RAW file whose header the `image` crate can't read.
pub fn platform_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    if let Some(size) = platform::dimensions(bytes) {
        return Some(size);
    }
    let preview = raw_preview::largest_embedded_jpeg(bytes)?;
    let (width, height) = jpeg_dimensions(preview).ok()?;
    let orientation = read_orientation(bytes).or_else(|| read_orientation(preview));
    Some(if matches!(orientation, Some(5..=8)) { (height, width) } else { (width, height) })
}

fn decode_image(bytes: &[u8], kind: ImageKind) -> Result<DynamicImage, ImageError> {
    if kind == ImageKind::Gif {
        let frame = image::codecs::gif::GifDecoder::new(Cursor::new(bytes))
            .map_err(invalid)?
            .into_frames()
            .next()
            .ok_or_else(|| ImageError::Invalid {
                message: "the GIF has no frames".into(),
            })?
            .map_err(invalid)?;
        return Ok(DynamicImage::ImageRgba8(frame.into_buffer()));
    }
    image::load_from_memory(bytes).map_err(invalid)
}

fn read_orientation(bytes: &[u8]) -> Option<u32> {
    let mut cursor = Cursor::new(bytes);
    let exif = exif::Reader::new().read_from_container(&mut cursor).ok()?;
    let field = exif.get_field(exif::Tag::Orientation, exif::In::PRIMARY)?;
    field.value.get_uint(0)
}

/// EXIF orientation values 1 through 8. Anything else leaves the pixels stored as-is.
fn apply_orientation(image: DynamicImage, orientation: u32) -> DynamicImage {
    match orientation {
        2 => image.fliph(),
        3 => image.rotate180(),
        4 => image.flipv(),
        5 => image.rotate90().fliph(),
        6 => image.rotate90(),
        7 => image.rotate270().fliph(),
        8 => image.rotate270(),
        _ => image,
    }
}

fn fitted_size(width: u32, height: u32, max_edge: u32) -> (u32, u32) {
    let long_edge = width.max(height);
    if long_edge <= max_edge {
        return (width, height);
    }
    let scale = f64::from(max_edge) / f64::from(long_edge);
    let fitted = |side: u32| ((f64::from(side) * scale).round() as u32).max(1);
    (fitted(width), fitted(height))
}

fn flatten_on_white(image: &DynamicImage) -> image::RgbImage {
    let rgba = image.to_rgba8();
    let mut rgb = image::RgbImage::new(rgba.width(), rgba.height());
    for (x, y, pixel) in rgba.enumerate_pixels() {
        let [red, green, blue, alpha] = pixel.0;
        let alpha = u16::from(alpha);
        let blend = |channel: u8| -> u8 {
            ((u16::from(channel) * alpha + 255 * (255 - alpha)) / 255) as u8
        };
        rgb.put_pixel(x, y, image::Rgb([blend(red), blend(green), blend(blue)]));
    }
    rgb
}

fn invalid(error: impl ToString) -> ImageError {
    ImageError::Invalid {
        message: error.to_string(),
    }
}

fn ftyp_brand(bytes: &[u8]) -> Option<[u8; 4]> {
    if bytes.len() >= 12 && &bytes[4..8] == b"ftyp" {
        let mut brand = [0; 4];
        brand.copy_from_slice(&bytes[8..12]);
        Some(brand)
    } else {
        None
    }
}

fn is_tiff(bytes: &[u8]) -> bool {
    bytes.len() >= 4 && (bytes.starts_with(b"II*\x00") || bytes.starts_with(b"MM\x00*"))
}

/// Insert an EXIF orientation tag immediately after the JPEG start marker.
#[cfg(test)]
fn with_exif_orientation(jpeg: &[u8], orientation: u16) -> Vec<u8> {
    assert!(jpeg.starts_with(&[0xFF, 0xD8]), "a JPEG starts with SOI");
    let mut tiff = Vec::new();
    tiff.extend_from_slice(b"II*\x00");
    tiff.extend_from_slice(&8u32.to_le_bytes());
    tiff.extend_from_slice(&1u16.to_le_bytes());
    tiff.extend_from_slice(&0x0112u16.to_le_bytes());
    tiff.extend_from_slice(&3u16.to_le_bytes());
    tiff.extend_from_slice(&1u32.to_le_bytes());
    tiff.extend_from_slice(&orientation.to_le_bytes());
    tiff.extend_from_slice(&[0, 0]);
    tiff.extend_from_slice(&0u32.to_le_bytes());
    let mut payload = b"Exif\x00\x00".to_vec();
    payload.extend_from_slice(&tiff);
    let length = u16::try_from(payload.len() + 2).expect("orientation segment fits in APP1");
    let mut segment = vec![0xFF, 0xE1];
    segment.extend_from_slice(&length.to_be_bytes());
    segment.extend_from_slice(&payload);
    let mut out = Vec::with_capacity(2 + segment.len() + jpeg.len() - 2);
    out.extend_from_slice(&[0xFF, 0xD8]);
    out.extend_from_slice(&segment);
    out.extend_from_slice(&jpeg[2..]);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{GenericImageView, Rgba, Rgb, RgbImage};

    fn marked() -> DynamicImage {
        let mut image = RgbImage::new(2, 1);
        image.put_pixel(0, 0, Rgb([255, 0, 0]));
        image.put_pixel(1, 0, Rgb([0, 0, 255]));
        DynamicImage::ImageRgb8(image)
    }

    #[test]
    fn orientation_six_rotates_the_stored_row_onto_the_right() {
        let turned = apply_orientation(marked(), 6);
        assert_eq!(turned.dimensions(), (1, 2));
        assert_eq!(turned.get_pixel(0, 0), Rgba([255, 0, 0, 255]));
        assert_eq!(turned.get_pixel(0, 1), Rgba([0, 0, 255, 255]));
    }

    #[test]
    fn orientation_eight_rotates_the_other_way() {
        let turned = apply_orientation(marked(), 8);
        assert_eq!(turned.dimensions(), (1, 2));
        assert_eq!(turned.get_pixel(0, 0), Rgba([0, 0, 255, 255]));
        assert_eq!(turned.get_pixel(0, 1), Rgba([255, 0, 0, 255]));
    }

    #[test]
    fn unknown_orientation_keeps_the_stored_pixels() {
        let image = marked();
        assert_eq!(apply_orientation(image.clone(), 1).dimensions(), (2, 1));
        assert_eq!(apply_orientation(image, 0).get_pixel(0, 0), Rgba([255, 0, 0, 255]));
    }

    #[test]
    fn jpeg_orientation_tag_swaps_the_thumbnail_axes() {
        let mut image = RgbImage::new(8, 4);
        for pixel in image.pixels_mut() {
            *pixel = Rgb([0, 180, 0]);
        }
        let mut stored = Vec::new();
        DynamicImage::ImageRgb8(image)
            .write_to(&mut Cursor::new(&mut stored), image::ImageFormat::Jpeg)
            .unwrap();
        let oriented = with_exif_orientation(&stored, 6);
        let thumb = thumbnail_jpeg(&oriented, 100).unwrap();
        assert!(thumb.height > thumb.width);
        assert_eq!((thumb.source_width, thumb.source_height), (4, 8));
    }

    #[test]
    fn decode_rgb_keeps_the_original_size_and_limits_the_long_edge() {
        let mut image = RgbImage::new(100, 40);
        for pixel in image.pixels_mut() {
            *pixel = Rgb([20, 40, 60]);
        }
        let mut png = Vec::new();
        DynamicImage::ImageRgb8(image)
            .write_to(&mut Cursor::new(&mut png), image::ImageFormat::Png)
            .unwrap();
        let decoded = decode_rgb(&png, 20).unwrap();
        assert_eq!((decoded.source_width, decoded.source_height), (100, 40));
        assert_eq!(decoded.image.dimensions(), (20, 8));
        let tensor = detector_tensor(&decoded.image);
        assert_eq!(tensor.len(), 3 * 640 * 640);
        assert!(tensor.iter().all(|value| (0.0..=255.0).contains(value)));
        let encoded = encoder_tensor(&decoded.image);
        assert_eq!(encoded.len(), 3 * 224 * 224);
    }

    #[test]
    fn a_checkerboard_is_sharper_than_a_flat_gray_field() {
        let mut sharp = RgbImage::new(64, 48);
        for (x, y, pixel) in sharp.enumerate_pixels_mut() {
            let tone = if (x / 4 + y / 4) % 2 == 0 { 40 } else { 210 };
            *pixel = Rgb([tone, tone, tone]);
        }
        let mut flat = RgbImage::new(64, 48);
        for pixel in flat.pixels_mut() {
            *pixel = Rgb([128, 128, 128]);
        }
        let sharp_metrics = measure_rgb(&sharp);
        let flat_metrics = measure_rgb(&flat);
        assert!(sharp_metrics.focus > flat_metrics.focus);
        assert!(flat_metrics.focus < 1.0);
        assert!((flat_metrics.brightness - 128.0 / 255.0).abs() < 0.02);
        assert_eq!(flat_metrics.dark_fraction, 0.0);
        assert_eq!(flat_metrics.bright_fraction, 0.0);
    }
}
