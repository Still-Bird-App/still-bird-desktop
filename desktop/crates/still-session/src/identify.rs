//! ONNX bird identification for one photo at a time.
//!
//! The detector and encoder are the float32 graphs checked in stage 0. Species
//! order comes from the same region list as the Mac app. The first photo loads
//! the detector; the encoder and region catalog load only for species identification.

use std::path::{Path, PathBuf};

use ort::session::builder::AutoDevicePolicy;
use ort::session::Session;
use ort::value::TensorRef;
use still_core::{
    apple_seconds, clamp_unit, decision, detection_from_outputs, load_region, padded_square,
    probabilities, quality_crop, quality_from_metrics, result_id, top_candidates, unit_embedding, BirdCatalog,
    BirdIdentificationRecord,
    QualityRecord, StoredBird, IDENTIFY_LONG_EDGE, QUALITY_LONG_EDGE, QUALITY_VERSION,
};
use still_image::{crop_rgb, decode_rgb, detector_tensor, encoder_tensor, measure_rgb, DETECTOR_EDGE, ENCODER_EDGE};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AnalysisMode {
    Identify,
    Best,
    #[default]
    Both,
}

impl AnalysisMode {
    pub(crate) fn species(self) -> bool {
        self != Self::Best
    }

    pub(crate) fn quality(self) -> bool {
        self != Self::Identify
    }
}

const MAX_PHOTO_BYTES: u64 = 96 * 1024 * 1024;

pub struct BirdStatus {
    pub ready: bool,
    pub detail: String,
}

pub struct IdentifiedPhoto {
    pub record: BirdIdentificationRecord,
    pub quality: Option<QualityRecord>,
}

pub struct BirdEngine {
    loaded: Option<LoadedModels>,
}

struct LoadedModels {
    environment: ort::environment::Environment,
    detector: Session,
    classifier: Option<Classifier>,
}

struct Classifier {
    encoder: Session,
    catalog: BirdCatalog,
    /// The files the catalog came from, so a region change reloads only the list.
    files: RegionFiles,
}

/// A region a folder can use: an installed pack, or one area of a pack, such as a country.
#[derive(serde::Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RegionChoice {
    pub id: String,
    pub name: String,
    /// The pack whose species and embeddings an area uses.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pack: Option<String>,
}

impl RegionChoice {
    fn stem(&self) -> &str {
        self.pack.as_deref().unwrap_or(&self.id)
    }
}

/// Every region whose species list and embeddings are installed, by name.
pub fn available_regions() -> Vec<RegionChoice> {
    let bundled = |dir: &Path| {
        let mut choices = regions_in(dir);
        choices.retain(|choice| !export_input_only(choice.stem()));
        choices
    };
    let mut choices = find_dir(|dir| !bundled(dir).is_empty())
        .map(|dir| bundled(&dir))
        .unwrap_or_default();
    if let Some(cache) = std::env::var_os("STILL_REGION_CACHE") {
        if let Ok(entries) = std::fs::read_dir(cache) {
            for entry in entries.flatten() {
                let stem = entry.file_name();
                let stem = stem.to_string_lossy();
                if stem.starts_with('.') || choices.iter().any(|choice| choice.id == stem) {
                    continue;
                }
                choices.extend(regions_in(&entry.path()).into_iter().filter(|choice| choice.stem() == stem));
            }
        }
    }
    // An area replaces a pack of the same name: Southeast Asia took over the country packs' IDs,
    // so folders that chose one of them now use that country's records in the shared pack.
    let areas: std::collections::HashSet<String> =
        choices.iter().filter(|choice| choice.pack.is_some()).map(|choice| choice.id.clone()).collect();
    choices.retain(|choice| choice.pack.is_some() || !areas.contains(&choice.id));
    choices.sort_by(|left, right| left.name.cmp(&right.name));
    choices
}

// Electron development checkouts also contain the original export inputs.
fn export_input_only(stem: &str) -> bool {
    matches!(stem, "singapore" | "malaysia" | "sichuan") && std::env::var_os("STILL_REGION_CACHE").is_some()
}

