use std::path::{Path, PathBuf};

use rusqlite::Connection;
use still_core::{
    annotate_insight, apple_seconds, decision, encode_bird_identification, insight_for_file, load_region,
    parse_bird_identification,
    probabilities, BirdCandidate, BirdCatalog, BirdIdentificationRecord, BirdSpecies, LibraryError, NormalizedBox,
    PhotoReview, QualityRecord, ReviewLibrary, ReviewMark, APPLE_REFERENCE_UNIX_SECONDS, QUALITY_VERSION,
    STILL_APPLICATION_ID,
};

fn scratch(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("still-core-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir.join("library.sqlite")
}

fn write_database(path: &Path, application_id: i64, user_version: i64, sql: &str) {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).unwrap();
    }
    let connection = Connection::open(path).unwrap();
    connection
        .execute_batch(&format!(
            "PRAGMA application_id = {application_id};
             PRAGMA user_version = {user_version};
             {sql}"
        ))
        .unwrap();
}

const REVIEW_TABLE: &str = "
CREATE TABLE photo_reviews (
    path TEXT PRIMARY KEY NOT NULL,
    rating INTEGER NOT NULL,
    mark TEXT NOT NULL
);
";

#[test]
fn reads_a_redacted_library_record() {
    let path = scratch("fixture");
    let payload = include_bytes!("fixtures/bird-identification.json");
    write_database(&path, STILL_APPLICATION_ID, 2, REVIEW_TABLE);
    let connection = Connection::open(&path).unwrap();
    connection
        .execute(
            "INSERT INTO photo_reviews (path, rating, mark) VALUES (?1, ?2, ?3)",
            ("/fixtures/yellow-vented-bulbul.jpg", 5, "keep"),
        )
        .unwrap();
    connection
        .execute(
            "CREATE TABLE bird_identifications (
                path TEXT PRIMARY KEY NOT NULL,
                version INTEGER NOT NULL,
                payload BLOB NOT NULL
            )",
            [],
        )
        .unwrap();
    connection
        .execute(
            "INSERT INTO bird_identifications (path, version, payload) VALUES (?1, 1, ?2)",
            ("/fixtures/yellow-vented-bulbul.jpg", payload.as_slice()),
        )
        .unwrap();
    drop(connection);

    let library = ReviewLibrary::open_read_only(&path).unwrap();
    assert_eq!(
        library.load_reviews().unwrap(),
        vec![PhotoReview {
            path: "/fixtures/yellow-vented-bulbul.jpg".to_string(),
            rating: 5,
            mark: ReviewMark::Keep,
        }]
    );
    let bird = library.first_bird_identification().unwrap().unwrap();
    assert_eq!(bird.label, "Yellow-vented Bulbul");
    assert_eq!(bird.species_code.as_deref(), Some("yevbul1"));
    assert_eq!(bird.level, "species");
    assert_eq!(bird.result_id, "sg-7e4b4f88e7dd-v1");
    assert_eq!(bird.bytes, 12_408_986);
    assert_eq!(bird.modified_at, 812_691_754.0);
    assert_eq!(bird.modified_at + APPLE_REFERENCE_UNIX_SECONDS, 1_790_998_954.0);
    let bird_box = bird.bird_box.unwrap();
    assert_eq!(bird_box.x, 0.4437255859375);
    assert_eq!(bird_box.y, 0.4632568359375);
    assert_eq!(bird_box.width, 0.110595703125);
    assert_eq!(bird_box.height, 0.290283203125);
    assert_eq!(bird.candidates.len(), 5);
    assert_eq!(bird.detector_score, 0.9091796875);
}

