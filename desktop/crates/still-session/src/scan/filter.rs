//! Narrowing a folder scan to the photos created, modified, or taken between two days.
//!
//! The window sends each day twice: as a calendar date, and as the instant that
//! day starts in its own time zone. A file's dates and a capture time with a UTC
//! offset are instants, compared with `[from, to)`. A capture time without an
//! offset is the camera's wall clock, so only its calendar date can be compared,
//! which is how the window's date filter reads the same photo.

use serde::Deserialize;
use still_core::ScannedPhoto;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ScanTimeField {
    /// When the file came to exist on this disk.
    Created,
    /// When the file was last written.
    Modified,
    /// When the photo was taken, from its header.
    Captured,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanTimeFilter {
    pub field: ScanTimeField,
    /// First day included, `YYYY-MM-DD`.
    #[serde(default)]
    pub from: Option<String>,
    /// Last day included, `YYYY-MM-DD`.
    #[serde(default)]
    pub to: Option<String>,
    /// The start of `from` in the window's time zone.
    #[serde(default)]
    pub from_unix_ms: Option<i64>,
    /// The start of the day after `to` in the window's time zone.
    #[serde(default)]
    pub to_exclusive_unix_ms: Option<i64>,
}

impl ScanTimeFilter {
    /// The filter to scan with, or `None` when it names no day and so leaves nothing
    /// out. One that could only be half applied is refused instead of guessed at.
    pub(crate) fn checked(filter: Option<&Self>) -> Result<Option<&Self>, String> {
        let Some(filter) = filter else { return Ok(None) };
        let invalid = |reason: &str| Err(format!("Invalid arguments: the scan time filter {reason}"));
        for day in [&filter.from, &filter.to].into_iter().flatten() {
            if !is_day(day) {
                return invalid("has a date that is not YYYY-MM-DD.");
            }
        }
        let bounds = [(&filter.from, filter.from_unix_ms, "start"), (&filter.to, filter.to_exclusive_unix_ms, "end")];
        if bounds.iter().all(|(day, instant, _)| day.is_none() && instant.is_none()) {
            return Ok(None);
        }
        for (day, instant, end) in bounds {
            // File dates are instants; a capture time may be either, so it needs both forms.
            let incomplete = match filter.field {
                ScanTimeField::Captured => day.is_some() != instant.is_some(),
                ScanTimeField::Created | ScanTimeField::Modified => day.is_some() && instant.is_none(),
            };
            if incomplete {
                return invalid(&format!("needs its {end} as both a date and a time."));
            }
        }
        let backwards = matches!((&filter.from, &filter.to), (Some(from), Some(to)) if from > to)
            || matches!((filter.from_unix_ms, filter.to_exclusive_unix_ms), (Some(from), Some(to)) if from >= to);
        if backwards {
            return invalid("starts after it ends.");
        }
        Ok(Some(filter))
    }

    pub(crate) fn by_capture(&self) -> bool {
        self.field == ScanTimeField::Captured
    }

    /// Whether the directory listing alone keeps this file in the scan. A scan by
    /// capture date keeps every file here, since that date is inside the file.
    pub(crate) fn includes_file(&self, photo: &ScannedPhoto) -> bool {
        match self.field {
            ScanTimeField::Created => photo.created_unix_ms.is_some_and(|time| self.includes_instant(clamp(time))),
            ScanTimeField::Modified => self.includes_instant(clamp(photo.modified_unix_ms)),
            ScanTimeField::Captured => true,
        }
    }

    /// Whether a photo taken at `captured_at` is in a scan by capture date. A photo
    /// with no capture time recorded is not.
    pub(crate) fn includes_capture(&self, captured_at: Option<&str>) -> bool {
        let Some(captured) = captured_at.and_then(CaptureTime::parse) else { return false };
        match captured.unix_ms {
            Some(instant) => self.includes_instant(instant),
            None => {
                self.from.as_deref().is_none_or(|from| captured.day >= from)
                    && self.to.as_deref().is_none_or(|to| captured.day <= to)
            }
        }
    }

    fn includes_instant(&self, unix_ms: i64) -> bool {
        self.from_unix_ms.is_none_or(|from| unix_ms >= from) && self.to_exclusive_unix_ms.is_none_or(|to| unix_ms < to)
    }
}

fn clamp(unix_ms: u64) -> i64 {
    i64::try_from(unix_ms).unwrap_or(i64::MAX)
}

fn is_day(text: &str) -> bool {
    let bytes = text.as_bytes();
    bytes.len() == 10
        && bytes[4] == b'-'
        && bytes[7] == b'-'
        && [0, 1, 2, 3, 5, 6, 8, 9].iter().all(|&index| bytes[index].is_ascii_digit())
}

/// A capture time as the scan records it: `YYYY-MM-DDTHH:MM:SS`, then an optional
/// fraction of a second, then an optional `Z` or `±HH:MM`.
struct CaptureTime<'a> {
    day: &'a str,
    /// The instant, when the camera recorded its UTC offset.
    unix_ms: Option<i64>,
}

