use std::collections::{HashMap, HashSet};
use std::path::Path;

use rusqlite::{params, Connection, OpenFlags, OptionalExtension};

use crate::error::{sqlite_error, LibraryError};
use crate::identification::{encode_bird_identification, parse_bird_identification, BirdIdentificationRecord};
use crate::pathutil::standardized_review_path;
use crate::quality::{encode_quality, parse_quality, QualityRecord, StoredBird};

/// `PRAGMA application_id` for `library.sqlite`. The bytes spell STIL.
pub const STILL_APPLICATION_ID: i64 = 0x5354494C;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReviewMark {
    None,
    Keep,
    Trash,
}

impl ReviewMark {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Keep => "keep",
            Self::Trash => "trash",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "none" => Some(Self::None),
            "keep" => Some(Self::Keep),
            "trash" => Some(Self::Trash),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PhotoReview {
    pub path: String,
    pub rating: u8,
    pub mark: ReviewMark,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VersionedReview {
    pub rating: u8,
    pub mark: ReviewMark,
    pub revision: String,
}

/// A Still photo-review database.
///
/// `open_read_only` never writes. `open_read_write` creates a version 2 file
/// when the path is missing, and updates `photo_reviews` on an existing
/// version 1 or 2 file without changing `user_version`. That keeps the Swift
/// app able to open the same library.
pub struct ReviewLibrary {
    connection: Connection,
}

impl ReviewLibrary {
    pub fn open_read_only(path: &Path) -> Result<Self, LibraryError> {
        let connection = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(|error| sqlite_error("open the photo review database", error))?;
        connection
            .busy_timeout(std::time::Duration::from_secs(5))
            .map_err(|error| sqlite_error("configure the photo review database", error))?;
        let application_id = pragma(&connection, "application_id")?;
        let user_version = pragma(&connection, "user_version")?;
        if application_id != STILL_APPLICATION_ID {
            return Err(LibraryError::NotStillDatabase);
        }
        if !(1..=2).contains(&user_version) {
            return Err(LibraryError::UnsupportedSchema(user_version));
        }
        probe(
            &connection,
            "SELECT path, rating, mark FROM photo_reviews LIMIT 0",
            "validate the photo review table",
        )?;
        Ok(Self { connection })
    }

    /// Open or create a review database for saving ratings and marks.
    pub fn open_read_write(path: &Path) -> Result<Self, LibraryError> {
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent).map_err(|error| LibraryError::Sqlite {
                    operation: "create the photo review folder",
                    message: error.to_string(),
                })?;
            }
        }
        let connection = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE,
        )
        .map_err(|error| sqlite_error("open the photo review database", error))?;
        connection
            .busy_timeout(std::time::Duration::from_secs(5))
            .map_err(|error| sqlite_error("configure the photo review database", error))?;
        initialize_writable(&connection)?;
        // Triggers cover every writer, including the desktop and legacy clients.
        connection.execute_batch(ENSURE_REVIEW_REVISIONS)
            .map_err(|error| sqlite_error("initialize review revisions", error))?;
        connection.execute_batch("CREATE TABLE IF NOT EXISTS folder_bird_regions (path TEXT PRIMARY KEY NOT NULL, region TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS opened_folders (path TEXT PRIMARY KEY NOT NULL);")
            .map_err(|error| sqlite_error("initialize folder bird regions", error))?;
        Ok(Self { connection })
    }

    pub fn has_opened_folder(&self, path: &str) -> Result<bool, LibraryError> {
        self.connection.query_row("SELECT EXISTS(SELECT 1 FROM opened_folders WHERE path = ?1)", [path], |row| row.get(0))
            .map_err(|error| sqlite_error("read opened folders", error))
    }

    pub fn mark_folder_opened(&self, path: &str) -> Result<(), LibraryError> {
        self.connection.execute("INSERT OR IGNORE INTO opened_folders (path) VALUES (?1)", [path])
            .map_err(|error| sqlite_error("remember opened folder", error))?;
        Ok(())
    }

    pub fn folder_bird_region(&self, path: &str) -> Result<Option<String>, LibraryError> {
        self.connection.query_row("SELECT region FROM folder_bird_regions WHERE path = ?1", [path], |row| row.get(0))
            .optional().map_err(|error| sqlite_error("read folder bird region", error))
    }

    pub fn set_folder_bird_region(&self, path: &str, region: &str) -> Result<(), LibraryError> {
        self.connection.execute("INSERT INTO folder_bird_regions (path, region) VALUES (?1, ?2) ON CONFLICT(path) DO UPDATE SET region = excluded.region", [path, region])
            .map_err(|error| sqlite_error("save folder bird region", error))?;
        Ok(())
    }

    pub fn load_reviews(&self) -> Result<Vec<PhotoReview>, LibraryError> {
        let mut statement = self
            .connection
            .prepare("SELECT path, rating, mark FROM photo_reviews")
            .map_err(|error| sqlite_error("read photo reviews", error))?;
        let mut rows = statement
            .query([])
            .map_err(|error| sqlite_error("read photo reviews", error))?;
        let mut reviews = Vec::new();
        let mut seen = HashSet::new();
        while let Some(row) = rows
            .next()
            .map_err(|error| sqlite_error("read photo reviews", error))?
        {
            let path: String = row
                .get(0)
                .map_err(|_| LibraryError::InvalidReview)?;
            let rating: i64 = row.get(1).map_err(|_| LibraryError::InvalidReview)?;
            let mark: String = row.get(2).map_err(|_| LibraryError::InvalidReview)?;
            if !(0..=5).contains(&rating) {
                return Err(LibraryError::InvalidReview);
            }
            let Some(mark) = ReviewMark::parse(&mark) else {
                return Err(LibraryError::InvalidReview);
            };
            let Some(canonical) = standardized_review_path(&path) else {
                return Err(LibraryError::InvalidReview);
            };
            if canonical != path || !seen.insert(path.clone()) {
                return Err(LibraryError::InvalidReview);
            }
            reviews.push(PhotoReview {
                path,
                rating: u8::try_from(rating).map_err(|_| LibraryError::InvalidReview)?,
                mark,
            });
        }
        Ok(reviews)
    }

    /// The saved review for one path, or `None` when that photo has no row.
    pub fn review_for(&self, path: &str) -> Result<Option<PhotoReview>, LibraryError> {
        let Some(path) = standardized_review_path(path) else {
            return Err(LibraryError::InvalidReview);
        };
        let mut statement = self
            .connection
            .prepare("SELECT rating, mark FROM photo_reviews WHERE path = ?1")
            .map_err(|error| sqlite_error("read a photo review", error))?;
        let mut rows = statement
            .query(params![path])
            .map_err(|error| sqlite_error("read a photo review", error))?;
        let Some(row) = rows
            .next()
            .map_err(|error| sqlite_error("read a photo review", error))?
        else {
            return Ok(None);
        };
        let rating: i64 = row.get(0).map_err(|_| LibraryError::InvalidReview)?;
        let mark: String = row.get(1).map_err(|_| LibraryError::InvalidReview)?;
        if !(0..=5).contains(&rating) {
            return Err(LibraryError::InvalidReview);
        }
        let Some(mark) = ReviewMark::parse(&mark) else {
            return Err(LibraryError::InvalidReview);
        };
        Ok(Some(PhotoReview {
            path,
            rating: u8::try_from(rating).map_err(|_| LibraryError::InvalidReview)?,
            mark,
        }))
    }

    /// Insert or replace one review. A zero rating and `none` mark stay as a
    /// row, matching the Swift app, so a cleared decision is not filled back
    /// in by a later legacy import.
    pub fn save_review(&self, path: &str, rating: u8, mark: ReviewMark) -> Result<(), LibraryError> {
        if rating > 5 {
            return Err(LibraryError::InvalidReview);
        }
        let Some(path) = standardized_review_path(path) else {
            return Err(LibraryError::InvalidReview);
        };
        immediate(&self.connection, "save a photo review")?;
        let saved = self
            .connection
            .execute(
                "INSERT INTO photo_reviews (path, rating, mark) VALUES (?1, ?2, ?3)
                 ON CONFLICT(path) DO UPDATE SET rating = excluded.rating, mark = excluded.mark",
                params![path, i64::from(rating), mark.as_str()],
            )
            .map(|_| ())
            .map_err(|error| map_save_error(error, &path));
        finish(&self.connection, saved, "save a photo review")
    }

    pub fn versioned_review(&self, path: &str) -> Result<VersionedReview, LibraryError> {
        let path = standardized_review_path(path).ok_or(LibraryError::InvalidReview)?;
        self.connection.query_row(
            "SELECT COALESCE(r.rating, 0), COALESCE(r.mark, 'none'), COALESCE(v.revision, '0')
             FROM (SELECT ?1 AS path) p LEFT JOIN photo_reviews r ON r.path = p.path
             LEFT JOIN review_revisions v ON v.path = p.path",
            params![path], |row| Ok((row.get::<_, u8>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?)),
        ).map_err(|error| sqlite_error("read review revision", error))
            .and_then(|(rating, mark, revision)| Ok(VersionedReview {
                rating, mark: ReviewMark::parse(&mark).ok_or(LibraryError::InvalidReview)?, revision,
            }))
    }

    pub fn versioned_reviews(&self, paths: &[String]) -> Result<Vec<VersionedReview>, LibraryError> {
        self.connection.execute_batch("BEGIN DEFERRED")
            .map_err(|error| sqlite_error("read photo review snapshot", error))?;
        let result = paths.iter().map(|path| self.versioned_review(path)).collect();
        finish(&self.connection, result, "read photo review snapshot")
    }

    /// Compare and merge while holding SQLite's write lock.
    pub fn patch_review(&self, path: &str, revision: &str, rating: Option<u8>, favorite: Option<bool>, trashed: Option<bool>)
        -> Result<(bool, VersionedReview), LibraryError>
    {
        if (trashed.is_some() && favorite.is_some()) || rating.is_some_and(|r| r > 5) || (rating.is_none() && favorite.is_none() && trashed.is_none()) {
            return Err(LibraryError::InvalidReview);
        }
        let path = standardized_review_path(path).ok_or(LibraryError::InvalidReview)?;
        immediate(&self.connection, "merge a photo review")?;
        let result = (|| {
            let current = self.versioned_review(&path)?;
            if current.revision != revision || (current.mark == ReviewMark::Trash && favorite == Some(true)) {
                return Ok((true, current));
            }
            let mark = if trashed == Some(true) { ReviewMark::Trash }
            else if trashed == Some(false) && current.mark == ReviewMark::Trash { ReviewMark::None }
            else if current.mark == ReviewMark::Trash { ReviewMark::Trash } else {
                match favorite { Some(true) => ReviewMark::Keep, Some(false) => ReviewMark::None, None => current.mark }
            };
            self.connection.execute(
                "INSERT INTO photo_reviews (path, rating, mark) VALUES (?1, ?2, ?3)
                 ON CONFLICT(path) DO UPDATE SET rating = excluded.rating, mark = excluded.mark",
                params![path, rating.unwrap_or(current.rating), mark.as_str()],
            ).map_err(|error| map_save_error(error, &path))?;
            Ok((false, self.versioned_review(&path)?))
        })();
        finish(&self.connection, result, "merge a photo review")
    }

    /// The first cached bird identification the Swift app would still accept.
    /// Older or damaged rows are skipped, the same way `loadBirdIdentifications` skips them.
    pub fn first_bird_identification(&self) -> Result<Option<BirdIdentificationRecord>, LibraryError> {
        if !table_exists(&self.connection, "bird_identifications")? {
            return Ok(None);
        }
        let mut statement = self
            .connection
            .prepare("SELECT path, version, payload FROM bird_identifications")
            .map_err(|error| sqlite_error("read bird identifications", error))?;
        let mut rows = statement
            .query([])
            .map_err(|error| sqlite_error("read bird identifications", error))?;
        while let Some(row) = rows
            .next()
            .map_err(|error| sqlite_error("read bird identifications", error))?
        {
            let Ok(path) = row.get::<_, String>(0) else { continue };
            let Ok(version) = row.get::<_, i64>(1) else { continue };
            if version != 1 {
                continue;
            }
            let Ok(payload) = row.get::<_, Vec<u8>>(2) else { continue };
            if let Ok(record) = parse_bird_identification(&payload, &path) {
                return Ok(Some(record));
            }
        }
        Ok(None)
    }

    /// Cached identifications the current file stamp can still show.
    /// Damaged rows and unknown versions are skipped.
    pub fn load_bird_cache(&self) -> Result<Vec<StoredBird>, LibraryError> {
        if !table_exists(&self.connection, "bird_identifications")? {
            return Ok(Vec::new());
        }
        let mut qualities = HashMap::new();
        if table_exists(&self.connection, "bird_photo_quality")? {
            let mut statement = self
                .connection
                .prepare("SELECT path, version, payload FROM bird_photo_quality")
                .map_err(|error| sqlite_error("read bird quality", error))?;
            let mut rows = statement.query([]).map_err(|error| sqlite_error("read bird quality", error))?;
            while let Some(row) = rows.next().map_err(|error| sqlite_error("read bird quality", error))? {
                let Ok(path) = row.get::<_, String>(0) else { continue };
                let Ok(version) = row.get::<_, i64>(1) else { continue };
                if version != crate::quality::QUALITY_VERSION {
                    continue;
                }
                let Ok(payload) = row.get::<_, Vec<u8>>(2) else { continue };
                if let Ok(record) = parse_quality(&payload, &path) {
                    qualities.insert(path, record);
                }
            }
        }
        let mut statement = self
            .connection
            .prepare("SELECT path, version, payload FROM bird_identifications")
            .map_err(|error| sqlite_error("read bird identifications", error))?;
        let mut rows = statement
            .query([])
            .map_err(|error| sqlite_error("read bird identifications", error))?;
        let mut stored = Vec::new();
        while let Some(row) = rows.next().map_err(|error| sqlite_error("read bird identifications", error))? {
            let Ok(path) = row.get::<_, String>(0) else { continue };
            let Ok(version) = row.get::<_, i64>(1) else { continue };
            if version != 1 {
                continue;
            }
            let Ok(payload) = row.get::<_, Vec<u8>>(2) else { continue };
            let Ok(identification) = parse_bird_identification(&payload, &path) else {
                continue;
            };
            let quality = qualities.remove(&path);
            stored.push(StoredBird { identification, quality });
        }
        Ok(stored)
    }

    /// Carry reviews and cached results to the new paths of files Still moved, in order,
    /// like `movePaths`. Reviews move together or not at all; each cache moves in its own
    /// transaction and a cache that can't move is dropped, so it never blocks the reviews.
    pub fn move_paths(&self, moves: &[(String, String)]) -> Result<(), LibraryError> {
        if moves.is_empty() {
            return Ok(());
        }
        let mut standardized = Vec::with_capacity(moves.len());
        for (from, to) in moves {
            let (Some(from), Some(to)) = (standardized_review_path(from), standardized_review_path(to)) else {
                return Err(LibraryError::InvalidReview);
            };
            standardized.push((from, to));
        }
        immediate(&self.connection, "move photo reviews")?;
        let moved = (|| -> Result<(), LibraryError> {
            for (from, to) in &standardized {
                self.connection
                    .execute("DELETE FROM photo_reviews WHERE path = ?1", params![to])
                    .map_err(|error| sqlite_error("move a photo review", error))?;
                self.connection
                    .execute("UPDATE photo_reviews SET path = ?1 WHERE path = ?2", params![to, from])
                    .map_err(|error| sqlite_error("move a photo review", error))?;
            }
            Ok(())
        })();
        finish(&self.connection, moved, "move photo reviews")?;
        for table in ["photo_analysis", "bird_identifications", "bird_photo_quality"] {
            if !table_exists(&self.connection, table)? {
                continue;
            }
            if immediate(&self.connection, "move cached results").is_err() {
                continue;
            }
            let moved = self.move_cached(table, &standardized);
            let _ = finish(&self.connection, moved, "move cached results");
        }
        Ok(())
    }

    /// Cached payloads record their own path, so each one is rewritten rather than renamed.
    fn move_cached(&self, table: &str, moves: &[(String, String)]) -> Result<(), LibraryError> {
        for (from, to) in moves {
            let row = self
                .connection
                .query_row(&format!("SELECT version, payload FROM {table} WHERE path = ?1"), params![from], |row| {
                    Ok((row.get::<_, i64>(0)?, row.get::<_, Vec<u8>>(1)?))
                })
                .optional()
                .map_err(|error| sqlite_error("move cached results", error))?;
            for path in [to, from] {
                self.connection
                    .execute(&format!("DELETE FROM {table} WHERE path = ?1"), params![path])
                    .map_err(|error| sqlite_error("move cached results", error))?;
            }
            let Some((version, payload)) = row else { continue };
            let Ok(serde_json::Value::Object(mut object)) = serde_json::from_slice::<serde_json::Value>(&payload) else {
                continue;
            };
            object.insert("path".into(), serde_json::Value::String(to.clone()));
            let Ok(payload) = serde_json::to_vec(&object) else { continue };
            self.connection
                .execute(
                    &format!("INSERT INTO {table} (path, version, payload) VALUES (?1, ?2, ?3)"),
                    params![to, version, payload],
                )
                .map_err(|error| sqlite_error("move cached results", error))?;
        }
        Ok(())
    }

    /// The saved identification for one review path, if the Swift app would still accept it.
    pub fn bird_identification(&self, path: &str) -> Result<Option<BirdIdentificationRecord>, LibraryError> {
        if !table_exists(&self.connection, "bird_identifications")? {
            return Ok(None);
        }
        let row = self
            .connection
            .query_row(
                "SELECT version, payload FROM bird_identifications WHERE path = ?1",
                params![path],
                |row| Ok((row.get::<_, i64>(0)?, row.get::<_, Vec<u8>>(1)?)),
            )
            .optional()
            .map_err(|error| sqlite_error("read a bird identification", error))?;
        Ok(match row {
            Some((1, payload)) => parse_bird_identification(&payload, path).ok(),
            _ => None,
        })
    }

    /// Read just one photo's cache when completing another analysis mode.
    pub fn bird_cache_for_path(&self, path: &str) -> Result<Option<StoredBird>, LibraryError> {
        let Some(identification) = self.bird_identification(path)? else { return Ok(None) };
        let quality = if table_exists(&self.connection, "bird_photo_quality")? {
            let row = self.connection.query_row(
                "SELECT version, payload FROM bird_photo_quality WHERE path = ?1",
                params![path],
                |row| Ok((row.get::<_, i64>(0)?, row.get::<_, Vec<u8>>(1)?)),
            ).optional().map_err(|error| sqlite_error("read bird quality", error))?;
            row.filter(|(version, _)| *version == crate::quality::QUALITY_VERSION)
                .and_then(|(_, payload)| parse_quality(&payload, path).ok())
        } else { None };
        Ok(Some(StoredBird { identification, quality }))
    }

    /// Write one identification and its quality score. A missing quality row is
    /// removed so an earlier bird score cannot survive a later "no bird" result.
    /// A manual species choice for the same unchanged file stays on top, with the
    /// new model result saved underneath it. Returns what was written.
    pub fn save_bird_cache(
        &self,
        record: &BirdIdentificationRecord,
        quality: Option<&QualityRecord>,
    ) -> Result<BirdIdentificationRecord, LibraryError> {
        self.write_bird(record, Some(quality))
    }

    /// Save a person's species choice, leaving the quality score alone.
    pub fn save_bird_choice(&self, record: &BirdIdentificationRecord) -> Result<BirdIdentificationRecord, LibraryError> {
        if !record.is_manual() {
            return Err(LibraryError::InvalidIdentification("the selection has no species".to_string()));
        }
        self.write_bird(record, None)
    }

    /// Clear an unchanged photo's manual choice, restoring the model result saved under it,
    /// or removing the row when there is none. Mirrors `clearManualBirdSelection`.
    pub fn clear_bird_choice(&self, path: &str, bytes: i64, modified_at: f64) -> Result<Option<BirdIdentificationRecord>, LibraryError> {
        immediate(&self.connection, "clear the manual bird selection")?;
        let cleared = (|| -> Result<Option<BirdIdentificationRecord>, LibraryError> {
            let previous = self.bird_identification(path)?;
            let Some(previous) = previous.filter(|previous| {
                previous.is_manual() && previous.bytes == bytes && (previous.modified_at - modified_at).abs() < 2.0
            }) else {
                return Err(LibraryError::InvalidIdentification(
                    "The manual bird selection has changed. Reload the folder and try again.".to_string(),
                ));
            };
            match previous.automatic() {
                Some(restored) => {
                    let payload = encode_bird_identification(&restored)?;
                    self.connection
                        .execute(
                            "UPDATE bird_identifications SET version = 1, payload = ?2 WHERE path = ?1",
                            params![path, payload],
                        )
                        .map_err(|error| sqlite_error("clear the manual bird selection", error))?;
                    Ok(Some(restored))
                }
                None => {
                    self.connection
                        .execute("DELETE FROM bird_identifications WHERE path = ?1", params![path])
                        .map_err(|error| sqlite_error("clear the manual bird selection", error))?;
                    Ok(None)
                }
            }
        })();
        finish(&self.connection, cleared, "clear the manual bird selection")
    }

    /// `quality`: `None` leaves the quality row untouched; `Some(None)` removes it.
    fn write_bird(
        &self,
        record: &BirdIdentificationRecord,
        quality: Option<Option<&QualityRecord>>,
    ) -> Result<BirdIdentificationRecord, LibraryError> {
        let Some(path) = standardized_review_path(&record.path) else {
            return Err(LibraryError::InvalidIdentification("the path is not absolute".to_string()));
        };
        if path != record.path {
            return Err(LibraryError::InvalidIdentification("the path is not absolute".to_string()));
        }
        parse_bird_identification(&encode_bird_identification(record)?, &path)?;
        let quality_payload = match quality {
            Some(Some(quality)) if quality.path == path => {
                let payload = encode_quality(quality)?;
                parse_quality(&payload, &path)?;
                Some(Some(payload))
            }
            Some(Some(_)) => return Err(LibraryError::InvalidQuality("the path does not match the identification".to_string())),
            Some(None) => Some(None),
            None => None,
        };
        immediate(&self.connection, "save a bird identification")?;
        let saved = (|| -> Result<BirdIdentificationRecord, LibraryError> {
            self.connection
                .execute_batch(ENSURE_BIRD_TABLES)
                .map_err(|error| sqlite_error("save a bird identification", error))?;
            let previous = self.bird_identification(&path)?;
            let merged = record.merged_over(previous.as_ref());
            let payload = encode_bird_identification(&merged)?;
            parse_bird_identification(&payload, &path)?;
            self.connection
                .execute(
                    "INSERT INTO bird_identifications (path, version, payload) VALUES (?1, 1, ?2)
                     ON CONFLICT(path) DO UPDATE SET version = excluded.version, payload = excluded.payload",
                    params![path, payload],
                )
                .map_err(|error| sqlite_error("save a bird identification", error))?;
            match quality_payload {
                Some(Some(payload)) => {
                    self.connection
                        .execute(
                            "INSERT INTO bird_photo_quality (path, version, payload) VALUES (?1, ?2, ?3)
                             ON CONFLICT(path) DO UPDATE SET version = excluded.version, payload = excluded.payload",
                            params![path, crate::quality::QUALITY_VERSION, payload],
                        )
                        .map_err(|error| sqlite_error("save a bird quality score", error))?;
                }
                Some(None) => {
                    self.connection
                        .execute("DELETE FROM bird_photo_quality WHERE path = ?1", params![path])
                        .map_err(|error| sqlite_error("save a bird quality score", error))?;
                }
                None => {}
            }
            Ok(merged)
        })();
        finish(&self.connection, saved, "save a bird identification")
    }
}