#[test]
fn skips_a_stale_bird_row_and_rejects_a_bad_review() {
    let path = scratch("invalid");
    write_database(&path, STILL_APPLICATION_ID, 2, REVIEW_TABLE);
    let connection = Connection::open(&path).unwrap();
    connection
        .execute(
            "INSERT INTO photo_reviews (path, rating, mark) VALUES ('/tmp/../fixtures/photo.jpg', 9, 'nope')",
            [],
        )
        .unwrap();
    connection
        .execute(
            "CREATE TABLE bird_identifications (path TEXT PRIMARY KEY, version INTEGER, payload BLOB)",
            [],
        )
        .unwrap();
    let payload = br#"{"path":"/other.jpg","bytes":1,"modifiedAt":1,"resultID":"x","level":"unknown","label":"Unknown bird","confidence":0.1,"detectorScore":0.1}"#;
    connection
        .execute(
            "INSERT INTO bird_identifications (path, version, payload) VALUES ('/fixtures/photo.jpg', 1, ?1)",
            [payload.as_slice()],
        )
        .unwrap();
    connection
        .execute(
            "INSERT INTO bird_identifications (path, version, payload) VALUES ('/fixtures/old.jpg', 99, ?1)",
            [payload.as_slice()],
        )
        .unwrap();
    drop(connection);

    let library = ReviewLibrary::open_read_only(&path).unwrap();
    assert_eq!(library.load_reviews(), Err(LibraryError::InvalidReview));
    assert_eq!(library.first_bird_identification().unwrap(), None);
    parse_bird_identification(
        include_bytes!("fixtures/bird-identification.json"),
        "/fixtures/yellow-vented-bulbul.jpg",
    )
    .expect("fixture bird identification");
}

#[test]
fn rejects_a_file_that_is_not_a_still_library() {
    let path = scratch("foreign");
    write_database(&path, 0, 2, REVIEW_TABLE);
    assert_eq!(
        ReviewLibrary::open_read_only(&path).err(),
        Some(LibraryError::NotStillDatabase)
    );
    let versioned = scratch("version");
    write_database(&versioned, STILL_APPLICATION_ID, 9, REVIEW_TABLE);
    assert_eq!(
        ReviewLibrary::open_read_only(&versioned).err(),
        Some(LibraryError::UnsupportedSchema(9))
    );
}

#[test]
fn reads_the_existing_library_when_it_is_present() {
    let path = std::env::var("STILL_LIBRARY").map(PathBuf::from).unwrap_or_else(|_| {
        let home = std::env::var("HOME").unwrap_or_default();
        PathBuf::from(home).join("Library/Application Support/Still/library.sqlite")
    });
    if !path.is_file() {
        eprintln!("skipped: no Still library at the default location");
        return;
    }
    let library = ReviewLibrary::open_read_only(&path).unwrap();
    let reviews = library.load_reviews().unwrap();
    assert!(!reviews.is_empty());
    assert!(reviews.iter().all(|review| (0..=5).contains(&review.rating)));
    let bird = library
        .first_bird_identification()
        .unwrap()
        .expect("the existing library has a readable bird identification");
    assert!(!bird.label.is_empty());
    assert!(bird.modified_at.is_finite());
    assert!(bird.path.starts_with('/'));
}

#[test]
fn saves_reviews_and_reads_them_back_from_a_new_library() {
    let path = scratch("write");
    let library = ReviewLibrary::open_read_write(&path).unwrap();
    library.save_review("/photos/../bird.jpg", 4, ReviewMark::Keep).unwrap();
    library.save_review("/photos/b.jpg", 0, ReviewMark::None).unwrap();
    library
        .save_review(r"C:\Photos\kingfisher.jpg", 5, ReviewMark::Keep)
        .unwrap();
    library
        .save_review(r"C:/Photos/nested/../a.jpg", 1, ReviewMark::None)
        .unwrap();
    library
        .save_review(r"\\nas\photos\bulbul.jpg", 2, ReviewMark::Trash)
        .unwrap();
    assert_eq!(library.review_for("/bird.jpg").unwrap().unwrap().rating, 4);
    library.save_review("/bird.jpg", 2, ReviewMark::Trash).unwrap();
    assert_eq!(
        library.save_review("photos/a.jpg", 1, ReviewMark::Keep).unwrap_err(),
        LibraryError::InvalidReview
    );
    assert_eq!(
        library.save_review("/photos/a.jpg", 9, ReviewMark::Keep).unwrap_err(),
        LibraryError::InvalidReview
    );
    drop(library);

    let library = ReviewLibrary::open_read_only(&path).unwrap();
    let mut reviews = library.load_reviews().unwrap();
    reviews.sort_by(|left, right| left.path.cmp(&right.path));
    assert_eq!(
        reviews,
        vec![
            PhotoReview {
                path: "/bird.jpg".to_string(),
                rating: 2,
                mark: ReviewMark::Trash,
            },
            PhotoReview {
                path: "/photos/b.jpg".to_string(),
                rating: 0,
                mark: ReviewMark::None,
            },
            PhotoReview {
                path: r"C:\Photos\a.jpg".to_string(),
                rating: 1,
                mark: ReviewMark::None,
            },
            PhotoReview {
                path: r"C:\Photos\kingfisher.jpg".to_string(),
                rating: 5,
                mark: ReviewMark::Keep,
            },
            PhotoReview {
                path: r"\\nas\photos\bulbul.jpg".to_string(),
                rating: 2,
                mark: ReviewMark::Trash,
            },
        ]
    );
}