impl<'a> CaptureTime<'a> {
    fn parse(text: &'a str) -> Option<Self> {
        let bytes = text.as_bytes();
        if bytes.len() < 19 || !text.is_char_boundary(10) || !is_day(&text[..10]) {
            return None;
        }
        if bytes[10] != b'T' || bytes[13] != b':' || bytes[16] != b':' {
            return None;
        }
        let number = |from: usize, to: usize| text.get(from..to)?.parse::<i64>().ok();
        let (year, month, date) = (number(0, 4)?, number(5, 7)?, number(8, 10)?);
        let (hour, minute, second) = (number(11, 13)?, number(14, 16)?, number(17, 19)?);
        if !(1..=12).contains(&month) || !(1..=31).contains(&date) || hour > 23 || minute > 59 || second > 60 {
            return None;
        }
        let mut rest = &text[19..];
        let mut milliseconds = 0;
        if let Some(fraction) = rest.strip_prefix('.') {
            let digits = fraction.bytes().take_while(u8::is_ascii_digit).count();
            if digits == 0 {
                return None;
            }
            for index in 0..3 {
                milliseconds = milliseconds * 10 + fraction.as_bytes().get(index).filter(|_| index < digits).map_or(0, |digit| i64::from(digit - b'0'));
            }
            rest = &fraction[digits..];
        }
        let offset_minutes = match rest.as_bytes() {
            [] => None,
            [b'Z'] => Some(0),
            [sign @ (b'+' | b'-'), h1, h2, b':', m1, m2] if [h1, h2, m1, m2].iter().all(|digit| digit.is_ascii_digit()) => {
                let minutes = i64::from(h1 - b'0') * 600 + i64::from(h2 - b'0') * 60 + i64::from(m1 - b'0') * 10 + i64::from(m2 - b'0');
                Some(if *sign == b'-' { -minutes } else { minutes })
            }
            _ => return None,
        };
        let unix_ms = offset_minutes.map(|offset| {
            let seconds = days_from_epoch(year, month, date) * 86_400 + hour * 3600 + minute * 60 + second - offset * 60;
            seconds * 1000 + milliseconds
        });
        Some(Self { day: &text[..10], unix_ms })
    }
}

/// Days from 1970-01-01 to a Gregorian date (Howard Hinnant's `days_from_civil`).
fn days_from_epoch(year: i64, month: i64, date: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = year.div_euclid(400);
    let year_of_era = year.rem_euclid(400);
    let day_of_year = (153 * (if month > 2 { month - 3 } else { month + 9 }) + 2) / 5 + date - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    era * 146_097 + day_of_era - 719_468
}

#[cfg(test)]
mod tests {
    use super::*;

    const HOUR: i64 = 3_600_000;
    /// 2024-05-01T00:00:00+08:00, the start of that day for a window in UTC+8.
    const MAY_1: i64 = 1_714_492_800_000;
    const DAY: i64 = 24 * HOUR;

    fn filter(field: ScanTimeField, from: Option<(&str, i64)>, to: Option<(&str, i64)>) -> ScanTimeFilter {
        ScanTimeFilter {
            field,
            from: from.map(|(day, _)| day.to_string()),
            to: to.map(|(day, _)| day.to_string()),
            from_unix_ms: from.map(|(_, instant)| instant),
            to_exclusive_unix_ms: to.map(|(_, instant)| instant),
        }
    }

