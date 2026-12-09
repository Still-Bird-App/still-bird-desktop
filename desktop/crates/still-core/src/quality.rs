//! Technical quality and the recommendation gate from `BirdPhotoQualityAnalyzer`.
//!
//! The score is `0.65 * sharpness + 0.25 * exposure + 0.10 * subject size`,
//! minus 8 when the photo has no bird box. A recommendation needs a bird box
//! and all four gates: total 90, sharpness 90, exposure 85, and subject size 70.
//! Burst grouping is separate and is not applied here.

use serde::Serialize;
use still_image::ImageMetrics;

use crate::browse::ScannedPhoto;
use crate::error::LibraryError;
use crate::identification::{encode_box, parse_box, stamp_matches, NormalizedBox};
use crate::pathutil::standardized_review_path;

pub const MINIMUM_RECOMMENDATION_SCORE: i32 = 90;
pub const MINIMUM_RECOMMENDATION_FOCUS: i32 = 90;
pub const MINIMUM_RECOMMENDATION_EXPOSURE: i32 = 85;
pub const MINIMUM_RECOMMENDATION_SUBJECT_SIZE: i32 = 70;
/// Detector-only cache entries have no regional species result yet.
pub const DETECTION_RESULT_ID: &str = "still-detection-v1";

pub const QUALITY_VERSION: i64 = 1;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PhotoQuality {
    pub score: i32,
    pub focus_score: i32,
    pub exposure_score: i32,
    pub subject_size_score: i32,
    pub uses_bird_crop: bool,
}