fn pragma(connection: &Connection, name: &str) -> Result<i64, LibraryError> {
    connection
        .query_row(&format!("PRAGMA {name}"), [], |row| row.get(0))
        .map_err(|error| sqlite_error("read the database schema version", error))
}

fn probe(connection: &Connection, sql: &str, operation: &'static str) -> Result<(), LibraryError> {
    let mut statement = connection
        .prepare(sql)
        .map_err(|error| sqlite_error(operation, error))?;
    statement
        .query([])
        .map_err(|error| sqlite_error(operation, error))?
        .next()
        .map_err(|error| sqlite_error(operation, error))?;
    Ok(())
}

fn initialize_writable(connection: &Connection) -> Result<(), LibraryError> {
    let application_id = pragma(connection, "application_id")?;
    let user_version = pragma(connection, "user_version")?;
    if user_version == 0 {
        let objects = schema_object_count(connection)?;
        if objects != 0 || application_id != 0 {
            return Err(LibraryError::NotStillDatabase);
        }
        create_schema(connection)?;
    } else {
        if application_id != STILL_APPLICATION_ID {
            return Err(LibraryError::NotStillDatabase);
        }
        if !(1..=2).contains(&user_version) {
            return Err(LibraryError::UnsupportedSchema(user_version));
        }
        probe(
            connection,
            "SELECT path, rating, mark FROM photo_reviews LIMIT 0",
            "validate the photo review table",
        )?;
    }
    configure_durability(connection)
}

