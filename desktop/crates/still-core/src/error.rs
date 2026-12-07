use thiserror::Error;

#[derive(Debug, Error, PartialEq, Eq)]
pub enum LibraryError {
    #[error("could not {operation}: {message}")]
    Sqlite {
        operation: &'static str,
        message: String,
    },
    #[error("the file is not a Still photo review database")]
    NotStillDatabase,
    #[error("the photo review database uses an unsupported schema version ({0})")]
    UnsupportedSchema(i64),
    #[error("a photo review contains invalid values")]
    InvalidReview,
    #[error("this review library cannot store that photo path")]
    UnsupportedReviewPath,
    #[error("the bird identification record is invalid: {0}")]
    InvalidIdentification(String),
    #[error("the bird quality record is invalid: {0}")]
    InvalidQuality(String),
    #[error("the bird species list is invalid")]
    InvalidCatalog,
}

pub(crate) fn sqlite_error(operation: &'static str, error: rusqlite::Error) -> LibraryError {
    LibraryError::Sqlite {
        operation,
        message: error.to_string(),
    }
}