#[test]
fn updates_an_existing_mac_library_and_rejects_a_windows_key_there() {
    let path = scratch("adopt");
    write_database(
        &path,
        STILL_APPLICATION_ID,
        2,
        "CREATE TABLE photo_reviews (
            path TEXT PRIMARY KEY NOT NULL CHECK(length(path) > 0 AND substr(path, 1, 1) = '/'),
            rating INTEGER NOT NULL CHECK(typeof(rating) = 'integer' AND rating BETWEEN 0 AND 5),
            mark TEXT NOT NULL CHECK(mark IN ('none', 'keep', 'trash'))
        );",
    );
    let connection = Connection::open(&path).unwrap();
    connection
        .execute(
            "INSERT INTO photo_reviews (path, rating, mark) VALUES ('/photos/a.jpg', 1, 'none')",
            [],
        )
        .unwrap();
    drop(connection);

    let library = ReviewLibrary::open_read_write(&path).unwrap();
    library.save_review("/photos/a.jpg", 5, ReviewMark::Keep).unwrap();
    assert_eq!(
        library.save_review(r"C:\Photos\a.jpg", 1, ReviewMark::None).unwrap_err(),
        LibraryError::UnsupportedReviewPath
    );
    drop(library);

    let library = ReviewLibrary::open_read_only(&path).unwrap();
    assert_eq!(
        library.load_reviews().unwrap(),
        vec![PhotoReview {
            path: "/photos/a.jpg".to_string(),
            rating: 5,
            mark: ReviewMark::Keep,
        }]
    );
}

#[test]
fn refuses_to_rewrite_a_file_that_is_not_a_still_library() {
    let foreign = scratch("foreign-write");
    write_database(&foreign, 0, 2, REVIEW_TABLE);
    assert_eq!(
        ReviewLibrary::open_read_write(&foreign).err(),
        Some(LibraryError::NotStillDatabase)
    );
    let versioned = scratch("version-write");
    write_database(&versioned, STILL_APPLICATION_ID, 9, REVIEW_TABLE);
    assert_eq!(
        ReviewLibrary::open_read_write(&versioned).err(),
        Some(LibraryError::UnsupportedSchema(9))
    );
}