fn create_schema(connection: &Connection) -> Result<(), LibraryError> {
    immediate(connection, "create the photo review database")?;
    let created = (|| -> Result<(), LibraryError> {
        connection
            .execute_batch(CREATE_SCHEMA)
            .map_err(|error| sqlite_error("create the photo review database", error))?;
        connection
            .pragma_update(None, "application_id", STILL_APPLICATION_ID)
            .map_err(|error| sqlite_error("create the photo review database", error))?;
        connection
            .pragma_update(None, "user_version", 2_i64)
            .map_err(|error| sqlite_error("create the photo review database", error))?;
        Ok(())
    })();
    finish(connection, created, "create the photo review database")
}

fn immediate(connection: &Connection, operation: &'static str) -> Result<(), LibraryError> {
    connection
        .execute_batch("BEGIN IMMEDIATE")
        .map_err(|error| sqlite_error(operation, error))
}

fn finish<T>(connection: &Connection, result: Result<T, LibraryError>, operation: &'static str) -> Result<T, LibraryError> {
    match result {
        Ok(value) => {
            connection
                .execute_batch("COMMIT")
                .map_err(|error| sqlite_error(operation, error))?;
            Ok(value)
        }
        Err(error) => {
            let _ = connection.execute_batch("ROLLBACK");
            Err(error)
        }
    }
}