    fn file(modified_unix_ms: u64, created_unix_ms: Option<u64>) -> ScannedPhoto {
        ScannedPhoto {
            name: "a.jpg".into(), relative_path: "a.jpg".into(), path: "/photos/a.jpg".into(), bytes: 1,
            modified_unix_ms, created_unix_ms, extension: "jpg".into(),
        }
    }

    #[test]
    fn capture_times_are_read_as_instants_only_with_an_offset() {
        assert_eq!(days_from_epoch(1970, 1, 1), 0);
        assert_eq!(days_from_epoch(2024, 2, 29), 19_782);
        let parsed = |text| CaptureTime::parse(text).map(|time| (time.day.to_string(), time.unix_ms));
        assert_eq!(parsed("2024-05-01T07:00:00"), Some(("2024-05-01".into(), None)));
        assert_eq!(parsed("2024-05-01T07:00:00.25"), Some(("2024-05-01".into(), None)));
        assert_eq!(parsed("2024-05-01T00:00:00+08:00"), Some(("2024-05-01".into(), Some(MAY_1))));
        assert_eq!(parsed("2024-04-30T16:00:00.125Z"), Some(("2024-04-30".into(), Some(MAY_1 + 125))));
        assert_eq!(parsed("2024-04-30T11:00:00.1234-05:00"), Some(("2024-04-30".into(), Some(MAY_1 + 123))));
        for unreadable in ["", "2024-05-01", "2024-05-01 07:00:00", "2024-13-01T07:00:00", "2024-05-01T07:00:00+0800", "2024-05-01T07:00:00.", "２０２４-05-01T07:00:00"] {
            assert!(CaptureTime::parse(unreadable).is_none(), "{unreadable}");
        }
    }

    #[test]
    fn file_dates_are_kept_from_the_first_day_through_the_last() {
        let both = filter(ScanTimeField::Modified, Some(("2024-05-01", MAY_1)), Some(("2024-05-02", MAY_1 + 2 * DAY)));
        let kept = |filter: &ScanTimeFilter, time: i64| filter.includes_file(&file(time as u64, None));
        assert!(!kept(&both, MAY_1 - 1));
        assert!(kept(&both, MAY_1));
        assert!(kept(&both, MAY_1 + 2 * DAY - 1));
        assert!(!kept(&both, MAY_1 + 2 * DAY));
        let from_only = filter(ScanTimeField::Modified, Some(("2024-05-01", MAY_1)), None);
        assert!(!kept(&from_only, MAY_1 - 1));
        assert!(kept(&from_only, MAY_1 + 400 * DAY));
        let to_only = filter(ScanTimeField::Modified, None, Some(("2024-05-01", MAY_1 + DAY)));
        assert!(kept(&to_only, 0));
        assert!(kept(&to_only, MAY_1 + DAY - 1));
        assert!(!kept(&to_only, MAY_1 + DAY));
    }

    #[test]
    fn a_file_with_no_creation_time_is_outside_a_scan_by_creation_time() {
        let created = filter(ScanTimeField::Created, Some(("2024-05-01", MAY_1)), Some(("2024-05-01", MAY_1 + DAY)));
        // The modification time is inside the day; only the creation time counts.
        assert!(!created.includes_file(&file(MAY_1 as u64, None)));
        assert!(!created.includes_file(&file(MAY_1 as u64, Some((MAY_1 - 1) as u64))));
        assert!(created.includes_file(&file(0, Some(MAY_1 as u64))));
        assert!(created.includes_file(&file(0, Some((MAY_1 + DAY - 1) as u64))));
        assert!(!created.includes_file(&file(0, Some((MAY_1 + DAY) as u64))));
        // By capture date every listed file is still a candidate.
        let captured = filter(ScanTimeField::Captured, Some(("2024-05-01", MAY_1)), None);
        assert!(captured.includes_file(&file(0, None)));
    }