fn region_dir(stem: &str, embeddings: bool) -> Option<PathBuf> {
    if stem.is_empty() || !stem.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_') {
        return None;
    }
    let ready = |dir: &Path| dir.join(format!("{stem}.json")).is_file()
        && (!embeddings || dir.join(format!("{stem}-embeddings.bin")).is_file());
    if !export_input_only(stem) {
        if let Some(dir) = find_dir(ready) {
            return Some(dir);
        }
    }
    let dir = PathBuf::from(std::env::var_os("STILL_REGION_CACHE")?).join(stem);
    ready(&dir).then_some(dir)
}

fn regions_in(dir: &Path) -> Vec<RegionChoice> {
    let mut regions = Vec::new();
    let Ok(entries) = std::fs::read_dir(dir) else { return regions };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let Some(stem) = name.strip_suffix(".json") else { continue };
        if stem.starts_with("names.") || !dir.join(format!("{stem}-embeddings.bin")).is_file() {
            continue;
        }
        if let Ok(listing) = BirdCatalog::load_listing(dir, stem) {
            let display = if listing.region.is_empty() { stem.to_string() } else { listing.region };
            regions.push(RegionChoice { id: stem.to_string(), name: display, pack: None });
            regions.extend(listing.areas.into_iter()
                .map(|area| RegionChoice { id: area.id, name: area.name, pack: Some(stem.to_string()) }));
        }
    }
    regions.sort_by(|left, right| left.name.cmp(&right.name));
    regions
}

// A folder or launch override can still name the former built-in Sichuan pack.
pub(crate) fn removed_region(stem: &str) -> bool {
    stem == "sichuan" && export_input_only(stem) && region_dir(stem, true).is_none()
}

pub fn current_region() -> Result<String, String> {
    region_stem()
}

/// The files behind a region. An area uses its pack's files.
#[derive(PartialEq)]
struct RegionFiles {
    dir: PathBuf,
    stem: String,
    area: Option<String>,
}

fn region_files(region: &str, embeddings: bool) -> Option<RegionFiles> {
    let pack = available_regions().into_iter().find(|choice| choice.id == region).and_then(|choice| choice.pack);
    let stem = pack.clone().unwrap_or_else(|| region.to_string());
    let dir = region_dir(&stem, embeddings)?;
    Some(RegionFiles { dir, stem, area: pack.map(|_| region.to_string()) })
}

/// The region's species list and catalog ID, without the models.
pub fn load_listing(region: &str) -> Result<still_core::CatalogListing, String> {
    let files = region_files(region, false)
        .ok_or_else(|| format!("The {region} species list was not found in Resources/BirdID."))?;
    let listing = BirdCatalog::load_listing(&files.dir, &files.stem).map_err(|error| error.to_string())?;
    match files.area {
        Some(area) => listing.in_area(&area).ok_or_else(|| still_core::LibraryError::InvalidCatalog.to_string()),
        None => Ok(listing),
    }
}

/// Chinese (or another language's) common names by species code. Empty when the file is missing.
pub fn load_local_names(language: &str) -> std::collections::HashMap<String, String> {
    #[derive(serde::Deserialize)]
    struct NamesFile {
        names: std::collections::HashMap<String, String>,
    }
    if !language.chars().all(|character| character.is_ascii_alphanumeric() || character == '-') {
        return Default::default();
    }
    let file = format!("names.{language}.json");
    find_dir(|dir| dir.join(&file).is_file())
        .and_then(|dir| std::fs::read(dir.join(&file)).ok())
        .and_then(|bytes| serde_json::from_slice::<NamesFile>(&bytes).ok())
        .map(|names| names.names)
        .unwrap_or_default()
}

impl BirdEngine {
    pub fn new() -> Self {
        Self { loaded: None }
    }

    pub fn status(&self, mode: AnalysisMode, region: &str) -> BirdStatus {
        match locate_assets(mode.species(), region) {
            Ok(_) => BirdStatus {
                ready: true,
                detail: if mode == AnalysisMode::Best { "Photo quality analysis is ready".to_string() }
                    else { format!("Bird identification is ready ({region})") },
            },
            Err(detail) => BirdStatus { ready: false, detail },
        }
    }

