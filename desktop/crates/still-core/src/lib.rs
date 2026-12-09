//! Review records, folder browsing, and species ranking shared by the Still Bird desktop shell.
//!
//! The SQLite reader understands the Swift app's `library.sqlite`: application
//! id `STIL`, schema versions 1 and 2, and bird-identification JSON written by
//! `JSONEncoder` (reference-date timestamps and `CGRect` arrays). A writable
//! open creates that same version 2 file when it is missing, and can update
//! `photo_reviews` without bumping `user_version`.

mod browse;
mod error;
mod identification;
mod pathutil;
mod pixels;
mod quality;
mod ranking;
mod reviews;
mod trash;

pub use browse::{BrowseError, GridThumbnail, OpenedFolder, ScannedPhoto, ThumbnailStore};
pub use error::LibraryError;
pub use identification::{
    apple_seconds, clamp_unit, encode_bird_identification, parse_bird_identification, result_id, stamp_matches,
    BirdCandidate, BirdIdentificationRecord, NormalizedBox, APPLE_REFERENCE_UNIX_SECONDS,
};
pub use pixels::{
    detection_from_outputs, padded_square, quality_crop, unit_embedding, DetectedBird, Detection, CROP_MARGIN,
    DETECTION_MINIMUM, IDENTIFY_LONG_EDGE, QUALITY_LONG_EDGE,
};
pub use quality::{
    annotate_insight, annotate_insights, exposure_score, focus_score, insight_for_file, insights_for_photos, quality_from_metrics,
    subject_size_score, BirdInsight, InsightCandidate, PhotoQuality, QualityRecord, StoredBird,
    MINIMUM_RECOMMENDATION_EXPOSURE, MINIMUM_RECOMMENDATION_FOCUS,
    MINIMUM_RECOMMENDATION_SCORE, MINIMUM_RECOMMENDATION_SUBJECT_SIZE, QUALITY_VERSION, DETECTION_RESULT_ID,
};
pub use ranking::{
    decision, load_region, probabilities, top_candidates, BirdCatalog, BirdSpecies, CatalogArea, CatalogListing, RankingDecision, FREQUENCY_WEIGHT,
    GROUP_MINIMUM, SPECIES_MINIMUM,
};
pub use pathutil::{scanned_review_path, standardized_review_path};
pub use reviews::{PhotoReview, ReviewLibrary, ReviewMark, STILL_APPLICATION_ID};
pub use browse::{created_unix_ms, is_video_extension, modified_unix_ms, VIDEO_EXTENSIONS};
pub use trash::{
    apply_removal, classify_removal, file_stamp, restore_removal, ClassifiedFile, MovedFile, RemovalReport,
    RemovalRequest, RestoreReport, RestoreRequest,
};
