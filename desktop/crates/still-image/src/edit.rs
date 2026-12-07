//! Rotate, flip, and crop a photo into a new file, like `PhotoEditor` in the Mac app.
//!
//! Edits apply after the EXIF orientation. Quarter turns are clockwise, flips
//! apply to the turned image, and the crop is a fraction of that turned and
//! flipped image with (0, 0) at its top-left corner. The original is never written.

use std::io::Cursor;

use image::{DynamicImage, GenericImageView};
use serde::Deserialize;

use crate::{decode_oriented_limited, invalid, ImageError};

/// The largest edit this version renders, about a 100-megapixel camera.
pub(crate) const MAX_EDIT_PIXELS: u64 = 120_000_000;
pub(crate) const MAX_EDIT_EDGE: u32 = 16_384;

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PhotoEdit {
    #[serde(default)]
    pub quarter_turns: i32,
    #[serde(default)]
    pub flip_horizontal: bool,
    #[serde(default)]
    pub flip_vertical: bool,
    /// `[x, y, width, height]` as fractions of the turned and flipped image.
    #[serde(default = "full_crop")]
    pub crop: [f64; 4],
}

fn full_crop() -> [f64; 4] {
    [0.0, 0.0, 1.0, 1.0]
}

impl Default for PhotoEdit {
    fn default() -> Self {
        Self { quarter_turns: 0, flip_horizontal: false, flip_vertical: false, crop: full_crop() }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ExportFormat {
    Jpeg,
    Png,
    Tiff,
}

impl ExportFormat {
    pub fn extension(self) -> &'static str {
        match self {
            Self::Jpeg => "jpg",
            Self::Png => "png",
            Self::Tiff => "tiff",
        }
    }
}

/// Apply `edit` to upright pixels.
pub fn apply_edit(image: DynamicImage, edit: &PhotoEdit) -> Result<DynamicImage, ImageError> {
    let [x, y, width, height] = edit.crop;
    let unit = |value: f64| value.is_finite() && (0.0..=1.0).contains(&value);
    if !(unit(x) && unit(y) && width > 0.0 && height > 0.0 && unit(x + width) && unit(y + height)) {
        return Err(ImageError::Invalid { message: "choose a crop inside the photo".into() });
    }
    let mut image = match edit.quarter_turns.rem_euclid(4) {
        1 => image.rotate90(),
        2 => image.rotate180(),
        3 => image.rotate270(),
        _ => image,
    };
    if edit.flip_horizontal {
        image = image.fliph();
    }
    if edit.flip_vertical {
        image = image.flipv();
    }
    if edit.crop == full_crop() {
        return Ok(image);
    }
    let (full_width, full_height) = image.dimensions();
    let (w, h) = (f64::from(full_width), f64::from(full_height));
    if width * w < 1.0 || height * h < 1.0 {
        return Err(ImageError::Invalid { message: "the crop must contain at least one pixel in each direction".into() });
    }
    let left = (x * w).floor() as u32;
    let top = (y * h).floor() as u32;
    let right = ((x + width) * w).ceil().min(w) as u32;
    let bottom = ((y + height) * h).ceil().min(h) as u32;
    Ok(image.crop_imm(left, top, right.saturating_sub(left).max(1), bottom.saturating_sub(top).max(1)))
}

/// Render an edited copy of `bytes` in `format`. JPEG copies keep the
/// photograph's EXIF (camera, exposure, date, GPS) with the orientation reset.
pub fn export_edit(bytes: &[u8], edit: &PhotoEdit, format: ExportFormat) -> Result<Vec<u8>, ImageError> {
    let (image, _, _) = decode_oriented_limited(bytes, MAX_EDIT_PIXELS, MAX_EDIT_EDGE)?;
    let edited = apply_edit(image, edit)?;
    let mut out = Vec::new();
    match format {
        ExportFormat::Jpeg => {
            let rgb = edited.to_rgb8();
            image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 92)
                .encode_image(&rgb)
                .map_err(invalid)?;
            if let Some(exif) = photograph_exif(bytes) {
                out = insert_app1(&out, &exif);
            }
        }
        ExportFormat::Png => edited.write_to(&mut Cursor::new(&mut out), image::ImageFormat::Png).map_err(invalid)?,
        ExportFormat::Tiff => edited.to_rgb8().write_to(&mut Cursor::new(&mut out), image::ImageFormat::Tiff).map_err(invalid)?,
    }
    Ok(out)
}

/// Primary-image EXIF fields that describe the photograph, as a TIFF block.
/// Orientation, pixel sizes, the thumbnail, and maker notes are left out.
fn photograph_exif(bytes: &[u8]) -> Option<Vec<u8>> {
    let exif = exif::Reader::new().read_from_container(&mut Cursor::new(bytes)).ok()?;
    let skipped = [
        exif::Tag::Orientation,
        exif::Tag::PixelXDimension,
        exif::Tag::PixelYDimension,
        exif::Tag::ImageWidth,
        exif::Tag::ImageLength,
        exif::Tag::MakerNote,
        exif::Tag::Compression,
        exif::Tag::StripOffsets,
        exif::Tag::StripByteCounts,
        exif::Tag::RowsPerStrip,
        exif::Tag::JPEGInterchangeFormat,
        exif::Tag::JPEGInterchangeFormatLength,
        exif::Tag::BitsPerSample,
        exif::Tag::SamplesPerPixel,
        exif::Tag::PhotometricInterpretation,
        exif::Tag::PlanarConfiguration,
    ];
    let fields: Vec<&exif::Field> = exif
        .fields()
        .filter(|field| field.ifd_num == exif::In::PRIMARY && !skipped.contains(&field.tag))
        // Pointer tags are written by the writer itself; unknown private tags may not round-trip.
        .filter(|field| !matches!(field.tag, exif::Tag::ExifIFDPointer | exif::Tag::GPSInfoIFDPointer | exif::Tag::InteropIFDPointer))
        .filter(|field| field.tag.description().is_some())
        .collect();
    if fields.is_empty() {
        return None;
    }
    let mut writer = exif::experimental::Writer::new();
    for field in &fields {
        writer.push_field(field);
    }
    let mut tiff = Cursor::new(Vec::new());
    writer.write(&mut tiff, false).ok()?;
    let tiff = tiff.into_inner();
    (tiff.len() + 8 <= usize::from(u16::MAX)).then_some(tiff)
}