fn configure_durability(connection: &Connection) -> Result<(), LibraryError> {
    let mode: String = connection
        .query_row("PRAGMA journal_mode = WAL", [], |row| row.get(0))
        .map_err(|error| sqlite_error("configure database journaling", error))?;
    if !mode.eq_ignore_ascii_case("wal") {
        return Err(LibraryError::Sqlite {
            operation: "configure database journaling",
            message: format!("WAL journaling could not be enabled ({mode})"),
        });
    }
    connection
        .execute_batch("PRAGMA synchronous = FULL")
        .map_err(|error| sqlite_error("configure database durability", error))?;
    Ok(())
}

fn schema_object_count(connection: &Connection) -> Result<i64, LibraryError> {
    connection
        .query_row(
            "SELECT COUNT(*) FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'",
            [],
            |row| row.get(0),
        )
        .map_err(|error| sqlite_error("inspect the database schema", error))
}

fn map_save_error(error: rusqlite::Error, path: &str) -> LibraryError {
    let constraint = matches!(
        error,
        rusqlite::Error::SqliteFailure(err, _)
            if err.code == rusqlite::ErrorCode::ConstraintViolation
    );
    if constraint && !path.starts_with('/') {
        LibraryError::UnsupportedReviewPath
    } else if constraint {
        LibraryError::InvalidReview
    } else {
        sqlite_error("save a photo review", error)
    }
}

