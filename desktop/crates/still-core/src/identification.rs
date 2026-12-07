use serde::Deserialize;

use crate::error::LibraryError;
use crate::pathutil::standardized_review_path;
use crate::ranking::BirdSpecies;

/// Seconds between the Unix epoch and Apple's 2001-01-01 reference date.
pub const APPLE_REFERENCE_UNIX_SECONDS: f64 = 978_307_200.0;

/// `JSONEncoder`'s default date, in seconds since 2001-01-01.
pub fn apple_seconds(modified_unix_ms: u64) -> f64 {
    modified_unix_ms as f64 / 1000.0 - APPLE_REFERENCE_UNIX_SECONDS
}

/// A saved row still describes this file. Two seconds covers the Mac app's
/// reference-date double and a filesystem clock that is coarser than milliseconds.
pub fn stamp_matches(stored_bytes: i64, stored_modified: f64, bytes: u64, modified_unix_ms: u64) -> bool {
    let Ok(bytes) = i64::try_from(bytes) else {
        return false;
    };
    stored_bytes == bytes && stored_modified.is_finite() && (stored_modified - apple_seconds(modified_unix_ms)).abs() < 2.0
}

#[derive(Debug, Clone, PartialEq)]
pub struct BirdCandidate {
    pub code: String,
    pub probability: f64,
}

/// A `CGRect` stored as `[[x, y], [width, height]]`.
#[derive(Debug, Clone, PartialEq)]
pub struct NormalizedBox {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl<'de> Deserialize<'de> for NormalizedBox {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let [[x, y], [width, height]] = <[[f64; 2]; 2]>::deserialize(deserializer)?;
        Ok(Self { x, y, width, height })
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct BirdIdentificationRecord {
    pub path: String,
    pub bytes: i64,
    /// Seconds since 2001-01-01, the default `JSONEncoder` date.
    pub modified_at: f64,
    pub result_id: String,
    pub level: String,
    pub label: String,
    pub species_code: Option<String>,
    pub confidence: f64,
    pub candidates: Vec<BirdCandidate>,
    pub bird_box: Option<NormalizedBox>,
    pub detector_score: f64,
    /// The species a person chose. The Swift app writes the complete catalog entry.
    pub selected_species: Option<BirdSpecies>,
    /// The model's own result underneath a manual choice, kept so clearing the choice can restore it.
    /// Stored as the Swift `BirdModelResult` JSON object.
    pub model_result: Option<serde_json::Value>,
}

impl BirdIdentificationRecord {
    pub fn is_manual(&self) -> bool {
        self.selected_species.is_some()
    }

    /// The model suggestion for this file: itself when automatic, or the saved model result under a manual choice.
    pub fn automatic(&self) -> Option<BirdIdentificationRecord> {
        if !self.is_manual() {
            return Some(self.clone());
        }
        let mut object = self.model_result.as_ref()?.as_object()?.clone();
        object.insert("path".into(), serde_json::Value::String(self.path.clone()));
        object.insert("bytes".into(), serde_json::json!(self.bytes));
        object.insert("modifiedAt".into(), serde_json::json!(self.modified_at));
        let payload = serde_json::to_vec(&object).ok()?;
        parse_bird_identification(&payload, &self.path).ok().filter(|record| !record.is_manual())
    }

    /// The Swift app stores sub-millisecond dates and this crate stores milliseconds,
    /// so the same file can differ by a fraction of a millisecond.
    fn same_file(&self, other: &BirdIdentificationRecord) -> bool {
        self.path == other.path && self.bytes == other.bytes && (self.modified_at - other.modified_at).abs() < 0.01
    }

    /// Update the model suggestion while keeping a person's chosen species on top,
    /// matching `BirdIdentification.keepingManualSelection(over:)`.
    pub fn keeping_manual_selection(&self, automatic: &BirdIdentificationRecord) -> BirdIdentificationRecord {
        if !self.is_manual() || automatic.is_manual() || !self.same_file(automatic) {
            return self.clone();
        }
        BirdIdentificationRecord {
            result_id: automatic.result_id.clone(),
            candidates: automatic.candidates.clone(),
            bird_box: automatic.bird_box.clone(),
            detector_score: automatic.detector_score,
            model_result: Some(model_result_value(automatic)),
            ..self.clone()
        }
    }