impl PhotoQuality {
    pub fn is_recommended(&self) -> bool {
        self.uses_bird_crop
            && self.score >= MINIMUM_RECOMMENDATION_SCORE
            && self.focus_score >= MINIMUM_RECOMMENDATION_FOCUS
            && self.exposure_score >= MINIMUM_RECOMMENDATION_EXPOSURE
            && self.subject_size_score >= MINIMUM_RECOMMENDATION_SUBJECT_SIZE
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct QualityRecord {
    pub path: String,
    pub bytes: i64,
    pub modified_at: f64,
    pub analysis_version: i64,
    pub bird_box: Option<NormalizedBox>,
    pub score: i32,
    pub focus_score: i32,
    pub exposure_score: i32,
    pub subject_size_score: i32,
    pub uses_bird_crop: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InsightCandidate {
    pub code: String,
    pub label: String,
    pub scientific_name: String,
    pub probability: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BirdInsight {
    pub path: String,
    pub label: String,
    pub level: String,
    pub confidence: f64,
    pub detector_score: f64,
    pub quality_score: Option<i32>,
    pub focus_score: Option<i32>,
    pub exposure_score: Option<i32>,
    pub subject_size_score: Option<i32>,
    pub recommended: bool,
    pub recommended_delete: bool,
    pub delete_reasons: Vec<String>,
    pub species_code: Option<String>,
    pub scientific_name: Option<String>,
    pub candidates: Vec<InsightCandidate>,
    /// The bird's box in the upright photo as `[x, y, width, height]` fractions, top-left origin.
    pub bird_box: Option<[f64; 4]>,
    /// A person chose this species.
    pub manual: bool,
    pub species_analyzed: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct StoredBird {
    pub identification: crate::identification::BirdIdentificationRecord,
    pub quality: Option<QualityRecord>,
}

pub fn quality_from_metrics(metrics: &ImageMetrics, source_width: u32, source_height: u32, bird_box: Option<&NormalizedBox>) -> PhotoQuality {
    let focus_score = focus_score(metrics.focus);
    let exposure_score = exposure_score(metrics.brightness, metrics.dark_fraction, metrics.bright_fraction);
    let (subject_size_score, uses_bird_crop) = match bird_box {
        Some(bird_box) => (subject_size_score(source_width, source_height, bird_box), true),
        None => (0, false),
    };
    let mut combined = 0.65 * f64::from(focus_score) + 0.25 * f64::from(exposure_score) + 0.10 * f64::from(subject_size_score);
    if bird_box.is_none() {
        combined -= 8.0;
    }
    PhotoQuality {
        score: bounded_score(combined),
        focus_score,
        exposure_score,
        subject_size_score,
        uses_bird_crop,
    }
}

pub fn focus_score(focus: f64) -> i32 {
    bounded_score(100.0 * (focus - 3.0).max(0.0).ln_1p() / 1500.0_f64.ln_1p())
}

pub fn exposure_score(brightness: f64, dark_fraction: f64, bright_fraction: f64) -> i32 {
    let clipping = (dark_fraction + bright_fraction).min(1.0);
    let mean_penalty = (0.12 - brightness).max(0.0) / 0.12 + (brightness - 0.88).max(0.0) / 0.12;
    bounded_score(100.0 * (1.0 - (clipping * 1.15).min(1.0)) * (1.0 - mean_penalty.min(1.0)))
}

pub fn subject_size_score(source_width: u32, source_height: u32, bird_box: &NormalizedBox) -> i32 {
    let short_side = (f64::from(source_width) * bird_box.width).min(f64::from(source_height) * bird_box.height);
    bounded_score(100.0 * (short_side.max(1.0) / 80.0).ln() / (1200.0_f64 / 80.0).ln())
}

pub fn bounded_score(value: f64) -> i32 {
    if !value.is_finite() {
        return 0;
    }
    value.clamp(0.0, 100.0).round() as i32
}

pub fn insight_for_file(stored: &StoredBird, bytes: u64, modified_unix_ms: u64) -> Option<BirdInsight> {
    let identification = &stored.identification;
    if !stamp_matches(identification.bytes, identification.modified_at, bytes, modified_unix_ms) {
        return None;
    }
    let quality = stored.quality.as_ref().filter(|quality| {
        stamp_matches(quality.bytes, quality.modified_at, bytes, modified_unix_ms)
            && quality.bird_box == identification.bird_box
            && quality.uses_bird_crop == identification.bird_box.is_some()
            && quality.analysis_version == QUALITY_VERSION
    });
    let measured = quality.map(|quality| PhotoQuality {
        score: quality.score,
        focus_score: quality.focus_score,
        exposure_score: quality.exposure_score,
        subject_size_score: quality.subject_size_score,
        uses_bird_crop: quality.uses_bird_crop,
    });
    let recommended = measured.as_ref().is_some_and(PhotoQuality::is_recommended) && identification.level != "noBird";
    let mut delete_reasons = Vec::new();
    if let Some(quality) = measured.as_ref().filter(|_| !recommended) {
        if identification.level == "noBird" && !identification.is_manual() {
            delete_reasons.push("noBird".into());
        }
        if quality.focus_score < 50 {
            delete_reasons.push("blurry".into());
        }
        if quality.exposure_score < 40 {
            delete_reasons.push("poorExposure".into());
        }
        if quality.score < 50 {
            delete_reasons.push("lowQuality".into());
        }
    }
    Some(BirdInsight {
        path: identification.path.clone(),
        label: identification.label.clone(),
        level: identification.level.clone(),
        confidence: identification.confidence,
        detector_score: identification.detector_score,
        quality_score: measured.as_ref().map(|quality| quality.score),
        focus_score: measured.as_ref().map(|quality| quality.focus_score),
        exposure_score: measured.as_ref().map(|quality| quality.exposure_score),
        subject_size_score: measured.as_ref().map(|quality| quality.subject_size_score),
        recommended,
        recommended_delete: !delete_reasons.is_empty(),
        delete_reasons,
        species_code: identification.species_code.clone(),
        scientific_name: identification.selected_species.as_ref().map(|species| species.scientific_name.clone()),
        bird_box: identification.bird_box.as_ref().map(|bird_box| [bird_box.x, bird_box.y, bird_box.width, bird_box.height]),
        manual: identification.is_manual(),
        species_analyzed: identification.is_manual() || identification.result_id != DETECTION_RESULT_ID,
        candidates: identification
            .candidates
            .iter()
            .take(3)
            .map(|candidate| InsightCandidate {
                code: candidate.code.clone(),
                label: String::new(),
                scientific_name: String::new(),
                probability: candidate.probability,
            })
            .collect(),
    })
}

/// Fill scientific names from the regional species list. Unknown codes stay blank.
pub fn annotate_insight(insight: &mut BirdInsight, species: &[crate::ranking::BirdSpecies]) {
    annotate_insights(std::slice::from_mut(insight), species);
}

/// `annotate_insight` for many results, reading the species list once.
pub fn annotate_insights(insights: &mut [BirdInsight], species: &[crate::ranking::BirdSpecies]) {
    let mut by_code = std::collections::HashMap::with_capacity(species.len());
    for bird in species {
        by_code.entry(bird.code.as_str()).or_insert(bird);
    }
    for insight in insights {
        if let Some(code) = insight.species_code.as_deref() {
            if let Some(bird) = by_code.get(code) {
                insight.scientific_name = Some(bird.scientific_name.clone());
            }
        }
        for candidate in &mut insight.candidates {
            if let Some(bird) = by_code.get(candidate.code.as_str()) {
                candidate.label = bird.common_name.clone();
                candidate.scientific_name = bird.scientific_name.clone();
            }
        }
    }
}

pub fn insights_for_photos(photos: &[ScannedPhoto], stored: &[StoredBird]) -> Vec<BirdInsight> {
    let mut insights = Vec::new();
    for photo in photos {
        let Some(key) = crate::scanned_review_path(&photo.path) else {
            continue;
        };
        let Some(record) = stored.iter().find(|item| item.identification.path == key) else {
            continue;
        };
        let Some(mut insight) = insight_for_file(record, photo.bytes, photo.modified_unix_ms) else {
            continue;
        };
        insight.path = photo.path.clone();
        insights.push(insight);
    }
    insights
}

pub fn encode_quality(record: &QualityRecord) -> Result<Vec<u8>, LibraryError> {
    let mut value = serde_json::Map::new();
    value.insert("path".to_string(), serde_json::Value::String(record.path.clone()));
    value.insert("bytes".to_string(), serde_json::json!(record.bytes));
    value.insert("modifiedAt".to_string(), serde_json::json!(record.modified_at));
    value.insert("analysisVersion".to_string(), serde_json::json!(record.analysis_version));
    if let Some(bird_box) = &record.bird_box {
        value.insert("birdBox".to_string(), encode_box(bird_box));
    }
    value.insert("score".to_string(), serde_json::json!(record.score));
    value.insert("focusScore".to_string(), serde_json::json!(record.focus_score));
    value.insert("exposureScore".to_string(), serde_json::json!(record.exposure_score));
    value.insert("subjectSizeScore".to_string(), serde_json::json!(record.subject_size_score));
    value.insert("usesBirdCrop".to_string(), serde_json::Value::Bool(record.uses_bird_crop));
    serde_json::to_vec(&value).map_err(|error| LibraryError::InvalidQuality(error.to_string()))
}

pub fn parse_quality(payload: &[u8], path: &str) -> Result<QualityRecord, LibraryError> {
    let value: serde_json::Value = serde_json::from_slice(payload).map_err(|error| LibraryError::InvalidQuality(error.to_string()))?;
    let object = value.as_object().ok_or_else(|| LibraryError::InvalidQuality("the quality record is not an object".into()))?;
    let raw_path = object
        .get("path")
        .and_then(|value| value.as_str())
        .ok_or_else(|| LibraryError::InvalidQuality("the path is missing".into()))?;
    if raw_path != path {
        return Err(LibraryError::InvalidQuality("the path does not match the row".into()));
    }
    let Some(canonical) = standardized_review_path(path) else {
        return Err(LibraryError::InvalidQuality("the path is not absolute".into()));
    };
    if canonical != path {
        return Err(LibraryError::InvalidQuality("the path is not absolute".into()));
    }
    let bytes = json_i64(object, "bytes").ok_or_else(|| LibraryError::InvalidQuality("the byte count is invalid".into()))?;
    let modified_at = object
        .get("modifiedAt")
        .and_then(|value| value.as_f64())
        .ok_or_else(|| LibraryError::InvalidQuality("the modification time is invalid".into()))?;
    let analysis_version = json_i64(object, "analysisVersion")
        .ok_or_else(|| LibraryError::InvalidQuality("the analysis version is invalid".into()))?;
    let score = json_score(object, "score")?;
    let focus_score = json_score(object, "focusScore")?;
    let exposure_score = json_score(object, "exposureScore")?;
    let subject_size_score = json_score(object, "subjectSizeScore")?;
    let uses_bird_crop = object
        .get("usesBirdCrop")
        .and_then(|value| value.as_bool())
        .ok_or_else(|| LibraryError::InvalidQuality("the crop flag is invalid".into()))?;
    let bird_box = match object.get("birdBox") {
        None | Some(serde_json::Value::Null) => None,
        Some(value) => Some(parse_box(value).map_err(|error| LibraryError::InvalidQuality(error))?),
    };
    if bytes <= 0 || !modified_at.is_finite() || analysis_version != QUALITY_VERSION {
        return Err(LibraryError::InvalidQuality("the identity fields are invalid".into()));
    }
    if uses_bird_crop != bird_box.is_some() || (!uses_bird_crop && subject_size_score != 0) {
        return Err(LibraryError::InvalidQuality("the bird crop does not match the score".into()));
    }
    Ok(QualityRecord {
        path: path.to_string(),
        bytes,
        modified_at,
        analysis_version,
        bird_box,
        score,
        focus_score,
        exposure_score,
        subject_size_score,
        uses_bird_crop,
    })
}

fn json_score(object: &serde_json::Map<String, serde_json::Value>, key: &str) -> Result<i32, LibraryError> {
    let score = json_i64(object, key).ok_or_else(|| LibraryError::InvalidQuality(format!("the {key} score is invalid")))?;
    if !(0..=100).contains(&score) {
        return Err(LibraryError::InvalidQuality(format!("the {key} score is outside 0–100")));
    }
    i32::try_from(score).map_err(|_| LibraryError::InvalidQuality(format!("the {key} score is invalid")))
}

fn json_i64(object: &serde_json::Map<String, serde_json::Value>, key: &str) -> Option<i64> {
    let value = object.get(key)?;
    value.as_i64().or_else(|| {
        let number = value.as_f64()?;
        if (number - number.round()).abs() < 1e-6 {
            Some(number.round() as i64)
        } else {
            None
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::identification::apple_seconds;

    fn full_box() -> NormalizedBox {
        NormalizedBox {
            x: 0.0,
            y: 0.0,
            width: 1.0,
            height: 1.0,
        }
    }

    #[test]
    fn recommendation_gates_match_the_mac_thresholds() {
        let metrics = ImageMetrics {
            focus: 1500.0,
            brightness: 0.5,
            dark_fraction: 0.0,
            bright_fraction: 0.0,
        };
        let sharp = quality_from_metrics(&metrics, 1200, 1200, Some(&full_box()));
        assert_eq!(sharp.focus_score, 100);
        assert_eq!(sharp.exposure_score, 100);
        assert_eq!(sharp.subject_size_score, 100);
        assert_eq!(sharp.score, 100);
        assert!(sharp.is_recommended());

        let small = quality_from_metrics(&metrics, 80, 80, Some(&full_box()));
        assert_eq!(small.subject_size_score, 0);
        assert!(!small.is_recommended());

        let unboxed = quality_from_metrics(&metrics, 4800, 3600, None);
        assert!(!unboxed.uses_bird_crop);
        assert_eq!(unboxed.subject_size_score, 0);
        assert_eq!(unboxed.score, 82);
        assert!(!unboxed.is_recommended());

        let dark = quality_from_metrics(
            &ImageMetrics {
                focus: 1500.0,
                brightness: 0.0,
                dark_fraction: 1.0,
                bright_fraction: 0.0,
            },
            4800,
            3600,
            Some(&full_box()),
        );
        assert_eq!(dark.exposure_score, 0);
        assert!(!dark.is_recommended());
    }

    #[test]
    fn deletion_reasons_from_version_one_cache_require_current_measurements() {
        use crate::identification::parse_bird_identification;

        let path = "/photos/a.jpg";
        let identification = parse_bird_identification(br#"{
            "path":"/photos/a.jpg","bytes":1200,"modifiedAt":0,"resultID":"detector",
            "level":"noBird","label":"No bird","confidence":0,"detectorScore":0
        }"#, path).unwrap();
        let quality = parse_quality(br#"{
            "path":"/photos/a.jpg","bytes":1200,"modifiedAt":0,"analysisVersion":1,
            "score":49,"focusScore":49,"exposureScore":39,"subjectSizeScore":0,"usesBirdCrop":false
        }"#, path).unwrap();
        let mut stored = StoredBird { identification, quality: Some(quality) };
        let insight = |stored: &StoredBird| insight_for_file(stored, 1200, 978_307_200_000).unwrap();
        for (level, focus, exposure, score, reasons) in [
            ("noBird", 49, 39, 49, vec!["noBird", "blurry", "poorExposure", "lowQuality"]),
            ("noBird", 50, 40, 50, vec!["noBird"]),
            ("unknown", 49, 40, 50, vec!["blurry"]),
            ("unknown", 50, 39, 50, vec!["poorExposure"]),
            ("unknown", 50, 40, 49, vec!["lowQuality"]),
            ("unknown", 50, 40, 50, vec![]),
        ] {
            stored.identification.level = level.into();
            let quality = stored.quality.as_mut().unwrap();
            quality.focus_score = focus;
            quality.exposure_score = exposure;
            quality.score = score;
            let result = insight(&stored);
            assert!(!result.recommended);
            assert_eq!(result.recommended_delete, !reasons.is_empty());
            assert_eq!(result.delete_reasons, reasons);
        }
        stored.identification.level = "noBird".into();
        stored.identification.selected_species = Some(crate::ranking::BirdSpecies {
            code: "litegr".into(), common_name: "Little Egret".into(), scientific_name: "Egretta garzetta".into(),
            family: "Ardeidae".into(), family_name: "Herons".into(), report_rate: None,
        });
        assert!(insight(&stored).delete_reasons.is_empty());
        stored.identification.selected_species = None;
        stored.quality.as_mut().unwrap().bytes += 1;
        assert!(!insight(&stored).recommended_delete);
        stored.quality = None;
        assert!(insight(&stored).delete_reasons.is_empty());
    }

    #[test]
    fn a_quality_record_round_trips_through_the_swift_json_shape() {
        let record = QualityRecord {
            path: "/photos/a.jpg".into(),
            bytes: 1200,
            modified_at: apple_seconds(1_700_000_000_000),
            analysis_version: QUALITY_VERSION,
            bird_box: Some(full_box()),
            score: 92,
            focus_score: 95,
            exposure_score: 90,
            subject_size_score: 80,
            uses_bird_crop: true,
        };
        let parsed = parse_quality(&encode_quality(&record).unwrap(), &record.path).unwrap();
        assert_eq!(parsed, record);
    }
}