    pub fn identify(
        &mut self,
        bytes: &[u8],
        storage_path: &str,
        display_path: &str,
        file_bytes: u64,
        modified_unix_ms: u64,
        mode: AnalysisMode,
        previous: Option<&StoredBird>,
        region: &str,
    ) -> Result<IdentifiedPhoto, String> {
        if file_bytes > MAX_PHOTO_BYTES {
            return Err(format!("{} is too large to identify in this version.", file_name(display_path)));
        }
        let stored_bytes = i64::try_from(file_bytes).map_err(|_| format!("{} is too large to identify in this version.", file_name(display_path)))?;
        let decoded = decode_rgb(bytes, IDENTIFY_LONG_EDGE).map_err(|error| error.to_string())?;
        let width = decoded.image.width();
        let height = decoded.image.height();
        // Reuse the detector result when filling in the other half of an analysis.
        let detection = if let Some(previous) = previous.filter(|p| p.identification.automatic().is_some()) {
            let bird = previous.identification.bird_box.as_ref().map(|b| still_core::DetectedBird {
                x: b.x * f64::from(width), y: b.y * f64::from(height),
                width: b.width * f64::from(width), height: b.height * f64::from(height),
                normalized: b.clone(),
            });
            still_core::Detection { score: previous.identification.detector_score as f32, bird }
        } else {
            self.ensure_loaded(false, region)?;
            let detector_input = detector_tensor(&decoded.image);
            let loaded = self.loaded.as_mut().expect("models were just loaded");
            let outputs = run_outputs(&mut loaded.detector, &detector_input, DETECTOR_EDGE, &["bird_scores", "boxes"])?;
            detection_from_outputs(&outputs[0], &outputs[1], width, height).map_err(|error| error.to_string())?
        };
        let prior_insight = previous.and_then(|p| still_core::insight_for_file(p, file_bytes, modified_unix_ms));
        let needs_species = mode.species() && !prior_insight.as_ref().is_some_and(|i| i.species_analyzed);
        if needs_species { self.ensure_loaded(true, region)?; }
        let modified_at = apple_seconds(modified_unix_ms);
        let (level, label, species_code, confidence, candidates, bird_box, detector_score, result) = if needs_species && detection.bird.is_some() {
            let bird = detection.bird.as_ref().unwrap();
            let crop = padded_square(bird, width, height)
                .and_then(|(x, y, crop_width, crop_height)| crop_rgb(&decoded.image, x, y, crop_width, crop_height))
                .unwrap_or_else(|| decoded.image.clone());
            let encoder_input = encoder_tensor(&crop);
            let loaded = self.loaded.as_mut().unwrap().classifier.as_mut().unwrap();
            let embedding = run_outputs(&mut loaded.encoder, &encoder_input, ENCODER_EDGE, &["embedding"])?;
            let embedding = unit_embedding(&embedding[0]).map_err(|error| error.to_string())?;
            if embedding.len() != loaded.catalog.embedding_size {
                return Err(format!(
                    "the bird encoder returned {} values, and the species list expects {}",
                    embedding.len(),
                    loaded.catalog.embedding_size
                ));
            }
            let mut probabilities = probabilities(&embedding, &loaded.catalog);
            if loaded.catalog.uses_location() {
                let camera = still_image::camera_info(bytes);
                if let Some((lat, lon)) = camera.latitude.zip(camera.longitude) {
                    loaded.catalog.apply_location(&mut probabilities, lat, lon);
                }
            }
            let ranked = decision(&probabilities, &loaded.catalog.species);
            let candidates = top_candidates(&probabilities, &loaded.catalog.species, 5)
                .into_iter()
                .map(|mut candidate| {
                    candidate.probability = clamp_unit(candidate.probability);
                    candidate
                })
                .collect();
            (
                ranked.level,
                ranked.label,
                ranked.species_code,
                clamp_unit(ranked.confidence),
                candidates,
                Some(bird.normalized.clone()),
                clamp_unit(f64::from(detection.score)),
                result_id(&loaded.catalog.id),
            )
        } else {
            let result = if needs_species {
                result_id(&self.loaded.as_ref().unwrap().classifier.as_ref().unwrap().catalog.id)
            } else { still_core::DETECTION_RESULT_ID.to_string() };
            (
                if detection.bird.is_some() { "unknown" } else { "noBird" }.to_string(),
                if detection.bird.is_some() { "Bird detected" } else { "No bird found" }.to_string(),
                None,
                0.0,
                Vec::new(),
                detection.bird.as_ref().map(|b| b.normalized.clone()),
                clamp_unit(f64::from(detection.score)),
                result,
            )
        };
        let mut record = BirdIdentificationRecord {
            path: storage_path.to_string(),
            bytes: stored_bytes,
            modified_at,
            result_id: result,
            level,
            label,
            species_code,
            confidence,
            candidates,
            bird_box,
            detector_score,
            selected_species: None,
            model_result: None,
        };
        if !needs_species {
            if let Some(previous) = previous {
                let bird_box = record.bird_box;
                let detector_score = record.detector_score;
                record = previous.identification.clone();
                if previous.identification.automatic().is_none() {
                    record.bird_box = bird_box;
                    record.detector_score = detector_score;
                }
            }
        }
        let quality = if mode.quality() && !prior_insight.as_ref().is_some_and(|i| i.quality_score.is_some()) {
            quality_for(&decoded, bytes, &record)?
        } else {
            previous.and_then(|p| p.quality.clone())
        };
        Ok(IdentifiedPhoto { record, quality })
    }