    /// What to save when `self` is written over `previous`, the rule in `saveBirdIdentifications`.
    pub fn merged_over(&self, previous: Option<&BirdIdentificationRecord>) -> BirdIdentificationRecord {
        let Some(previous) = previous.filter(|previous| previous.same_file(self)) else {
            return self.clone();
        };
        if self.is_manual() {
            if let Some(automatic) = previous.automatic() {
                return self.keeping_manual_selection(&automatic);
            }
        } else if previous.is_manual() {
            return previous.keeping_manual_selection(self);
        }
        self.clone()
    }

    /// A manual choice of `species` for this file, over whatever was saved before.
    pub fn choosing(
        species: &BirdSpecies,
        path: &str,
        bytes: i64,
        modified_at: f64,
        result_id: &str,
        previous: Option<&BirdIdentificationRecord>,
    ) -> BirdIdentificationRecord {
        let previous = previous.filter(|previous| previous.path == path && previous.bytes == bytes && (previous.modified_at - modified_at).abs() < 0.01);
        let same_catalog = previous.is_some_and(|previous| previous.result_id == result_id);
        let chosen = BirdIdentificationRecord {
            path: path.to_string(),
            bytes,
            modified_at,
            result_id: result_id.to_string(),
            level: "species".into(),
            label: species.common_name.clone(),
            species_code: Some(species.code.clone()),
            confidence: 0.0,
            candidates: if same_catalog { previous.map(|previous| previous.candidates.clone()).unwrap_or_default() } else { Vec::new() },
            bird_box: previous.and_then(|previous| previous.bird_box.clone()),
            detector_score: previous.map(|previous| previous.detector_score).unwrap_or(0.0),
            selected_species: Some(species.clone()),
            model_result: None,
        };
        match previous.and_then(BirdIdentificationRecord::automatic) {
            Some(automatic) => chosen.keeping_manual_selection(&automatic),
            None => chosen,
        }
    }
}

fn model_result_value(record: &BirdIdentificationRecord) -> serde_json::Value {
    let mut value = serde_json::Map::new();
    value.insert("resultID".into(), serde_json::Value::String(record.result_id.clone()));
    value.insert("level".into(), serde_json::Value::String(record.level.clone()));
    value.insert("label".into(), serde_json::Value::String(record.label.clone()));
    if let Some(code) = &record.species_code {
        value.insert("speciesCode".into(), serde_json::Value::String(code.clone()));
    }
    value.insert("confidence".into(), serde_json::json!(record.confidence));
    value.insert("candidates".into(), candidates_value(&record.candidates));
    if let Some(bird_box) = &record.bird_box {
        value.insert("box".into(), encode_box(bird_box));
    }
    value.insert("detectorScore".into(), serde_json::json!(record.detector_score));
    serde_json::Value::Object(value)
}

fn candidates_value(candidates: &[BirdCandidate]) -> serde_json::Value {
    serde_json::Value::Array(
        candidates
            .iter()
            .map(|candidate| serde_json::json!({ "code": candidate.code, "probability": candidate.probability }))
            .collect(),
    )
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawCandidate {
    code: String,
    probability: f64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawIdentification {
    path: String,
    bytes: i64,
    modified_at: f64,
    #[serde(rename = "resultID")]
    result_id: String,
    level: String,
    label: String,
    #[serde(default)]
    species_code: Option<String>,
    confidence: f64,
    #[serde(default)]
    candidates: Vec<RawCandidate>,
    #[serde(default, rename = "box")]
    bird_box: Option<NormalizedBox>,
    detector_score: f64,
    #[serde(default)]
    selected_species: Option<BirdSpecies>,
    #[serde(default)]
    model_result: Option<serde_json::Value>,
}

pub fn parse_bird_identification(payload: &[u8], path: &str) -> Result<BirdIdentificationRecord, LibraryError> {
    let raw: RawIdentification = match serde_json::from_slice(payload) {
        Ok(raw) => raw,
        Err(error) => return Err(LibraryError::InvalidIdentification(error.to_string())),
    };
    if raw.path != path {
        return Err(LibraryError::InvalidIdentification("the path does not match the row".to_string()));
    }
    let Some(canonical) = standardized_review_path(path) else {
        return Err(LibraryError::InvalidIdentification("the path is not absolute".to_string()));
    };
    if canonical != path || raw.bytes <= 0 || !raw.modified_at.is_finite() || raw.result_id.is_empty() || raw.label.is_empty() {
        return Err(LibraryError::InvalidIdentification("the identity fields are invalid".to_string()));
    }
    if !unit(raw.confidence) || !unit(raw.detector_score) {
        return Err(LibraryError::InvalidIdentification("a probability is outside 0–1".to_string()));
    }
    let species_level = raw.level == "species";
    if !matches!(raw.level.as_str(), "species" | "genus" | "family" | "unknown" | "noBird") {
        return Err(LibraryError::InvalidIdentification("the level is not recognized".to_string()));
    }
    if species_level != raw.species_code.as_ref().is_some_and(|code| !code.is_empty()) {
        return Err(LibraryError::InvalidIdentification("the species code does not match the level".to_string()));
    }
    if let Some(selected) = &raw.selected_species {
        if !species_level
            || selected.code != raw.species_code.as_deref().unwrap_or("")
            || selected.common_name != raw.label
            || selected.scientific_name.is_empty()
        {
            return Err(LibraryError::InvalidIdentification("the manual selection does not match".to_string()));
        }
    }
    if raw.model_result.is_some() && raw.selected_species.is_none() {
        return Err(LibraryError::InvalidIdentification("a model result needs a manual selection".to_string()));
    }
    if let Some(bird_box) = &raw.bird_box {
        let edges = [
            bird_box.x,
            bird_box.y,
            bird_box.x + bird_box.width,
            bird_box.y + bird_box.height,
        ];
        if !edges.iter().all(|edge| unit(*edge)) {
            return Err(LibraryError::InvalidIdentification("the bird box is outside the photo".to_string()));
        }
    }
    let mut candidates = Vec::with_capacity(raw.candidates.len());
    for candidate in raw.candidates {
        if candidate.code.is_empty() || !unit(candidate.probability) {
            return Err(LibraryError::InvalidIdentification("a candidate is invalid".to_string()));
        }
        candidates.push(BirdCandidate {
            code: candidate.code,
            probability: candidate.probability,
        });
    }
    Ok(BirdIdentificationRecord {
        path: raw.path,
        bytes: raw.bytes,
        modified_at: raw.modified_at,
        result_id: raw.result_id,
        level: raw.level,
        label: raw.label,
        species_code: raw.species_code,
        confidence: raw.confidence,
        candidates,
        bird_box: raw.bird_box,
        detector_score: raw.detector_score,
        selected_species: raw.selected_species,
        model_result: raw.model_result,
    })
}

pub fn result_id(catalog_id: &str) -> String {
    format!("{catalog_id}-v1")
}

pub fn encode_box(bird_box: &NormalizedBox) -> serde_json::Value {
    serde_json::json!([[bird_box.x, bird_box.y], [bird_box.width, bird_box.height]])
}

pub fn parse_box(value: &serde_json::Value) -> Result<NormalizedBox, String> {
    serde_json::from_value(value.clone()).map_err(|error| error.to_string())
}

pub fn encode_bird_identification(record: &BirdIdentificationRecord) -> Result<Vec<u8>, LibraryError> {
    let mut value = serde_json::Map::new();
    value.insert("path".to_string(), serde_json::Value::String(record.path.clone()));
    value.insert("bytes".to_string(), serde_json::json!(record.bytes));
    value.insert("modifiedAt".to_string(), serde_json::json!(record.modified_at));
    value.insert("resultID".to_string(), serde_json::Value::String(record.result_id.clone()));
    value.insert("level".to_string(), serde_json::Value::String(record.level.clone()));
    value.insert("label".to_string(), serde_json::Value::String(record.label.clone()));
    if let Some(code) = &record.species_code {
        value.insert("speciesCode".to_string(), serde_json::Value::String(code.clone()));
    }
    value.insert("confidence".to_string(), serde_json::json!(record.confidence));
    value.insert("candidates".to_string(), candidates_value(&record.candidates));
    if let Some(bird_box) = &record.bird_box {
        value.insert("box".to_string(), encode_box(bird_box));
    }
    value.insert("detectorScore".to_string(), serde_json::json!(record.detector_score));
    if let Some(species) = &record.selected_species {
        value.insert(
            "selectedSpecies".to_string(),
            serde_json::to_value(species).map_err(|error| LibraryError::InvalidIdentification(error.to_string()))?,
        );
    }
    if let Some(model) = &record.model_result {
        value.insert("modelResult".to_string(), model.clone());
    }
    serde_json::to_vec(&value).map_err(|error| LibraryError::InvalidIdentification(error.to_string()))
}

pub fn clamp_unit(value: f64) -> f64 {
    if !value.is_finite() {
        0.0
    } else {
        value.clamp(0.0, 1.0)
    }
}

fn unit(value: f64) -> bool {
    value.is_finite() && (0.0..=1.0).contains(&value)
}
