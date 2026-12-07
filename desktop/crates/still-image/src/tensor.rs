//! RGB tensors for the bird detector and encoder.
//!
//! The detector sees the upright photo stretched to 640×640 with a bilinear
//! filter. The encoder sees a bicubic short-side scale and a center crop to
//! 224×224. Values stay in 0–255; the ONNX graph divides by 255.

use image::imageops::FilterType;
use image::RgbImage;

pub const DETECTOR_EDGE: u32 = 640;
pub const ENCODER_EDGE: u32 = 224;

pub fn detector_tensor(image: &RgbImage) -> Vec<f32> {
    let stretched = image::imageops::resize(image, DETECTOR_EDGE, DETECTOR_EDGE, FilterType::Triangle);
    nchw(&stretched)
}

pub fn encoder_tensor(image: &RgbImage) -> Vec<f32> {
    nchw(&center_square(image, ENCODER_EDGE))
}

pub fn crop_rgb(image: &RgbImage, x: u32, y: u32, width: u32, height: u32) -> Option<RgbImage> {
    if width == 0
        || height == 0
        || x.saturating_add(width) > image.width()
        || y.saturating_add(height) > image.height()
    {
        return None;
    }
    Some(image::imageops::crop_imm(image, x, y, width, height).to_image())
}

fn center_square(image: &RgbImage, size: u32) -> RgbImage {
    let (width, height) = image.dimensions();
    let scale = (f64::from(size) / f64::from(width.max(1))).max(f64::from(size) / f64::from(height.max(1)));
    let resized_width = ((f64::from(width) * scale).round() as u32).max(size);
    let resized_height = ((f64::from(height) * scale).round() as u32).max(size);
    let resized = if resized_width == width && resized_height == height {
        image.clone()
    } else {
        image::imageops::resize(image, resized_width, resized_height, FilterType::CatmullRom)
    };
    let left = resized.width().saturating_sub(size) / 2;
    let top = resized.height().saturating_sub(size) / 2;
    let edge = size.min(resized.width()).min(resized.height());
    image::imageops::crop_imm(&resized, left, top, edge, edge).to_image()
}

fn nchw(image: &RgbImage) -> Vec<f32> {
    let plane = (image.width() as usize) * (image.height() as usize);
    let mut data = vec![0f32; plane * 3];
    for (index, pixel) in image.pixels().enumerate() {
        data[index] = f32::from(pixel[0]);
        data[plane + index] = f32::from(pixel[1]);
        data[plane * 2 + index] = f32::from(pixel[2]);
    }
    data
}
