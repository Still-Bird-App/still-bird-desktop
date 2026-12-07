//! Upright, unscaled source pixels. Only a bounded crop crosses the shell IPC.
use std::io::Cursor;

use image::{DynamicImage, GenericImageView};
use serde::Serialize;

use crate::edit::{MAX_EDIT_EDGE, MAX_EDIT_PIXELS};
use crate::{apply_orientation, check_pixels, flatten_on_white, identify_image, invalid,
    largest_embedded_jpeg, platform, read_orientation, ImageError, ImageKind};

const MAX_REGION_EDGE: u32 = 4096;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RegionSource {
    Original,
    EmbeddedPreview,
}

#[derive(Debug)]
pub struct RegionJpeg {
    pub jpeg: Vec<u8>,
    pub source: RegionSource,
    /// Actual upright decoded source, never the RAW sensor dimensions.
    pub source_width: u32,
    pub source_height: u32,
    /// Integer upright source pixel rectangle; width/height also describe the JPEG.
    pub pixel_rect: [u32; 4],
}

fn check_size(width: u32, height: u32) -> Result<(), ImageError> {
    check_pixels(width, height, MAX_EDIT_PIXELS)?;
    if width.max(height) > MAX_EDIT_EDGE {
        return Err(invalid("the image exceeds the detail decode edge limit"));
    }
    Ok(())
}

