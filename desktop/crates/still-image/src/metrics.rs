//! Sharpness and exposure measurements used by the bird-quality score.
//!
//! The reduction matches `ImageAnalysis.measure`: keep the aspect ratio, fit the
//! long side in 320 pixels, then take the Laplacian variance and the share of
//! near-black and near-white pixels. Core Graphics resamples the gray image;
//! this uses a Catmull-Rom resize and Rec.601 luma, so a score can differ
//! slightly from the Mac app while the formula stays the same.

use image::imageops::FilterType;
use image::{DynamicImage, RgbImage};

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ImageMetrics {
    pub focus: f64,
    pub brightness: f64,
    pub dark_fraction: f64,
    pub bright_fraction: f64,
}

pub fn measure_rgb(image: &RgbImage) -> ImageMetrics {
    let (width, height) = image.dimensions();
    if width == 0 || height == 0 {
        return ImageMetrics {
            focus: 0.0,
            brightness: 0.0,
            dark_fraction: 0.0,
            bright_fraction: 0.0,
        };
    }
    let scale = (320.0 / f64::from(width.max(height))).min(1.0);
    let fitted_width = (f64::from(width) * scale) as u32;
    let fitted_height = (f64::from(height) * scale) as u32;
    let fitted_width = fitted_width.max(3);
    let fitted_height = fitted_height.max(3);
    let resized = if fitted_width == width && fitted_height == height {
        image.clone()
    } else {
        image::imageops::resize(image, fitted_width, fitted_height, FilterType::CatmullRom)
    };
    let gray = DynamicImage::ImageRgb8(resized).into_luma8();
    metrics_from_luma(gray.as_raw(), gray.width() as usize, gray.height() as usize)
}

pub fn metrics_from_luma(pixels: &[u8], width: usize, height: usize) -> ImageMetrics {
    let count = pixels.len();
    if count == 0 || width == 0 || height == 0 || width * height != count {
        return ImageMetrics {
            focus: 0.0,
            brightness: 0.0,
            dark_fraction: 0.0,
            bright_fraction: 0.0,
        };
    }
    let count_f = count as f64;
    let mut sum = 0.0;
    let mut dark = 0.0;
    let mut bright = 0.0;
    for pixel in pixels {
        let value = f64::from(*pixel);
        sum += value;
        if *pixel < 22 {
            dark += 1.0;
        } else if *pixel > 243 {
            bright += 1.0;
        }
    }
    let mean = sum / count_f;
    let mut edge_sum = 0.0;
    let mut edge_squared = 0.0;
    let mut edge_count = 0.0;
    if width >= 3 && height >= 3 {
        for y in 1..(height - 1) {
            for x in 1..(width - 1) {
                let index = y * width + x;
                let laplacian = f64::from(i32::from(pixels[index - 1])
                    + i32::from(pixels[index + 1])
                    + i32::from(pixels[index - width])
                    + i32::from(pixels[index + width])
                    - 4 * i32::from(pixels[index]));
                edge_sum += laplacian;
                edge_squared += laplacian * laplacian;
                edge_count += 1.0;
            }
        }
    }
    let focus = if edge_count == 0.0 {
        0.0
    } else {
        (edge_squared / edge_count - (edge_sum / edge_count).powi(2)).max(0.0)
    };
    ImageMetrics {
        focus,
        brightness: mean / 255.0,
        dark_fraction: dark / count_f,
        bright_fraction: bright / count_f,
    }
}
