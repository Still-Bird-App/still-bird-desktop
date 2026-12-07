//! Bird-box geometry shared with the stage 0 ONNX check.
//!
//! RT-DETR boxes are normalized center, width, and height. A box is kept when
//! its score is at least 0.5 and the visible rectangle is at least one pixel.
//! The encoder crop is that rectangle padded by 15% of its long side and made
//! square, then rounded the way `CGRect.integral` does.

use crate::identification::NormalizedBox;

pub const DETECTION_MINIMUM: f32 = 0.5;
pub const CROP_MARGIN: f64 = 0.15;
pub const IDENTIFY_LONG_EDGE: u32 = 2048;
pub const QUALITY_LONG_EDGE: u32 = 4096;

#[derive(Debug, Clone, PartialEq)]
pub struct DetectedBird {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub normalized: NormalizedBox,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Detection {
    pub score: f32,
    pub bird: Option<DetectedBird>,
}

pub fn detection_from_outputs(scores: &[f32], boxes: &[f32], width: u32, height: u32) -> Result<Detection, &'static str> {
    if width == 0 || height == 0 || scores.is_empty() || boxes.len() != scores.len() * 4 {
        return Err("the bird detector returned an unexpected shape");
    }
    let mut best = 0usize;
    let mut best_score = f32::NEG_INFINITY;
    for (index, score) in scores.iter().copied().enumerate() {
        if score.is_finite() && score > best_score {
            best = index;
            best_score = score;
        }
    }
    if !best_score.is_finite() {
        return Ok(Detection { score: 0.0, bird: None });
    }
    let values = &boxes[best * 4..best * 4 + 4];
    Ok(Detection {
        score: best_score,
        bird: bird_box(best_score, values, width, height),
    })
}

pub fn padded_square(bird: &DetectedBird, width: u32, height: u32) -> Option<(u32, u32, u32, u32)> {
    let width_f = f64::from(width);
    let height_f = f64::from(height);
    let side = (bird.width.max(bird.height) * (1.0 + 2.0 * CROP_MARGIN)).min(width_f.max(height_f));
    if !side.is_finite() || side < 1.0 {
        return None;
    }
    let left = (bird.x + bird.width / 2.0 - side / 2.0).clamp(0.0, (width_f - side).max(0.0));
    let top = (bird.y + bird.height / 2.0 - side / 2.0).clamp(0.0, (height_f - side).max(0.0));
    let right = left + side;
    let bottom = top + side;
    let ileft = left.floor().max(0.0) as u32;
    let itop = top.floor().max(0.0) as u32;
    let iright = (right.ceil().min(width_f) as u32).min(width);
    let ibottom = (bottom.ceil().min(height_f) as u32).min(height);
    let crop_width = iright.saturating_sub(ileft);
    let crop_height = ibottom.saturating_sub(itop);
    if crop_width < 1 || crop_height < 1 {
        return None;
    }
    Some((ileft, itop, crop_width, crop_height))
}

/// Integral crop of a normalized box. Quality measurement needs at least 3 pixels.
pub fn quality_crop(bird_box: &NormalizedBox, width: u32, height: u32) -> Option<(u32, u32, u32, u32)> {
    if width == 0 || height == 0 {
        return None;
    }
    let x0 = bird_box.x * f64::from(width);
    let y0 = bird_box.y * f64::from(height);
    let x1 = (bird_box.x + bird_box.width) * f64::from(width);
    let y1 = (bird_box.y + bird_box.height) * f64::from(height);
    if ![x0, y0, x1, y1].iter().all(|value| value.is_finite()) {
        return None;
    }
    let left = x0.floor().max(0.0) as u32;
    let top = y0.floor().max(0.0) as u32;
    let right = (x1.ceil().min(f64::from(width)) as u32).min(width);
    let bottom = (y1.ceil().min(f64::from(height)) as u32).min(height);
    let crop_width = right.saturating_sub(left);
    let crop_height = bottom.saturating_sub(top);
    if crop_width < 3 || crop_height < 3 {
        return None;
    }
    Some((left, top, crop_width, crop_height))
}