    fn ensure_loaded(&mut self, species: bool, region: &str) -> Result<(), String> {
        if self.loaded.is_none() { self.loaded = Some(LoadedModels::open()?); }
        if species {
            let loaded = self.loaded.as_mut().unwrap();
            let assets = locate_assets(true, region)?;
            let files = assets.region.expect("species identification locates the region");
            // Installing a pack can move a region to other files, so compare the files, not its name.
            if loaded.classifier.as_ref().is_some_and(|classifier| classifier.files == files) {
                return Ok(());
            }
            let catalog = load_region(&files.dir, &files.stem, files.area.as_deref()).map_err(|error| error.to_string())?;
            if let Some(classifier) = loaded.classifier.as_mut() {
                classifier.catalog = catalog;
                classifier.files = files;
            } else {
                let encoder = Session::builder(&loaded.environment)
                    .map_err(|error| error.to_string())?
                    .with_auto_device(AutoDevicePolicy::PreferCPU)
                    .map_err(|error| error.to_string())?
                    .commit_from_file(assets.models.join("BirdEncoder.onnx"))
                    .map_err(|error| format!("the bird encoder could not be loaded: {error}"))?;
                loaded.classifier = Some(Classifier { encoder, catalog, files });
            }
        }
        Ok(())
    }
}

/// Remove only stale regional suggestions, retaining region-independent work.
pub(crate) fn for_catalog(mut row: StoredBird, current: Option<&str>) -> StoredBird {
    let record = &mut row.identification;
    if !record.is_manual() && current.is_some_and(|id| id != record.result_id) {
        record.result_id = still_core::DETECTION_RESULT_ID.to_string();
        record.level = if record.bird_box.is_some() { "unknown" } else { "noBird" }.to_string();
        record.label = if record.bird_box.is_some() { "Bird detected" } else { "No bird found" }.to_string();
        record.species_code = None;
        record.candidates.clear();
        record.confidence = 0.0;
    }
    row
}

fn quality_for(decoded: &still_image::DecodedRgb, bytes: &[u8], record: &BirdIdentificationRecord) -> Result<Option<QualityRecord>, String> {
    let bird_box = record.bird_box.clone();
    let quality_image = if decoded.source_width.max(decoded.source_height) <= IDENTIFY_LONG_EDGE {
        decoded.image.clone()
    } else {
        decode_rgb(bytes, QUALITY_LONG_EDGE).map_err(|error| error.to_string())?.image
    };
    let crop = bird_box.as_ref()
        .and_then(|b| quality_crop(b, quality_image.width(), quality_image.height()))
        .and_then(|(x, y, w, h)| crop_rgb(&quality_image, x, y, w, h))
        .unwrap_or(quality_image);
    let measured = quality_from_metrics(&measure_rgb(&crop), decoded.source_width, decoded.source_height, bird_box.as_ref());
    Ok(Some(QualityRecord {
        path: record.path.clone(),
        bytes: record.bytes,
        modified_at: record.modified_at,
        analysis_version: QUALITY_VERSION,
        bird_box,
        score: measured.score,
        focus_score: measured.focus_score,
        exposure_score: measured.exposure_score,
        subject_size_score: measured.subject_size_score,
        uses_bird_crop: measured.uses_bird_crop,
    }))
}