    #[test]
    fn capture_dates_compare_as_instants_with_an_offset_and_as_days_without() {
        let day = filter(ScanTimeField::Captured, Some(("2024-05-01", MAY_1)), Some(("2024-05-01", MAY_1 + DAY)));
        // Camera wall clock: its own calendar day decides.
        assert!(!day.includes_capture(Some("2024-04-30T23:59:59")));
        assert!(day.includes_capture(Some("2024-05-01T00:00:00")));
        assert!(day.includes_capture(Some("2024-05-01T23:59:59.999")));
        assert!(!day.includes_capture(Some("2024-05-02T00:00:00")));
        // With an offset, the instant decides, whatever day the camera's own clock showed.
        assert!(day.includes_capture(Some("2024-04-30T16:00:00Z")));
        assert!(day.includes_capture(Some("2024-05-01T10:59:59-05:00")));
        assert!(!day.includes_capture(Some("2024-05-01T11:00:00-05:00")));
        assert!(!day.includes_capture(Some("2024-05-01T00:30:00+09:00")));
        // No capture time, or one that can't be read, never matches.
        assert!(!day.includes_capture(None));
        assert!(!day.includes_capture(Some("yesterday")));

        let from_only = filter(ScanTimeField::Captured, Some(("2024-05-01", MAY_1)), None);
        assert!(!from_only.includes_capture(Some("2024-04-30T12:00:00")));
        assert!(from_only.includes_capture(Some("2031-01-01T00:00:00")));
        assert!(from_only.includes_capture(Some("2024-05-01T00:00:00+08:00")));
        assert!(!from_only.includes_capture(None));
        let to_only = filter(ScanTimeField::Captured, None, Some(("2024-05-01", MAY_1 + DAY)));
        assert!(to_only.includes_capture(Some("1999-12-31T23:59:59")));
        assert!(to_only.includes_capture(Some("2024-05-01T23:59:59+08:00")));
        assert!(!to_only.includes_capture(Some("2024-05-02T00:00:00+08:00")));
    }

    #[test]
    fn a_filter_without_days_is_no_filter_and_a_half_given_one_is_refused() {
        assert_eq!(ScanTimeFilter::checked(None), Ok(None));
        let empty = filter(ScanTimeField::Captured, None, None);
        assert_eq!(ScanTimeFilter::checked(Some(&empty)), Ok(None));
        let whole = filter(ScanTimeField::Captured, Some(("2024-05-01", MAY_1)), None);
        assert_eq!(ScanTimeFilter::checked(Some(&whole)), Ok(Some(&whole)));
        // File dates need only the instants.
        let instants = ScanTimeFilter { from: None, ..filter(ScanTimeField::Created, Some(("2024-05-01", MAY_1)), None) };
        assert_eq!(ScanTimeFilter::checked(Some(&instants)), Ok(Some(&instants)));

        let refused = |filter: ScanTimeFilter| ScanTimeFilter::checked(Some(&filter)).unwrap_err();
        let day_only = ScanTimeFilter { from_unix_ms: None, ..filter(ScanTimeField::Modified, Some(("2024-05-01", MAY_1)), None) };
        assert!(refused(day_only).contains("needs its start"));
        let capture_without_day = ScanTimeFilter { to: None, ..filter(ScanTimeField::Captured, None, Some(("2024-05-01", MAY_1))) };
        assert!(refused(capture_without_day).contains("needs its end"));
        assert!(refused(filter(ScanTimeField::Captured, Some(("1 May", MAY_1)), None)).contains("YYYY-MM-DD"));
        assert!(refused(filter(ScanTimeField::Captured, Some(("2024-05-02", MAY_1 + DAY)), Some(("2024-05-01", MAY_1 + DAY)))).contains("starts after"));
        assert!(refused(filter(ScanTimeField::Modified, Some(("2024-05-01", MAY_1)), Some(("2024-05-01", MAY_1)))).contains("starts after"));
    }

    #[test]
    fn the_window_s_payload_is_read_in_camel_case() {
        let parsed: ScanTimeFilter = serde_json::from_value(serde_json::json!({
            "field": "captured", "from": "2024-05-01", "to": null, "fromUnixMs": MAY_1,
        })).unwrap();
        assert_eq!(parsed, filter(ScanTimeField::Captured, Some(("2024-05-01", MAY_1)), None));
        assert!(serde_json::from_value::<ScanTimeFilter>(serde_json::json!({ "field": "taken" })).is_err());
    }
}
