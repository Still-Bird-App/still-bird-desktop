use std::collections::HashSet;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::error::LibraryError;
use crate::identification::BirdCandidate;

pub const FREQUENCY_WEIGHT: f64 = 0.5;
/// Added to each of an area's record counts, so a species never recorded there stays possible.
const AREA_SMOOTHING: f64 = 0.5;
pub const SPECIES_MINIMUM: f64 = 0.5;
pub const GROUP_MINIMUM: f64 = 0.6;

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BirdSpecies {
    pub code: String,
    pub common_name: String,
    pub scientific_name: String,
    pub family: String,
    pub family_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub report_rate: Option<f64>,
}

impl BirdSpecies {
    pub fn genus(&self) -> &str {
        self.scientific_name.split(' ').next().unwrap_or("")
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct RankingDecision {
    pub level: String,
    pub label: String,
    pub species_code: Option<String>,
    pub confidence: f64,
}

pub struct BirdCatalog {
    pub id: String,
    pub logit_scale: f32,
    pub embedding_size: usize,
    pub species: Vec<BirdSpecies>,
    embeddings: Vec<f32>,
    location_priors: Vec<LocationPrior>,
    /// One log prior per species, from the areas' record counts. Empty when the catalog has no areas.
    area_prior: Vec<f64>,
}

/// Part of a catalog's region, such as one country. It ranks the same species by its own records.
#[derive(Debug, Clone, PartialEq)]
pub struct CatalogArea {
    pub id: String,
    pub name: String,
}

#[derive(Deserialize)]
struct AreaFile {
    id: String,
    name: String,
    /// Records of each species in this area, in the catalog's species order.
    counts: Vec<u64>,
}

#[derive(Deserialize)]
struct LocationPrior {
    latitude: [f64; 2],
    longitude: [f64; 2],
    codes: HashSet<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CatalogFile {
    id: String,
    #[serde(default)]
    region: String,
    #[serde(default)]
    location_priors: Vec<LocationPrior>,
    #[serde(default)]
    areas: Vec<AreaFile>,
    logit_scale: f32,
    embedding_size: usize,
    species: Vec<BirdSpecies>,
}

/// A region's species list and catalog ID, without embeddings.
#[derive(Debug, Clone, PartialEq)]
pub struct CatalogListing {
    pub id: String,
    /// The region's display name, such as Singapore.
    pub region: String,
    pub species: Vec<BirdSpecies>,
    pub areas: Vec<CatalogArea>,
}

impl CatalogListing {
    /// The listing for one of the catalog's areas, under that area's catalog ID and name.
    pub fn in_area(mut self, area: &str) -> Option<Self> {
        let area = self.areas.iter().find(|candidate| candidate.id == area)?;
        self.id = area_catalog_id(&self.id, &area.id);
        self.region = area.name.clone();
        Some(self)
    }
}

/// Suggestions depend on the area's prior, so each area counts as its own catalog.
fn area_catalog_id(catalog: &str, area: &str) -> String {
    format!("{catalog}.{area}")
}

impl BirdCatalog {
    pub fn try_new(
        id: impl Into<String>,
        logit_scale: f32,
        embedding_size: usize,
        species: Vec<BirdSpecies>,
        embeddings: Vec<f32>,
    ) -> Result<Self, LibraryError> {
        let id = id.into();
        if id.is_empty() || species.is_empty() || embedding_size == 0 || embeddings.len() != species.len() * embedding_size {
            return Err(LibraryError::InvalidCatalog);
        }
        if !logit_scale.is_finite() || logit_scale <= 0.0 || embeddings.iter().any(|value| !value.is_finite()) {
            return Err(LibraryError::InvalidCatalog);
        }
        let rated = species.iter().filter(|species| species.report_rate.is_some()).count();
        if rated != 0 && rated != species.len() {
            return Err(LibraryError::InvalidCatalog);
        }
        let mut codes = HashSet::new();
        for species in &species {
            if species.genus().is_empty()
                || species.code.is_empty()
                || !codes.insert(species.code.clone())
                || species.report_rate.is_some_and(|rate| !(rate.is_finite() && rate > 0.0 && rate <= 1.0))
            {
                return Err(LibraryError::InvalidCatalog);
            }
        }
        Ok(Self {
            id,
            logit_scale,
            embedding_size,
            species,
            embeddings,
            location_priors: Vec::new(),
            area_prior: Vec::new(),
        })
    }

    /// Species names only. The inspector can label a saved result without loading embeddings.
    pub fn load_names(directory: &Path, stem: &str) -> Result<Vec<BirdSpecies>, LibraryError> {
        Ok(read_catalog_file(directory, stem)?.species)
    }

    /// The species list without the embeddings: enough to choose a species by hand.
    pub fn load_listing(directory: &Path, stem: &str) -> Result<CatalogListing, LibraryError> {
        let file = read_catalog_file(directory, stem)?;
        let areas = file.areas.into_iter().map(|area| CatalogArea { id: area.id, name: area.name }).collect();
        Ok(CatalogListing { id: file.id, region: file.region, species: file.species, areas })
    }

    /// The region's species and embeddings. An area's record counts weight the ranking;
    /// without a chosen area, the areas' shares are averaged.
    pub fn load_region(directory: &Path, stem: &str, area: Option<&str>) -> Result<Self, LibraryError> {
        let file = read_catalog_file(directory, stem)?;
        let bytes = std::fs::read(directory.join(format!("{stem}-embeddings.bin"))).map_err(|error| LibraryError::Sqlite {
            operation: "read the bird embeddings",
            message: error.to_string(),
        })?;
        if bytes.len() % 4 != 0 {
            return Err(LibraryError::InvalidCatalog);
        }
        let embeddings = bytes
            .chunks_exact(4)
            .map(|chunk| f32::from_le_bytes(chunk.try_into().expect("chunk length is 4")))
            .collect();
        let mut catalog = Self::try_new(file.id, file.logit_scale, file.embedding_size, file.species, embeddings)?;
        catalog.location_priors = file.location_priors;
        if file.areas.iter().any(|area| area.counts.len() != catalog.species.len()) {
            return Err(LibraryError::InvalidCatalog);
        }
        let shares = if let Some(area) = area {
            let area = file.areas.iter().find(|candidate| candidate.id == area).ok_or(LibraryError::InvalidCatalog)?;
            catalog.id = area_catalog_id(&catalog.id, &area.id);
            record_shares(&area.counts)
        } else {
            // Every area counts equally, however many records it has.
            let areas: Vec<Vec<f64>> = file.areas.iter().map(|area| record_shares(&area.counts)).collect();
            (0..if areas.is_empty() { 0 } else { catalog.species.len() })
                .map(|index| areas.iter().map(|shares| shares[index]).sum::<f64>() / areas.len() as f64)
                .collect()
        };
        catalog.area_prior = shares.into_iter().map(|share| FREQUENCY_WEIGHT * share.ln()).collect();
        Ok(catalog)
    }

    pub fn uses_location(&self) -> bool {
        !self.location_priors.is_empty()
    }

    pub fn apply_location(&self, probabilities: &mut [f64], latitude: f64, longitude: f64) {
        let Some(prior) = self.location_priors.iter().find(|p|
            (p.latitude[0]..=p.latitude[1]).contains(&latitude)
            && (p.longitude[0]..=p.longitude[1]).contains(&longitude)
        ) else { return };
        // A modest odds boost, even in heavily sampled windows. Every species stays eligible.
        for (probability, bird) in probabilities.iter_mut().zip(&self.species) {
            if prior.codes.contains(&bird.code) {
                *probability *= 1.25;
            }
        }
        let sum: f64 = probabilities.iter().sum();
        for probability in probabilities {
            *probability /= sum;
        }
    }
}

/// Each species' share of an area's records.
fn record_shares(counts: &[u64]) -> Vec<f64> {
    let total = counts.iter().sum::<u64>() as f64 + AREA_SMOOTHING * counts.len() as f64;
    counts.iter().map(|&count| (count as f64 + AREA_SMOOTHING) / total).collect()
}

fn read_catalog_file(directory: &Path, stem: &str) -> Result<CatalogFile, LibraryError> {
    let bytes = std::fs::read(directory.join(format!("{stem}.json"))).map_err(|error| LibraryError::Sqlite {
        operation: "read the bird species list",
        message: error.to_string(),
    })?;
    serde_json::from_slice(&bytes).map_err(|_| LibraryError::InvalidCatalog)
}

pub fn load_region(directory: &Path, stem: &str, area: Option<&str>) -> Result<BirdCatalog, LibraryError> {
    BirdCatalog::load_region(directory, stem, area)
}

pub fn probabilities(query: &[f32], catalog: &BirdCatalog) -> Vec<f64> {
    assert_eq!(query.len(), catalog.embedding_size);
    let mut logits = Vec::with_capacity(catalog.species.len());
    let mut largest = f64::NEG_INFINITY;
    for (index, species) in catalog.species.iter().enumerate() {
        let offset = index * catalog.embedding_size;
        let row = &catalog.embeddings[offset..offset + catalog.embedding_size];
        let mut similarity = 0f32;
        for (value, weight) in row.iter().zip(query) {
            similarity += value * weight;
        }
        let mut logit = f64::from(catalog.logit_scale * similarity);
        if let Some(rate) = species.report_rate {
            logit += FREQUENCY_WEIGHT * rate.ln();
        }
        if let Some(prior) = catalog.area_prior.get(index) {
            logit += prior;
        }
        largest = largest.max(logit);
        logits.push(logit);
    }
    let exponentials: Vec<f64> = logits.iter().map(|logit| (logit - largest).exp()).collect();
    let total: f64 = exponentials.iter().sum();
    exponentials.into_iter().map(|value| value / total).collect()
}

pub fn decision(probabilities: &[f64], species: &[BirdSpecies]) -> RankingDecision {
    assert_eq!(probabilities.len(), species.len());
    let best = probabilities
        .iter()
        .enumerate()
        .fold(0, |best, (index, probability)| {
            if *probability > probabilities[best] { index } else { best }
        });
    let top = &species[best];
    if probabilities[best] >= SPECIES_MINIMUM {
        return RankingDecision {
            level: "species".to_string(),
            label: top.common_name.clone(),
            species_code: Some(top.code.clone()),
            confidence: probabilities[best],
        };
    }
    let (genus, genus_total) = largest_group(probabilities, species, |bird| bird.genus());
    if genus_total >= GROUP_MINIMUM {
        return RankingDecision {
            level: "genus".to_string(),
            label: format!("{genus} sp."),
            species_code: None,
            confidence: genus_total,
        };
    }
    let (family, family_total) = largest_group(probabilities, species, |bird| bird.family.as_str());
    if family_total >= GROUP_MINIMUM {
        let label = species
            .iter()
            .find(|bird| bird.family == family)
            .map(|bird| bird.family_name.clone())
            .unwrap_or_else(|| family.to_string());
        return RankingDecision {
            level: "family".to_string(),
            label,
            species_code: None,
            confidence: family_total,
        };
    }
    RankingDecision {
        level: "unknown".to_string(),
        label: "Unknown bird".to_string(),
        species_code: None,
        confidence: probabilities[best],
    }
}

/// The most likely species, best first. Equal probabilities keep the earlier catalog entry.
pub fn top_candidates(probabilities: &[f64], species: &[BirdSpecies], limit: usize) -> Vec<BirdCandidate> {
    let mut indices: Vec<usize> = (0..probabilities.len().min(species.len())).collect();
    indices.sort_by(|&left, &right| {
        probabilities[right]
            .partial_cmp(&probabilities[left])
            .unwrap_or(std::cmp::Ordering::Equal)
            .then(left.cmp(&right))
    });
    indices
        .into_iter()
        .take(limit)
        .map(|index| BirdCandidate {
            code: species[index].code.clone(),
            probability: probabilities[index],
        })
        .collect()
}

fn largest_group<'a>(
    probabilities: &[f64],
    species: &'a [BirdSpecies],
    key: impl Fn(&'a BirdSpecies) -> &'a str,
) -> (&'a str, f64) {
    let mut totals: Vec<(&str, f64)> = Vec::new();
    for (bird, probability) in species.iter().zip(probabilities) {
        let group = key(bird);
        if let Some(entry) = totals.iter_mut().find(|(name, _)| *name == group) {
            entry.1 += probability;
        } else {
            totals.push((group, *probability));
        }
    }
    totals.into_iter().reduce(|best, item| if item.1 > best.1 { item } else { best }).expect("species list is not empty")
}