#[test]
fn ranking_matches_the_shared_fixture_and_southeast_asia_catalog() {
    let fixture: serde_json::Value =
        serde_json::from_slice(include_bytes!("fixtures/ranking-cases.json")).unwrap();
    for key in ["embedding", "unweighted"] {
        let case = &fixture[key];
        let catalog = catalog_from_case(case);
        let query: Vec<f32> = case["query"].as_array().unwrap().iter().map(|value| value.as_f64().unwrap() as f32).collect();
        let actual = probabilities(&query, &catalog);
        let expected: Vec<f64> = case["probabilities"].as_array().unwrap().iter().map(|value| value.as_f64().unwrap()).collect();
        assert_eq!(actual.len(), expected.len());
        for (left, right) in actual.iter().zip(&expected) {
            assert!((left - right).abs() < 1e-9, "{key}: {left} != {right}");
        }
        let ranked = decision(&actual, &catalog.species);
        assert_eq!(ranked.level, case["level"].as_str().unwrap());
        assert_eq!(ranked.label, case["label"].as_str().unwrap());
        assert_eq!(ranked.species_code.as_deref(), case["speciesCode"].as_str());
    }
    for case in fixture["decisions"].as_array().unwrap() {
        let species = species_from_value(&case["species"]);
        let probs: Vec<f64> = case["probabilities"].as_array().unwrap().iter().map(|value| value.as_f64().unwrap()).collect();
        let ranked = decision(&probs, &species);
        assert_eq!(ranked.level, case["level"].as_str().unwrap(), "{}", case["name"]);
        assert_eq!(ranked.label, case["label"].as_str().unwrap(), "{}", case["name"]);
        assert_eq!(ranked.species_code.as_deref(), case["speciesCode"].as_str(), "{}", case["name"]);
        assert!((ranked.confidence - case["confidence"].as_f64().unwrap()).abs() < 1e-12);
    }

    let saved = BirdIdentificationRecord {
        path: "/photos/a.jpg".to_string(),
        bytes: 1200,
        modified_at: apple_seconds(1_700_000_000_000),
        result_id: "sg-7e4b4f88e7dd-v1".to_string(),
        level: "species".to_string(),
        label: "Yellow-vented Bulbul".to_string(),
        species_code: Some("yevbul1".to_string()),
        confidence: 0.99,
        candidates: vec![BirdCandidate {
            code: "yevbul1".to_string(),
            probability: 0.99,
        }],
        bird_box: Some(NormalizedBox {
            x: 0.2,
            y: 0.3,
            width: 0.4,
            height: 0.5,
        }),
        detector_score: 0.91,
        selected_species: None,
        model_result: None,
    };
    let parsed = parse_bird_identification(&encode_bird_identification(&saved).unwrap(), &saved.path).unwrap();
    assert_eq!(parsed, saved);

    let directory = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../region-packs/southeast-asia-350ccbff88cf");
    let catalog = load_region(&directory, "southeast-asia", None).unwrap();
    assert_eq!(catalog.id, "southeast-asia-350ccbff88cf");
    assert_eq!(catalog.embedding_size, 768);
    assert!(catalog.species.len() > 500);
    let probs = probabilities(&vec![0.0; catalog.embedding_size], &catalog);
    let total: f64 = probs.iter().sum();
    assert!((total - 1.0).abs() < 1e-6);
    assert!(probs.iter().all(|probability| probability.is_finite()));
    assert!(!decision(&probs, &catalog.species).label.is_empty());
}

#[test]
fn an_area_ranks_the_packs_species_by_its_own_record_counts() {
    let directory = scratch("areas").parent().unwrap().to_path_buf();
    let species = |code: &str| serde_json::json!({
        "code": code, "commonName": code, "scientificName": format!("Genus {code}"), "family": "Family", "familyName": "Birds",
    });
    let pack = |stem: &str, laos: &[u64]| {
        let catalog = serde_json::json!({
            "id": "pack-1", "region": "Southeast Asia", "logitScale": 100.0, "embeddingSize": 2,
            "species": [species("common"), species("scarce"), species("absent")],
            "areas": [
                { "id": "thailand", "name": "Thailand", "counts": [997, 1, 0] },
                { "id": "laos", "name": "Laos", "counts": laos },
            ],
        });
        std::fs::write(directory.join(format!("{stem}.json")), catalog.to_string()).unwrap();
        // Every species matches the photo equally, so only the record counts separate them.
        let vectors: Vec<u8> = [1f32, 0.0, 1.0, 0.0, 1.0, 0.0].iter().flat_map(|value| value.to_le_bytes()).collect();
        std::fs::write(directory.join(format!("{stem}-embeddings.bin")), vectors).unwrap();
    };
    pack("pack", &[0, 0, 2]);
    let expect = |area: Option<&str>, id: &str, weights: [f64; 3]| {
        let catalog = load_region(&directory, "pack", area).unwrap();
        assert_eq!(catalog.id, id);
        let ranked = probabilities(&[1.0, 0.0], &catalog);
        for (probability, weight) in ranked.iter().zip(weights) {
            assert!((probability - weight.sqrt() / weights.map(f64::sqrt).iter().sum::<f64>()).abs() < 1e-12);
        }
    };
    // Shares with half a record added to each species, so one never recorded in Thailand stays possible.
    let thailand = [997.5 / 999.5, 1.5 / 999.5, 0.5 / 999.5];
    let laos = [0.5 / 3.5, 0.5 / 3.5, 2.5 / 3.5];
    expect(Some("thailand"), "pack-1.thailand", thailand);
    expect(Some("laos"), "pack-1.laos", laos);
    // Without a country, Laos counts as much as Thailand despite its few records.
    expect(None, "pack-1", [0, 1, 2].map(|index| (thailand[index] + laos[index]) / 2.0));

    let listing = BirdCatalog::load_listing(&directory, "pack").unwrap();
    assert_eq!(listing.areas.iter().map(|area| area.id.as_str()).collect::<Vec<_>>(), ["thailand", "laos"]);
    let area = listing.clone().in_area("thailand").unwrap();
    assert_eq!((area.id.as_str(), area.region.as_str()), ("pack-1.thailand", "Thailand"));
    assert!(listing.in_area("vietnam").is_none());

    assert_eq!(load_region(&directory, "pack", Some("vietnam")).err(), Some(LibraryError::InvalidCatalog));
    pack("miscounted", &[1, 2]);
    for area in [None, Some("thailand")] {
        assert_eq!(load_region(&directory, "miscounted", area).err(), Some(LibraryError::InvalidCatalog));
    }
}