fn run_outputs(session: &mut Session, data: &[f32], edge: u32, names: &[&str]) -> Result<Vec<Vec<f32>>, String> {
    let edge = edge as usize;
    if data.len() != 3 * edge * edge {
        return Err("the bird model input had an unexpected size.".to_string());
    }
    let input = TensorRef::from_array_view(([1usize, 3, edge, edge], data))
        .map_err(|error| format!("the bird model input could not be prepared: {error}"))?;
    let outputs = session
        .run(ort::inputs!["image" => input])
        .map_err(|error| format!("bird identification failed: {error}"))?;
    let mut collected = Vec::with_capacity(names.len());
    for name in names {
        let value = outputs
            .get(*name)
            .ok_or_else(|| format!("the bird model did not return {name}"))?;
        let (_shape, tensor) = value
            .try_extract_tensor::<f32>()
            .map_err(|_| format!("the bird model returned an unexpected {name}"))?;
        collected.push(tensor.to_vec());
    }
    Ok(collected)
}

struct BirdAssets {
    models: PathBuf,
    /// The region's files, when identifying species.
    region: Option<RegionFiles>,
}

pub(crate) fn model_directory(species: bool) -> Option<PathBuf> {
    let ready = |dir: &Path| dir.join("BirdDetector.onnx").is_file() && (!species || dir.join("BirdEncoder.onnx").is_file());
    // The desktop app downloads the models into one folder and names it here. Looking nowhere
    // else keeps the app and the engine agreed on whether they are installed.
    if let Some(dir) = std::env::var_os("STILL_BIRD_MODELS").map(PathBuf::from) {
        return ready(&dir).then_some(dir);
    }
    find_dir(ready)
}

fn locate_assets(species: bool, region: &str) -> Result<BirdAssets, String> {
    let models = model_directory(species)
        .ok_or_else(|| {
            if species {
                "The bird recognition models (BirdDetector.onnx and BirdEncoder.onnx) are not installed. Download them in Settings.".to_string()
            } else {
                "The bird recognition models (BirdDetector.onnx) are not installed. Download them in Settings.".to_string()
            }
        })?;
    let region = if species { Some(region_files(region, true)
        .ok_or_else(|| format!("The {region} species list was not found in Resources/BirdID."))?) } else { None };
    Ok(BirdAssets { models, region })
}

impl LoadedModels {
    fn open() -> Result<Self, String> {
        let assets = locate_assets(false, "")?;
        let environment = ort::init()
            .with_name("Still Bird")
            .with_telemetry(false)
            .build()
            .map_err(|error| format!("bird identification could not start: {error}"))?;
        // ort's default device policy registers CoreML on macOS, which can't run these
        // graphs (static output ranks). The CPU provider runs them on every platform.
        let detector = Session::builder(&environment)
            .map_err(|error| format!("bird identification could not start: {error}"))?
            .with_auto_device(AutoDevicePolicy::PreferCPU)
            .map_err(|error| format!("bird identification could not start: {error}"))?
            .commit_from_file(assets.models.join("BirdDetector.onnx"))
            .map_err(|error| format!("the bird detector could not be loaded: {error}"))?;
        Ok(Self { environment, detector, classifier: None })
    }
}

/// Common and scientific names for the selected region, without the embedding file.
fn region_stem() -> Result<String, String> {
    let stem = std::env::var("STILL_BIRD_REGION").ok().filter(|stem| !removed_region(stem)).unwrap_or_else(|| {
        let regions = available_regions();
        regions.iter().find(|region| region.id == "singapore").or_else(|| regions.first())
            .map(|region| region.id.clone()).unwrap_or_else(|| "singapore".to_string())
    });
    if stem.is_empty() || !stem.chars().all(|character| character.is_ascii_alphanumeric() || character == '-' || character == '_') {
        return Err("STILL_BIRD_REGION must be a species-list name such as singapore.".to_string());
    }
    Ok(stem)
}