pub fn unit_embedding(values: &[f32]) -> Result<Vec<f32>, &'static str> {
    if values.is_empty() || values.iter().any(|value| !value.is_finite()) {
        return Err("the bird encoder returned an unexpected embedding");
    }
    let length = values.iter().map(|value| f64::from(*value) * f64::from(*value)).sum::<f64>().sqrt();
    if !length.is_finite() || length == 0.0 {
        return Err("the bird encoder returned an unexpected embedding");
    }
    Ok(values.iter().map(|value| (f64::from(*value) / length) as f32).collect())
}

fn bird_box(score: f32, values: &[f32], width: u32, height: u32) -> Option<DetectedBird> {
    if score < DETECTION_MINIMUM {
        return None;
    }
    let (cx, cy, box_width, box_height) = (
        f64::from(values[0]),
        f64::from(values[1]),
        f64::from(values[2]),
        f64::from(values[3]),
    );
    if ![cx, cy, box_width, box_height].iter().all(|value| value.is_finite()) {
        return None;
    }
    let width_f = f64::from(width);
    let height_f = f64::from(height);
    let x = (cx - box_width / 2.0) * width_f;
    let y = (cy - box_height / 2.0) * height_f;
    let rect_width = box_width * width_f;
    let rect_height = box_height * height_f;
    let x0 = x.max(0.0);
    let y0 = y.max(0.0);
    let x1 = (x + rect_width).min(width_f);
    let y1 = (y + rect_height).min(height_f);
    if x1 - x0 < 1.0 || y1 - y0 < 1.0 {
        return None;
    }
    let mut normalized = NormalizedBox {
        x: (x0 / width_f).clamp(0.0, 1.0),
        y: (y0 / height_f).clamp(0.0, 1.0),
        width: ((x1 - x0) / width_f).clamp(0.0, 1.0),
        height: ((y1 - y0) / height_f).clamp(0.0, 1.0),
    };
    if normalized.x + normalized.width > 1.0 {
        normalized.width = 1.0 - normalized.x;
    }
    if normalized.y + normalized.height > 1.0 {
        normalized.height = 1.0 - normalized.y;
    }
    if normalized.width <= 0.0 || normalized.height <= 0.0 {
        return None;
    }
    Some(DetectedBird {
        x: x0,
        y: y0,
        width: x1 - x0,
        height: y1 - y0,
        normalized,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_the_highest_finite_box_and_pads_it_to_an_integral_square() {
        let scores = [0.2, f32::NAN, 0.8];
        let boxes = [0.0, 0.0, 0.1, 0.1, 0.0, 0.0, 0.1, 0.1, 0.5, 0.5, 0.2, 0.4];
        let detection = detection_from_outputs(&scores, &boxes, 100, 50).unwrap();
        assert!((detection.score - 0.8).abs() < 1e-6);
        let bird = detection.bird.unwrap();
        assert!((bird.x - 40.0).abs() < 1e-6);
        assert!((bird.y - 15.0).abs() < 1e-6);
        assert!((bird.width - 20.0).abs() < 1e-6);
        assert!((bird.height - 20.0).abs() < 1e-6);
        assert!((bird.normalized.x - 0.4).abs() < 1e-6);
        assert!((bird.normalized.y - 0.3).abs() < 1e-6);

        let wide = DetectedBird {
            x: 100.0,
            y: 100.0,
            width: 200.0,
            height: 100.0,
            normalized: bird.normalized.clone(),
        };
        assert_eq!(padded_square(&wide, 1000, 800), Some((70, 20, 260, 260)));
    }

    #[test]
    fn drops_a_detection_below_the_minimum() {
        let detection = detection_from_outputs(&[0.49], &[0.5, 0.5, 0.2, 0.2], 100, 100).unwrap();
        assert!(detection.bird.is_none());
        assert!((detection.score - 0.49).abs() < 1e-6);
    }

    #[test]
    fn rejects_a_mismatched_detector_shape() {
        assert!(detection_from_outputs(&[0.9], &[0.1, 0.2, 0.3], 10, 10).is_err());
    }
}