#[test]
fn saves_a_bird_result_and_hides_it_when_the_file_changes() {
    let path = scratch("birds");
    let library = ReviewLibrary::open_read_write(&path).unwrap();
    let box_ = NormalizedBox {
        x: 0.2,
        y: 0.3,
        width: 0.4,
        height: 0.5,
    };
    let record = BirdIdentificationRecord {
        path: "/photos/a.jpg".to_string(),
        bytes: 1200,
        modified_at: apple_seconds(1_700_000_000_000),
        result_id: "sg-7e4b4f88e7dd-v1".to_string(),
        level: "species".to_string(),
        label: "Yellow-vented Bulbul".to_string(),
        species_code: Some("yevbul1".to_string()),
        confidence: 0.99,
        candidates: vec![BirdCandidate {
            code: "yevbul1".to_string(),
            probability: 0.99,
        }],
        bird_box: Some(box_.clone()),
        detector_score: 0.91,
        selected_species: None,
        model_result: None,
    };
    let quality = QualityRecord {
        path: record.path.clone(),
        bytes: record.bytes,
        modified_at: record.modified_at,
        analysis_version: QUALITY_VERSION,
        bird_box: Some(box_),
        score: 92,
        focus_score: 95,
        exposure_score: 90,
        subject_size_score: 80,
        uses_bird_crop: true,
    };
    library.save_bird_cache(&record, Some(&quality)).unwrap();
    drop(library);

    let library = ReviewLibrary::open_read_only(&path).unwrap();
    let stored = library.load_bird_cache().unwrap();
    assert_eq!(stored.len(), 1);
    assert_eq!(library.bird_cache_for_path(&record.path).unwrap().as_ref(), Some(&stored[0]));
    assert!(library.bird_cache_for_path("/photos/missing.jpg").unwrap().is_none());
    let insight = insight_for_file(&stored[0], 1200, 1_700_000_000_000).unwrap();
    assert_eq!(insight.label, "Yellow-vented Bulbul");
    assert_eq!(insight.quality_score, Some(92));
    assert_eq!(insight.species_code.as_deref(), Some("yevbul1"));
    assert_eq!(insight.candidates.len(), 1);
    assert!(insight.scientific_name.is_none());
    assert!(insight.recommended);
    assert!(!insight.recommended_delete);
    assert!(insight.delete_reasons.is_empty());
    let mut named = insight.clone();
    annotate_insight(
        &mut named,
        &[BirdSpecies {
            code: "yevbul1".to_string(),
            common_name: "Yellow-vented Bulbul".to_string(),
            scientific_name: "Pycnonotus goiavier".to_string(),
            family: "Pycnonotidae".to_string(),
            family_name: "Bulbuls".to_string(),
            report_rate: None,
        }],
    );
    assert_eq!(named.scientific_name.as_deref(), Some("Pycnonotus goiavier"));
    assert_eq!(named.candidates[0].label, "Yellow-vented Bulbul");
    assert_eq!(named.candidates[0].scientific_name, "Pycnonotus goiavier");
    assert!(insight_for_file(&stored[0], 1201, 1_700_000_000_000).is_none());
    drop(library);

    let library = ReviewLibrary::open_read_write(&path).unwrap();
    let mut cleared = record;
    cleared.level = "noBird".to_string();
    cleared.label = "No bird found".to_string();
    cleared.species_code = None;
    cleared.confidence = 0.0;
    cleared.candidates.clear();
    cleared.bird_box = None;
    library.save_bird_cache(&cleared, None).unwrap();
    let stored = library.load_bird_cache().unwrap();
    assert_eq!(stored[0].identification.level, "noBird");
    assert!(stored[0].quality.is_none());
}