fn insert_app1(jpeg: &[u8], tiff: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(jpeg.len() + tiff.len() + 10);
    out.extend_from_slice(&jpeg[..2]);
    out.extend_from_slice(&[0xFF, 0xE1]);
    out.extend_from_slice(&((tiff.len() + 8) as u16).to_be_bytes());
    out.extend_from_slice(b"Exif\0\0");
    out.extend_from_slice(tiff);
    out.extend_from_slice(&jpeg[2..]);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{Rgb, RgbImage};

    fn marked() -> DynamicImage {
        // 4×2: red top-left, blue top-right, rest gray.
        let mut image = RgbImage::from_pixel(4, 2, Rgb([128, 128, 128]));
        image.put_pixel(0, 0, Rgb([255, 0, 0]));
        image.put_pixel(3, 0, Rgb([0, 0, 255]));
        DynamicImage::ImageRgb8(image)
    }

    #[test]
    fn a_clockwise_turn_puts_the_top_left_corner_on_the_right() {
        let edit = PhotoEdit { quarter_turns: 1, ..PhotoEdit::default() };
        let turned = apply_edit(marked(), &edit).unwrap();
        assert_eq!(turned.dimensions(), (2, 4));
        assert_eq!(turned.get_pixel(1, 0).0[..3], [255, 0, 0]);
        assert_eq!(turned.get_pixel(1, 3).0[..3], [0, 0, 255]);
    }

    #[test]
    fn flips_apply_after_turning_and_the_crop_rounds_outward() {
        let flipped = apply_edit(marked(), &PhotoEdit { flip_horizontal: true, ..PhotoEdit::default() }).unwrap();
        assert_eq!(flipped.get_pixel(0, 0).0[..3], [0, 0, 255]);
        let cropped = apply_edit(marked(), &PhotoEdit { crop: [0.1, 0.0, 0.3, 0.5], ..PhotoEdit::default() }).unwrap();
        // 0.4–1.6 px wide rounds out to columns 0 and 1; half the height is one row.
        assert_eq!(cropped.dimensions(), (2, 1));
        assert_eq!(cropped.get_pixel(0, 0).0[..3], [255, 0, 0]);
    }

    #[test]
    fn crops_outside_the_photo_are_refused() {
        for crop in [[0.5, 0.0, 0.6, 1.0], [0.0, 0.0, 0.0, 1.0], [f64::NAN, 0.0, 1.0, 1.0]] {
            assert!(apply_edit(marked(), &PhotoEdit { crop, ..PhotoEdit::default() }).is_err());
        }
    }

    #[test]
    fn jpeg_copies_keep_the_camera_and_drop_the_orientation() {
        use exif::{experimental::Writer, Field, In, Tag, Value};
        let make = Field { tag: Tag::Make, ifd_num: In::PRIMARY, value: Value::Ascii(vec![b"Canon".to_vec()]) };
        let orientation = Field { tag: Tag::Orientation, ifd_num: In::PRIMARY, value: Value::Short(vec![6]) };
        let mut writer = Writer::new();
        writer.push_field(&make);
        writer.push_field(&orientation);
        let mut tiff = Cursor::new(Vec::new());
        writer.write(&mut tiff, false).unwrap();
        let mut plain = Vec::new();
        image::codecs::jpeg::JpegEncoder::new(&mut plain).encode_image(&marked().to_rgb8()).unwrap();
        let source = insert_app1(&plain, &tiff.into_inner());
        let out = export_edit(&source, &PhotoEdit::default(), ExportFormat::Jpeg).unwrap();
        // Orientation 6 was applied to the pixels, so the copy is upright and tall.
        assert_eq!(image::load_from_memory(&out).unwrap().dimensions(), (2, 4));
        let copied = exif::Reader::new().read_from_container(&mut Cursor::new(&out)).unwrap();
        assert!(copied.get_field(Tag::Make, In::PRIMARY).is_some());
        assert!(copied.get_field(Tag::Orientation, In::PRIMARY).is_none());
    }

    #[test]
    fn exports_decode_in_their_format() {
        let mut png = Vec::new();
        marked().write_to(&mut Cursor::new(&mut png), image::ImageFormat::Png).unwrap();
        let edit = PhotoEdit { quarter_turns: 3, ..PhotoEdit::default() };
        for format in [ExportFormat::Jpeg, ExportFormat::Png, ExportFormat::Tiff] {
            let out = export_edit(&png, &edit, format).unwrap();
            let decoded = image::load_from_memory(&out).unwrap();
            assert_eq!(decoded.dimensions(), (2, 4), "{format:?}");
        }
    }
}