fn find_dir(ready: impl Fn(&Path) -> bool) -> Option<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(path) = std::env::var_os("STILL_BIRD_MODELS") {
        dirs.push(PathBuf::from(path));
    }
    let mut roots = Vec::new();
    if let Ok(current) = std::env::current_dir() {
        roots.push(current);
    }
    if let Ok(executable) = std::env::current_exe() {
        if let Some(parent) = executable.parent() {
            roots.push(parent.to_path_buf());
        }
    }
    for mut root in roots {
        for _ in 0..8 {
            dirs.push(root.join("Resources").join("BirdID"));
            dirs.push(root.join("resources").join("BirdID"));
            dirs.push(root.join("BirdID"));
            if !root.pop() {
                break;
            }
        }
    }
    dirs.into_iter().find(|dir| ready(dir))
}

fn file_name(path: &str) -> &str {
    path.rsplit(['/', '\\']).next().filter(|name| !name.is_empty()).unwrap_or(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discovers_sichuan_without_singapore_or_malaysia() {
        let dir = std::env::temp_dir().join(format!("still-sichuan-{}-{}", std::process::id(),
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        std::fs::create_dir_all(&dir).unwrap();
        let source = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../Resources/BirdID");
        std::fs::copy(source.join("sichuan.json"), dir.join("sichuan.json")).unwrap();
        assert!(regions_in(&dir).is_empty(), "a catalog alone is not installed");
        std::fs::copy(source.join("sichuan-embeddings.bin"), dir.join("sichuan-embeddings.bin")).unwrap();
        std::fs::write(dir.join("invalid.json"), "not json").unwrap();
        std::fs::write(dir.join("invalid-embeddings.bin"), []).unwrap();
        assert_eq!(regions_in(&dir), vec![RegionChoice { id: "sichuan".into(), name: "Sichuan, China".into(), pack: None }]);
        let catalog = load_region(&dir, "sichuan", None).unwrap();
        assert!(catalog.id.starts_with("sichuan-"));
        assert_eq!(catalog.embedding_size, 768);
        assert!(catalog.species.len() > 500);
        assert!(catalog.species.iter().all(|species| species.report_rate.is_none()));
        assert!(catalog.species.iter().any(|species| species.scientific_name == "Arborophila rufipectus"));
        let probs = probabilities(&vec![0.0; catalog.embedding_size], &catalog);
        assert!(probs.iter().all(|p| (*p - 1.0 / catalog.species.len() as f64).abs() < 1e-9));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_packs_areas_are_regions_of_their_own() {
        let dir = std::env::temp_dir().join(format!("still-areas-{}-{}", std::process::id(),
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("southeast-asia.json"), serde_json::json!({
            "id": "southeast-asia-1", "region": "Southeast Asia", "logitScale": 100.0, "embeddingSize": 1,
            "species": [{ "code": "a", "commonName": "A", "scientificName": "Genus a", "family": "F", "familyName": "Fs" }],
            "areas": [{ "id": "thailand", "name": "Thailand", "counts": [3] }],
        }).to_string()).unwrap();
        std::fs::write(dir.join("southeast-asia-embeddings.bin"), 1f32.to_le_bytes()).unwrap();
        assert_eq!(regions_in(&dir), vec![
            RegionChoice { id: "southeast-asia".into(), name: "Southeast Asia".into(), pack: None },
            RegionChoice { id: "thailand".into(), name: "Thailand".into(), pack: Some("southeast-asia".into()) },
        ]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    fn cached(species: bool, bird: bool) -> (Vec<u8>, StoredBird) {
        let bytes = include_bytes!("../../still-image/tests/fixtures/bird.heic").to_vec();
        let record = BirdIdentificationRecord {
            path: "/photos/bird.heic".into(), bytes: bytes.len() as i64,
            modified_at: apple_seconds(1000),
            result_id: if species { result_id("test-catalog") } else { still_core::DETECTION_RESULT_ID.into() },
            level: if bird { "unknown" } else { "noBird" }.into(),
            label: if bird { "Bird detected" } else { "No bird found" }.into(),
            species_code: None, confidence: 0.0, candidates: vec![],
            bird_box: bird.then_some(still_core::NormalizedBox { x: 0.1, y: 0.1, width: 0.5, height: 0.5 }),
            detector_score: if bird { 0.9 } else { 0.1 }, selected_species: None, model_result: None,
        };
        (bytes, StoredBird { identification: record, quality: None })
    }

    #[test]
    fn modes_skip_unrequested_work_and_preserve_completed_results() {
        let (bytes, previous) = cached(true, true);
        let mut engine = BirdEngine::new();
        let run = |engine: &mut BirdEngine, mode, previous: &StoredBird| engine.identify(
            &bytes, &previous.identification.path, &previous.identification.path,
            bytes.len() as u64, 1000, mode, Some(previous), "singapore",
        ).unwrap();
        let identified = run(&mut engine, AnalysisMode::Identify, &previous);
        assert!(identified.quality.is_none(), "species-only must not score the photo");
        let scored = run(&mut engine, AnalysisMode::Best, &previous);
        assert!(scored.quality.is_some());
        assert_eq!(scored.record, previous.identification, "scoring must preserve species");
        let complete = StoredBird { identification: scored.record, quality: scored.quality };
        for mode in [AnalysisMode::Identify, AnalysisMode::Best, AnalysisMode::Both] {
            let result = run(&mut engine, mode, &complete);
            assert_eq!(result.record, complete.identification);
            assert_eq!(result.quality, complete.quality);
        }
        assert!(engine.loaded.is_none(), "cached detection must not load either model");
    }

    #[test]
    fn quality_only_stays_unidentified_including_photos_without_a_bird() {
        for bird in [true, false] {
            let (bytes, previous) = cached(false, bird);
            let mut engine = BirdEngine::new();
            let result = engine.identify(&bytes, &previous.identification.path, &previous.identification.path,
                bytes.len() as u64, 1000, AnalysisMode::Best, Some(&previous), "singapore").unwrap();
            let stored = StoredBird { identification: result.record, quality: result.quality };
            let insight = still_core::insight_for_file(&stored, bytes.len() as u64, 1000).unwrap();
            assert!(!insight.species_analyzed);
            assert!(insight.quality_score.is_some(), "no-bird images must also complete scoring");
            if !bird {
                assert!(!insight.recommended);
                assert!(insight.recommended_delete);
                assert!(insight.delete_reasons.iter().any(|reason| reason == "noBird"));
            }
            assert!(engine.loaded.is_none());
            let switched = for_catalog(stored.clone(), Some("another-region"));
            assert_eq!(switched.quality, stored.quality);
            let payload = still_core::encode_bird_identification(&switched.identification).unwrap();
            assert!(still_core::parse_bird_identification(&payload, &switched.identification.path).is_ok());
        }
    }

    #[test]
    fn region_changes_keep_quality_but_require_species_again() {
        let (bytes, previous) = cached(true, true);
        let result = BirdEngine::new().identify(&bytes, &previous.identification.path, &previous.identification.path,
            bytes.len() as u64, 1000, AnalysisMode::Best, Some(&previous), "singapore").unwrap();
        let stored = StoredBird { identification: result.record, quality: result.quality };
        let changed = for_catalog(stored.clone(), Some("new-region"));
        assert_eq!(changed.quality, stored.quality);
        assert!(!still_core::insight_for_file(&changed, bytes.len() as u64, 1000).unwrap().species_analyzed);
        let same = for_catalog(stored.clone(), Some(&stored.identification.result_id));
        assert_eq!(same, stored);
    }

    #[test]
    fn status_explains_whether_the_models_are_installed() {
        let status = BirdEngine::new().status(AnalysisMode::Both, "singapore");
        assert!(!status.detail.is_empty());
        if status.ready {
            assert!(status.detail.contains("ready"));
        } else {
            assert!(status.detail.contains("BirdDetector.onnx") || status.detail.contains("species list") || status.detail.contains("STILL_BIRD_REGION"));
        }
    }
}