/// `region` is [x, y, width, height] in upright normalized coordinates.
/// With `viewport`, return that many source pixels around the region's center,
/// intersected with the photo. Without it, crop the region exactly (rounding out).
/// RAW classification must include the filename: NEF/ARW/DNG can look like TIFF.
/// No resize or RAW sensor development is performed.
pub fn region_jpeg(bytes: &[u8], raw: bool, region: [f64; 4], viewport: Option<[u32; 2]>) -> Result<RegionJpeg, ImageError> {
    let [x, y, w, h] = region;
    if !region.iter().all(|v| v.is_finite()) || x < 0.0 || y < 0.0 || x >= 1.0 || y >= 1.0 || w <= 0.0 || h <= 0.0
        || x + w > 1.0 || y + h > 1.0 {
        return Err(invalid("detail region must be a positive rectangle inside [0, 1]"));
    }
    if let Some(size) = viewport {
        if size.iter().any(|v| *v == 0 || *v > MAX_REGION_EDGE) {
            return Err(invalid("detail viewport must be between 1 and 4096 pixels per side"));
        }
    }
    let kind = identify_image(bytes);
    let raw = raw || kind == ImageKind::Raw;
    let (source, data) = if raw {
        (RegionSource::EmbeddedPreview, largest_embedded_jpeg(bytes)
            .ok_or_else(|| invalid("RAW has no usable embedded JPEG preview"))?)
    } else {
        (RegionSource::Original, bytes)
    };
    let image = if !raw && kind == ImageKind::Heic {
        let (width, height) = platform::dimensions(data)
            .ok_or(ImageError::NeedsPlatformDecoder { kind })?;
        check_size(width, height)?;
        let decoded = platform::decode(data, MAX_EDIT_EDGE)
            .ok_or(ImageError::NeedsPlatformDecoder { kind })?;
        let mut image = DynamicImage::ImageRgb8(decoded.image);
        if !decoded.oriented {
            image = apply_orientation(image, read_orientation(data).unwrap_or(1));
        }
        // A codec that returned a reduced preview cannot claim original pixels.
        if u64::from(image.width()) * u64::from(image.height()) != u64::from(width) * u64::from(height) {
            return Err(invalid("the platform decoder did not return original-resolution pixels"));
        }
        image
    } else {
        let reader = || image::ImageReader::new(Cursor::new(data)).with_guessed_format().map_err(invalid);
        let (width, height) = reader()?.into_dimensions().map_err(invalid)?;
        check_size(width, height)?;
        let mut decoder = reader()?;
        let mut limits = image::Limits::default();
        limits.max_image_width = Some(MAX_EDIT_EDGE);
        limits.max_image_height = Some(MAX_EDIT_EDGE);
        limits.max_alloc = Some(MAX_EDIT_PIXELS * 8);
        decoder.limits(limits);
        let image = decoder.decode().map_err(invalid)?;
        apply_orientation(image, read_orientation(bytes).or_else(|| read_orientation(data)).unwrap_or(1))
    };
    let (width, height) = image.dimensions();
    check_size(width, height)?;
    let rect = if let Some([vw, vh]) = viewport {
        let cx = ((x + w / 2.0) * f64::from(width)).floor() as i64;
        let cy = ((y + h / 2.0) * f64::from(height)).floor() as i64;
        let left = cx - i64::from(vw / 2);
        let top = cy - i64::from(vh / 2);
        [left.max(0) as u32, top.max(0) as u32,
         (left + i64::from(vw)).min(i64::from(width)) as u32,
         (top + i64::from(vh)).min(i64::from(height)) as u32]
    } else {
        [(x * f64::from(width)).floor() as u32, (y * f64::from(height)).floor() as u32,
         ((x + w) * f64::from(width)).ceil().min(f64::from(width)) as u32,
         ((y + h) * f64::from(height)).ceil().min(f64::from(height)) as u32]
    };
    let [left, top, right, bottom] = rect;
    let (cw, ch) = (right - left, bottom - top);
    if cw == 0 || ch == 0 || cw.max(ch) > MAX_REGION_EDGE {
        return Err(invalid("detail crop must be between 1 and 4096 pixels per side; request a smaller region"));
    }
    let crop = flatten_on_white(&image.crop_imm(left, top, cw, ch));
    let mut jpeg = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 95)
        .encode_image(&crop).map_err(invalid)?;
    Ok(RegionJpeg { jpeg, source, source_width: width, source_height: height,
        pixel_rect: [left, top, cw, ch] })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::with_exif_orientation;
    use image::{Rgb, RgbImage};

    fn marked_jpeg() -> Vec<u8> {
        let image = RgbImage::from_fn(120, 80, |x, y| Rgb(match (x < 60, y < 40) {
            (true, true) => [240, 20, 20], (false, true) => [20, 220, 20],
            (true, false) => [20, 20, 240], (false, false) => [230, 220, 20],
        }));
        let mut jpeg = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 100).encode_image(&image).unwrap();
        jpeg
    }

    #[test]
    fn all_eight_exif_orientations_crop_the_upright_bird_box() {
        // Expected upright top-left quadrant, derived independently from EXIF's
        // row/column directions. Non-square dimensions catch swapped axes.
        let colors = [[240,20,20], [20,220,20], [230,220,20], [20,20,240],
            [240,20,20], [20,20,240], [230,220,20], [20,220,20]];
        for orientation in 1..=8 {
            let jpeg = with_exif_orientation(&marked_jpeg(), orientation);
            let result = region_jpeg(&jpeg, false, [0.0, 0.0, 0.25, 0.25], None).unwrap();
            let (w, h) = if orientation >= 5 { (80, 120) } else { (120, 80) };
            assert_eq!((result.source_width, result.source_height), (w, h));
            assert_eq!(result.pixel_rect, [0, 0, w / 4, h / 4]);
            let crop = image::load_from_memory(&result.jpeg).unwrap().to_rgb8();
            let color = crop.get_pixel(crop.width() / 2, crop.height() / 2).0;
            for (actual, expected) in color.into_iter().zip(colors[orientation as usize - 1]) {
                assert!((i32::from(actual) - expected).abs() <= 5, "orientation {orientation}");
            }
        }
    }

    #[test]
    fn tiny_and_edge_regions_preserve_source_pixels_without_upscaling() {
        let jpeg = marked_jpeg();
        let tiny = region_jpeg(&jpeg, false, [0.999, 0.999, 0.001, 0.001], None).unwrap();
        assert_eq!(tiny.pixel_rect, [119, 79, 1, 1]);
        let large_viewport = region_jpeg(&jpeg, false, [0.0, 0.0, 1.0, 1.0], Some([2048, 2048])).unwrap();
        assert_eq!(large_viewport.pixel_rect, [0, 0, 120, 80]);
        assert_eq!(crate::jpeg_dimensions(&large_viewport.jpeg).unwrap(), (120, 80));
        let edge = region_jpeg(&jpeg, false, [0.0, 0.0, 0.1, 0.1], Some([40, 40])).unwrap();
        assert_eq!(edge.pixel_rect, [0, 0, 26, 24]);
        let middle = region_jpeg(&jpeg, false, [0.4, 0.4, 0.2, 0.2], Some([30, 20])).unwrap();
        assert_eq!(middle.pixel_rect, [45, 30, 30, 20]);
    }

    #[test]
    fn invalid_regions_and_oversized_requests_are_rejected() {
        for region in [[f64::NAN, 0.0, 0.5, 0.5], [0.0, 0.0, f64::INFINITY, 1.0],
            [-0.1, 0.0, 0.5, 0.5], [0.0, 0.0, 0.0, 0.5], [0.0, 0.0, -0.5, 0.5],
            [0.8, 0.0, 0.3, 0.5], [0.0, 0.8, 0.5, 0.3], [2.0, 0.0, 0.1, 0.1]] {
            assert!(region_jpeg(&[], false, region, None).unwrap_err().to_string().contains("region"));
        }
        for size in [[0, 40], [40, 0], [4097, 40]] {
            assert!(region_jpeg(&[], false, [0.0, 0.0, 1.0, 1.0], Some(size)).is_err());
        }
        assert!(check_size(16385, 1).is_err());
        assert!(check_size(12000, 11000).is_err());
        assert!(check_size(10000, 6000).is_ok());
        let mut png = Cursor::new(Vec::new());
        RgbImage::new(4097, 1).write_to(&mut png, image::ImageFormat::Png).unwrap();
        assert!(region_jpeg(png.get_ref(), false, [0.0, 0.0, 1.0, 1.0], None).is_err());
        assert!(region_jpeg(png.get_ref(), false, [0.0, 0.0, 0.1, 1.0], None).is_ok());
    }

    #[test]
    fn raw_uses_largest_embedded_preview_and_its_actual_upright_dimensions() {
        let large = with_exif_orientation(&marked_jpeg(), 6);
        let mut small = Vec::new();
        image::codecs::jpeg::JpegEncoder::new(&mut small).encode_image(&RgbImage::new(8, 8)).unwrap();
        // TIFF-like RAW classification comes from the extension, not the magic.
        let mut raw = b"II*\0\x08\0\0\0padding".to_vec();
        raw.extend(small);
        raw.extend(large);
        let result = region_jpeg(&raw, true, [0.0, 0.0, 1.0, 1.0], Some([2048, 2048])).unwrap();
        assert_eq!(result.source, RegionSource::EmbeddedPreview);
        assert_eq!((result.source_width, result.source_height), (80, 120));
        assert_eq!(result.pixel_rect, [0, 0, 80, 120]);
        let original = region_jpeg(&marked_jpeg(), false, [0.0, 0.0, 1.0, 1.0], None).unwrap();
        assert_eq!(original.source, RegionSource::Original);
        assert!(region_jpeg(b"II*\0 no preview", true, [0.0, 0.0, 1.0, 1.0], None)
            .unwrap_err().to_string().contains("RAW has no usable embedded JPEG preview"));
    }

    #[test]
    fn raw_container_orientation_takes_precedence_over_preview_exif() {
        let oriented = with_exif_orientation(&marked_jpeg(), 8);
        // Extract the TIFF IFD from the APP1 segment for a valid RAW container.
        let mut raw = oriented[12..38].to_vec();
        raw.extend(with_exif_orientation(&marked_jpeg(), 1));
        let result = region_jpeg(&raw, true, [0.0, 0.0, 0.25, 0.25], None).unwrap();
        assert_eq!((result.source_width, result.source_height), (80, 120));
        let color = image::load_from_memory(&result.jpeg).unwrap().to_rgb8().get_pixel(10, 10).0;
        assert!(color[1] > 200 && color[0] < 30 && color[2] < 30);
    }
}