fn catalog_from_case(case: &serde_json::Value) -> BirdCatalog {
    let species = species_from_value(&case["species"]);
    let embeddings = case["embeddings"]
        .as_array()
        .unwrap()
        .iter()
        .map(|value| value.as_f64().unwrap() as f32)
        .collect();
    BirdCatalog::try_new(
        "fixture",
        case["logitScale"].as_f64().unwrap() as f32,
        case["embeddingSize"].as_u64().unwrap() as usize,
        species,
        embeddings,
    )
    .unwrap()
}

fn species_from_value(value: &serde_json::Value) -> Vec<BirdSpecies> {
    serde_json::from_value(value.clone()).unwrap()
}

#[test]
fn a_manual_species_stays_on_top_of_later_model_results() {
    let library = ReviewLibrary::open_read_write(&scratch("manual-species")).unwrap();
    let path = if cfg!(windows) { "C:\\photos\\heron.jpg" } else { "/photos/heron.jpg" };
    let modified_at = apple_seconds(1_700_000_000_000);
    let model = |label: &str, code: &str, probability: f64| BirdIdentificationRecord {
        path: path.to_string(),
        bytes: 2048,
        modified_at,
        result_id: "sg-test-v1".to_string(),
        level: "species".to_string(),
        label: label.to_string(),
        species_code: Some(code.to_string()),
        confidence: probability,
        candidates: vec![BirdCandidate { code: code.to_string(), probability }],
        bird_box: None,
        detector_score: 0.9,
        selected_species: None,
        model_result: None,
    };
    library.save_bird_cache(&model("Little Egret", "litegr", 0.7), None).unwrap();
    let heron = BirdSpecies {
        code: "grehe1".into(),
        common_name: "Grey Heron".into(),
        scientific_name: "Ardea cinerea".into(),
        family: "ardeid1".into(),
        family_name: "Herons".into(),
        report_rate: Some(0.4),
    };
    let previous = library.bird_identification(path).unwrap();
    let choice = BirdIdentificationRecord::choosing(&heron, path, 2048, modified_at, "sg-test-v1", previous.as_ref());
    let saved = library.save_bird_choice(&choice).unwrap();
    assert_eq!(saved.label, "Grey Heron");
    assert!(saved.model_result.is_some());

    // Identifying again keeps the person's choice and refreshes the model result under it.
    let kept = library.save_bird_cache(&model("Great Egret", "greegr", 0.8), None).unwrap();
    assert!(kept.is_manual());
    assert_eq!(kept.species_code.as_deref(), Some("grehe1"));
    assert_eq!(kept.automatic().unwrap().label, "Great Egret");

    // The row reads back the way the Swift app writes it.
    let reread = library.bird_identification(path).unwrap().unwrap();
    assert_eq!(reread, kept);

    let restored = library.clear_bird_choice(path, 2048, modified_at).unwrap().unwrap();
    assert!(!restored.is_manual());
    assert_eq!(restored.label, "Great Egret");
    assert!(library.clear_bird_choice(path, 2048, modified_at).is_err(), "there is no choice left to clear");
}

#[test]
fn legacy_library_adds_folder_regions_without_confirming_defaults_or_changing_reviews() {
    let path = scratch("folder-regions-migration");
    write_database(&path, STILL_APPLICATION_ID, 2, REVIEW_TABLE);
    Connection::open(&path).unwrap().execute(
        "INSERT INTO photo_reviews VALUES ('/A/bird.jpg', 5, 'keep')", [],
    ).unwrap();
    let library = ReviewLibrary::open_read_write(&path).unwrap();
    assert_eq!(library.folder_bird_region("/A").unwrap(), None);
    library.set_folder_bird_region("/A", "singapore").unwrap();
    library.set_folder_bird_region("/B", "sichuan").unwrap();
    library.set_folder_bird_region("/A", "malaysia").unwrap();
    drop(library);
    let reopened = ReviewLibrary::open_read_write(&path).unwrap();
    assert_eq!(reopened.folder_bird_region("/A").unwrap().as_deref(), Some("malaysia"));
    assert_eq!(reopened.folder_bird_region("/B").unwrap().as_deref(), Some("sichuan"));
    assert_eq!(reopened.folder_bird_region("/C").unwrap(), None);
    assert_eq!(reopened.load_reviews().unwrap(), vec![PhotoReview {
        path: "/A/bird.jpg".into(), rating: 5, mark: ReviewMark::Keep,
    }]);
}