/// Version 2 tables. The path check also allows a Windows drive or UNC key so
/// a library created here can be used on Windows. `user_version` stays 2, so
/// the Swift app can still open the file. An existing Mac library keeps its
/// original `/`-only check; this script is only for a new file.
const CREATE_SCHEMA: &str = r#"
CREATE TABLE photo_reviews (
    path TEXT PRIMARY KEY NOT NULL CHECK(
        length(path) > 0
        AND (
            substr(path, 1, 1) = '/'
            OR (
                length(path) >= 3
                AND substr(path, 2, 1) = ':'
                AND (substr(path, 3, 1) = '/' OR substr(path, 3, 1) = '\')
            )
            OR substr(path, 1, 2) = '\\'
        )
    ),
    rating INTEGER NOT NULL CHECK(typeof(rating) = 'integer' AND rating BETWEEN 0 AND 5),
    mark TEXT NOT NULL CHECK(mark IN ('none', 'keep', 'trash'))
);
CREATE TABLE review_metadata (
    key TEXT PRIMARY KEY NOT NULL,
    value TEXT NOT NULL
);
CREATE TABLE photo_analysis (
    path TEXT PRIMARY KEY NOT NULL,
    version INTEGER NOT NULL,
    payload BLOB NOT NULL
);
CREATE TABLE bird_identifications (
    path TEXT PRIMARY KEY NOT NULL,
    version INTEGER NOT NULL,
    payload BLOB NOT NULL
);
CREATE TABLE bird_photo_quality (
    path TEXT PRIMARY KEY NOT NULL,
    version INTEGER NOT NULL,
    payload BLOB NOT NULL
);
"#;

/// Tables the Mac app creates lazily. `user_version` stays 2. A library that
/// already has the Mac path check keeps it; this only fills in a missing table.
const ENSURE_BIRD_TABLES: &str = r#"
CREATE TABLE IF NOT EXISTS bird_identifications (
    path TEXT PRIMARY KEY NOT NULL,
    version INTEGER NOT NULL,
    payload BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS bird_photo_quality (
    path TEXT PRIMARY KEY NOT NULL,
    version INTEGER NOT NULL,
    payload BLOB NOT NULL
);
"#;

fn table_exists(connection: &Connection, name: &str) -> Result<bool, LibraryError> {
    let count: i64 = connection
        .query_row(
            "SELECT COUNT(*) FROM sqlite_schema WHERE type = 'table' AND name = ?1",
            [name],
            |row| row.get(0),
        )
        .map_err(|error| sqlite_error("inspect the database schema", error))?;
    Ok(count == 1)
}

// Keep schema version 2 compatible with the native app. Revision tombstones
// survive deletion so a stale client cannot miss a delete/reinsert (ABA).
const ENSURE_REVIEW_REVISIONS: &str = r#"
BEGIN IMMEDIATE;
CREATE TABLE IF NOT EXISTS review_revisions (path TEXT PRIMARY KEY NOT NULL, revision TEXT NOT NULL);
CREATE TRIGGER IF NOT EXISTS review_revision_insert AFTER INSERT ON photo_reviews BEGIN
    INSERT INTO review_revisions VALUES (NEW.path, lower(hex(randomblob(16))))
    ON CONFLICT(path) DO UPDATE SET revision = excluded.revision;
END;
CREATE TRIGGER IF NOT EXISTS review_revision_update AFTER UPDATE ON photo_reviews BEGIN
    INSERT INTO review_revisions VALUES (NEW.path, lower(hex(randomblob(16))))
    ON CONFLICT(path) DO UPDATE SET revision = excluded.revision;
END;
CREATE TRIGGER IF NOT EXISTS review_revision_delete AFTER DELETE ON photo_reviews BEGIN
    INSERT INTO review_revisions VALUES (OLD.path, lower(hex(randomblob(16))))
    ON CONFLICT(path) DO UPDATE SET revision = excluded.revision;
END;
COMMIT;
"#;
