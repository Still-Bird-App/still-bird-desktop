//! Camera EXIF for the inspector, preserving missing versus unreadable metadata.

use std::io::{BufRead, Cursor, Seek, SeekFrom};

use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum MetadataStatus {
    Read,
    Missing,
    Unavailable,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CameraInfo {
    pub metadata_status: MetadataStatus,
    pub width: u32,
    pub height: u32,
    pub captured_at: Option<String>,
    pub camera: Option<String>,
    pub lens: Option<String>,
    pub iso: Option<u32>,
    pub shutter: Option<String>,
    pub aperture: Option<String>,
    pub focal_length: Option<String>,
    pub exposure_bias: Option<String>,
    pub mode: Option<String>,
    /// Decimal degrees, north and east positive.
    pub latitude: Option<f64>,
    pub longitude: Option<f64>,
    /// Metres above sea level.
    pub altitude: Option<f64>,
}

/// Header dimensions plus the camera fields the Mac inspector shows.
/// HEIC and camera RAW return an empty record until a platform decoder reads them.
pub fn camera_info(bytes: &[u8]) -> CameraInfo {
    camera_info_from_reader(Cursor::new(bytes))
}

/// Read image headers without loading or decoding the entire original.
pub fn camera_info_from_reader(mut reader: impl BufRead + Seek) -> CameraInfo {
    let (mut width, mut height) = image::ImageReader::new(&mut reader)
        .with_guessed_format()
        .ok()
        .and_then(|reader| reader.into_dimensions().ok())
        .unwrap_or((0, 0));
    // HEIC and RAW headers aren't readable by the `image` crate. Read the whole
    // file for them only; other formats stay header-only.
    let mut platform_bytes = None;
    if width == 0 || height == 0 {
        let mut header = [0u8; 16];
        let readable = reader.seek(SeekFrom::Start(0)).is_ok() && reader.read_exact(&mut header).is_ok();
        if readable && crate::identify_image(&header).needs_platform_decoder() {
            let mut bytes = header.to_vec();
            if reader.read_to_end(&mut bytes).is_ok() {
                if let Some((w, h)) = crate::platform_dimensions(&bytes) {
                    (width, height) = (w, h);
                }
                platform_bytes = Some(bytes);
            }
        }
    }
    let mut info = CameraInfo {
        metadata_status: MetadataStatus::Unavailable,
        width,
        height,
        captured_at: None,
        camera: None,
        lens: None,
        iso: None,
        shutter: None,
        aperture: None,
        focal_length: None,
        exposure_bias: None,
        mode: None,
        latitude: None,
        longitude: None,
        altitude: None,
    };
    if reader.seek(SeekFrom::Start(0)).is_err() { return info; }
    let mut read = exif::Reader::new().read_from_container(&mut reader);
    // CR3 and RAF aren't containers kamadak-exif reads; their embedded preview often carries the EXIF.
    if read.is_err() {
        if let Some(preview) = platform_bytes.as_deref().and_then(crate::largest_embedded_jpeg) {
            if let Ok(exif) = exif::Reader::new().read_from_container(&mut Cursor::new(preview)) {
                read = Ok(exif);
            }
        }
    }
    let platform = platform_bytes.is_some();
    let exif = match read {
        Ok(exif) => exif,
        Err(exif::Error::NotFound(_)) if width > 0 && height > 0 => {
            info.metadata_status = MetadataStatus::Missing;
            return info;
        }
        Err(_) => return info,
    };
    info.metadata_status = MetadataStatus::Read;
    info.captured_at = capture_date(&exif);
    // Platform dimensions are already oriented.
    if !platform && matches!(code(&exif, exif::Tag::Orientation), Some(5..=8)) {
        std::mem::swap(&mut info.width, &mut info.height);
    }
    if info.width == 0 || info.height == 0 {
        if let (Some(w), Some(h)) = (uint(&exif, exif::Tag::PixelXDimension), uint(&exif, exif::Tag::PixelYDimension)) {
            (info.width, info.height) = if matches!(code(&exif, exif::Tag::Orientation), Some(5..=8)) { (h, w) } else { (w, h) };
        }
    }
    (info.latitude, info.longitude) = gps_position(&exif).unzip();
    info.altitude = gps_altitude(&exif);
    let make = text(&exif, exif::Tag::Make);
    let model = text(&exif, exif::Tag::Model);
    info.camera = camera_name(make.as_deref(), model.as_deref());
    info.lens = text(&exif, exif::Tag::LensModel);
    info.iso = iso(&exif);
    if let Some(seconds) = positive(&exif, exif::Tag::ExposureTime) {
        info.shutter = Some(format_shutter(seconds));
    }
    if let Some(aperture) = positive(&exif, exif::Tag::FNumber) {
        info.aperture = Some(format!("f/{}", format_number(aperture)));
    }
    if let Some(length) = positive(&exif, exif::Tag::FocalLength) {
        info.focal_length = Some(format!("{} mm", length.round()));
    }
    if let Some(bias) = number(&exif, exif::Tag::ExposureBiasValue) {
        let sign = if bias > 0.0 { "+" } else { "" };
        info.exposure_bias = Some(format!("{sign}{} EV", format_number(bias)));
    }
    info.mode = shooting_mode(&exif);
    info
}

fn ascii_text(exif: &exif::Exif, tag: exif::Tag) -> Option<String> {
    let field = exif.get_field(tag, exif::In::PRIMARY)?;
    let exif::Value::Ascii(values) = &field.value else { return None; };
    Some(std::str::from_utf8(values.first()?).ok()?.trim_matches('\0').trim().to_string())
}

fn capture_date(exif: &exif::Exif) -> Option<String> {
    for (tag, offset, subsec) in [
        (exif::Tag::DateTimeOriginal, exif::Tag::OffsetTimeOriginal, exif::Tag::SubSecTimeOriginal),
        (exif::Tag::DateTimeDigitized, exif::Tag::OffsetTimeDigitized, exif::Tag::SubSecTimeDigitized),
    ] {
        let Some(raw) = ascii_text(exif, tag) else { continue; };
        let fraction = ascii_text(exif, subsec);
        if let Some(date) = iso_capture_date_with_fraction(&raw, fraction.as_deref(), ascii_text(exif, offset).as_deref()) {
            return Some(date);
        }
    }
    None
}

/// Burst grouping needs the fraction of a second some cameras record separately.
fn iso_capture_date_with_fraction(raw: &str, fraction: Option<&str>, offset: Option<&str>) -> Option<String> {
    let mut value = iso_capture_date(raw, None)?;
    if let Some(digits) = fraction.map(str::trim).filter(|digits| !digits.is_empty() && digits.len() <= 9 && digits.bytes().all(|b| b.is_ascii_digit())) {
        value.push('.');
        value.push_str(digits);
    }
    if let Some(with_offset) = iso_capture_date(raw, offset) {
        value.push_str(&with_offset[19..]);
    }
    Some(value)
}

fn uint(exif: &exif::Exif, tag: exif::Tag) -> Option<u32> {
    exif.get_field(tag, exif::In::PRIMARY)?.value.get_uint(0).filter(|value| *value > 0)
}

fn degrees(exif: &exif::Exif, tag: exif::Tag) -> Option<f64> {
    let field = exif.get_field(tag, exif::In::PRIMARY)?;
    let exif::Value::Rational(parts) = &field.value else { return None };
    let part = |index: usize| parts.get(index).map(|value| value.to_f64()).filter(|value| value.is_finite());
    let (degrees, minutes, seconds) = (part(0)?, part(1)?, part(2)?);
    if parts.len() != 3 || minutes >= 60.0 || seconds >= 60.0 {
        return None;
    }
    Some(degrees + minutes / 60.0 + seconds / 3600.0)
}

fn gps_position(exif: &exif::Exif) -> Option<(f64, f64)> {
    let sign = |tag, positive, negative| match ascii_text(exif, tag)?.to_ascii_uppercase().as_str() {
        s if s == positive => Some(1.0),
        s if s == negative => Some(-1.0),
        _ => None,
    };
    let latitude = degrees(exif, exif::Tag::GPSLatitude)? * sign(exif::Tag::GPSLatitudeRef, "N", "S")?;
    let longitude = degrees(exif, exif::Tag::GPSLongitude)? * sign(exif::Tag::GPSLongitudeRef, "E", "W")?;
    // Cameras without a fix write zeros; nobody photographs birds at Null Island.
    if !(-90.0..=90.0).contains(&latitude) || !(-180.0..=180.0).contains(&longitude) || (latitude == 0.0 && longitude == 0.0) {
        return None;
    }
    Some((latitude, longitude))
}

fn gps_altitude(exif: &exif::Exif) -> Option<f64> {
    let field = exif.get_field(exif::Tag::GPSAltitude, exif::In::PRIMARY)?;
    let exif::Value::Rational(parts) = &field.value else { return None };
    let mut value = parts.first()?.to_f64();
    if !value.is_finite() {
        return None;
    }
    if code(exif, exif::Tag::GPSAltitudeRef) == Some(1) {
        value = -value;
    }
    Some(value)
}

fn iso_capture_date(raw: &str, offset: Option<&str>) -> Option<String> {
    let date = exif::DateTime::from_ascii(raw.as_bytes()).ok()?;
    let leap = date.year % 4 == 0 && (date.year % 100 != 0 || date.year % 400 == 0);
    let days = match date.month { 2 => if leap { 29 } else { 28 }, 4 | 6 | 9 | 11 => 30, 1 | 3 | 5 | 7 | 8 | 10 | 12 => 31, _ => return None };
    if date.year == 0 || date.day == 0 || date.day > days || date.hour > 23 || date.minute > 59 || date.second > 59 { return None; }
    let mut value = format!("{:04}-{:02}-{:02}T{:02}:{:02}:{:02}", date.year, date.month, date.day, date.hour, date.minute, date.second);
    // Without an EXIF offset, preserve camera-local time rather than inventing UTC.
    if let Some(offset) = offset {
        let bytes = offset.as_bytes();
        if bytes.len() == 6 && matches!(bytes[0], b'+' | b'-') && bytes[3] == b':' &&
            [bytes[1], bytes[2], bytes[4], bytes[5]].iter().all(u8::is_ascii_digit) &&
            &offset[1..3] <= "23" && &offset[4..6] <= "59" {
            value.push_str(offset);
        }
    }
    Some(value)
}

fn camera_name(make: Option<&str>, model: Option<&str>) -> Option<String> {
    match (make, model) {
        (Some(make), Some(model)) if model.to_ascii_lowercase().contains(&make.to_ascii_lowercase()) => Some(model.to_string()),
        (Some(make), Some(model)) => Some(format!("{make} {model}")),
        (Some(make), None) => Some(make.to_string()),
        (None, Some(model)) => Some(model.to_string()),
        (None, None) => None,
    }
}

fn text(exif: &exif::Exif, tag: exif::Tag) -> Option<String> {
    let field = exif.get_field(tag, exif::In::PRIMARY)?;
    let mut value = field.display_value().to_string();
    if value.len() >= 2 && value.starts_with('"') && value.ends_with('"') {
        value = value[1..value.len() - 1].to_string();
    }
    let value = value.trim().trim_matches('\0').trim();
    if value.is_empty() { None } else { Some(value.to_string()) }
}

fn iso(exif: &exif::Exif) -> Option<u32> {
    for tag in [
        exif::Tag::PhotographicSensitivity,
        exif::Tag::ISOSpeed,
        exif::Tag::StandardOutputSensitivity,
    ] {
        let Some(field) = exif.get_field(tag, exif::In::PRIMARY) else {
            continue;
        };
        if let Some(value) = field.value.get_uint(0) {
            if value > 0 {
                return Some(value);
            }
        }
    }
    None
}

fn positive(exif: &exif::Exif, tag: exif::Tag) -> Option<f64> {
    number(exif, tag).filter(|value| *value > 0.0)
}

fn number(exif: &exif::Exif, tag: exif::Tag) -> Option<f64> {
    let field = exif.get_field(tag, exif::In::PRIMARY)?;
    let value = match &field.value {
        exif::Value::Rational(values) => values.first().map(|number| number.to_f64()),
        exif::Value::SRational(values) => values.first().map(|number| number.to_f64()),
        _ => field.value.get_uint(0).map(|value| f64::from(value)),
    }?;
    value.is_finite().then_some(value)
}

fn shooting_mode(exif: &exif::Exif) -> Option<String> {
    let programs = ["", "Manual", "Program auto", "Aperture priority", "Shutter priority", "Creative", "Action", "Portrait", "Landscape"];
    if let Some(code) = code(exif, exif::Tag::ExposureProgram) {
        if let Some(name) = programs.get(code).filter(|name| !name.is_empty()) {
            return Some((*name).to_string());
        }
    }
    let modes = ["Auto", "Manual", "Auto bracket"];
    code(exif, exif::Tag::ExposureMode).and_then(|value| modes.get(value).map(|name| (*name).to_string()))
}

fn code(exif: &exif::Exif, tag: exif::Tag) -> Option<usize> {
    let field = exif.get_field(tag, exif::In::PRIMARY)?;
    let value = field.value.get_uint(0)?;
    Some(value as usize)
}

pub(crate) fn format_shutter(seconds: f64) -> String {
    let reciprocal = 1.0 / seconds;
    if seconds < 1.0 && reciprocal.is_finite() && reciprocal >= 2.0 && (reciprocal - reciprocal.round()).abs() <= reciprocal * 0.02 {
        return format!("1/{} s", reciprocal.round() as i64);
    }
    format!("{} s", format_number(seconds))
}

pub(crate) fn format_number(value: f64) -> String {
    if !value.is_finite() {
        return "0".to_string();
    }
    if (value - value.round()).abs() < 1e-6 {
        return format!("{}", value.round() as i64);
    }
    let text = format!("{value:.2}");
    text.trim_end_matches('0').trim_end_matches('.').to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn capture_dates_validate_calendar_and_preserve_exif_offset() {
        assert_eq!(iso_capture_date("2024:02:29 12:34:56", Some("+08:00")).as_deref(), Some("2024-02-29T12:34:56+08:00"));
        assert_eq!(iso_capture_date("2024:02:29 12:34:56", None).as_deref(), Some("2024-02-29T12:34:56"));
        for invalid in ["2023:02:29 12:34:56", "2024:13:01 00:00:00", "2024:01:01 25:00:00", "0000:00:00 00:00:00", "bad"] {
            assert_eq!(iso_capture_date(invalid, None), None);
        }
    }

    #[test]
    fn jpeg_headers_supply_capture_date_and_oriented_original_dimensions() {
        let image = image::RgbImage::from_pixel(4, 2, image::Rgb([10, 20, 30]));
        let mut jpeg = Vec::new();
        image::codecs::jpeg::JpegEncoder::new(&mut jpeg).encode_image(&image).unwrap();
        // IFD0: orientation 6 and pointer to Exif IFD at byte 38.
        let mut tiff = b"II\x2a\0\x08\0\0\0".to_vec();
        tiff.extend_from_slice(&2u16.to_le_bytes());
        for (tag, kind, count, value) in [(0x112u16, 3u16, 1u32, 6u32), (0x8769, 4, 1, 38)] {
            tiff.extend_from_slice(&tag.to_le_bytes());
            tiff.extend_from_slice(&kind.to_le_bytes());
            tiff.extend_from_slice(&count.to_le_bytes());
            tiff.extend_from_slice(&value.to_le_bytes());
        }
        tiff.extend_from_slice(&0u32.to_le_bytes());
        tiff.extend_from_slice(&1u16.to_le_bytes());
        tiff.extend_from_slice(&0x9003u16.to_le_bytes());
        tiff.extend_from_slice(&2u16.to_le_bytes());
        tiff.extend_from_slice(&20u32.to_le_bytes());
        tiff.extend_from_slice(&56u32.to_le_bytes());
        tiff.extend_from_slice(&0u32.to_le_bytes());
        tiff.extend_from_slice(b"2024:01:02 03:04:05\0");
        let mut with_exif = jpeg[..2].to_vec();
        with_exif.extend_from_slice(b"\xff\xe1");
        with_exif.extend_from_slice(&((tiff.len() + 8) as u16).to_be_bytes());
        with_exif.extend_from_slice(b"Exif\0\0");
        with_exif.extend_from_slice(&tiff);
        with_exif.extend_from_slice(&jpeg[2..]);
        let info = camera_info(&with_exif);
        assert_eq!(info.metadata_status, MetadataStatus::Read);
        assert_eq!((info.width, info.height), (2, 4));
        assert_eq!(info.captured_at.as_deref(), Some("2024-01-02T03:04:05"));
        assert_eq!(camera_info(b"unreadable").captured_at, None);
        assert_eq!(camera_info(b"unreadable").metadata_status, MetadataStatus::Unavailable);
        // Corrupt the TIFF header inside otherwise valid JPEG dimensions.
        with_exif[12] = b'X';
        let damaged = camera_info(&with_exif);
        assert_eq!((damaged.width, damaged.height), (4, 2));
        assert_eq!(damaged.metadata_status, MetadataStatus::Unavailable);
    }

    #[test]
    fn focal_length_rounds_exif_rationals_to_whole_millimetres() {
        use exif::{experimental::Writer, Field, In, Rational, Tag, Value};

        for (num, expected) in [(19081, "191 mm"), (15221, "152 mm"), (15250, "153 mm")] {
            let field = Field {
                tag: Tag::FocalLength,
                ifd_num: In::PRIMARY,
                value: Value::Rational(vec![Rational { num, denom: 100 }]),
            };
            let mut writer = Writer::new();
            writer.push_field(&field);
            let mut tiff = Cursor::new(Vec::new());
            writer.write(&mut tiff, false).unwrap();
            assert_eq!(camera_info(tiff.get_ref()).focal_length.as_deref(), Some(expected));
        }
    }

    #[test]
    fn gps_coordinates_are_signed_decimal_degrees() {
        use exif::{experimental::Writer, Field, In, Rational, Tag, Value};
        let rational = |n: u32, d: u32| Rational { num: n, denom: d };
        let fields = [
            Field { tag: Tag::GPSLatitudeRef, ifd_num: In::PRIMARY, value: Value::Ascii(vec![b"N".to_vec()]) },
            Field { tag: Tag::GPSLatitude, ifd_num: In::PRIMARY, value: Value::Rational(vec![rational(1, 1), rational(21, 1), rational(3600, 100)]) },
            Field { tag: Tag::GPSLongitudeRef, ifd_num: In::PRIMARY, value: Value::Ascii(vec![b"E".to_vec()]) },
            Field { tag: Tag::GPSLongitude, ifd_num: In::PRIMARY, value: Value::Rational(vec![rational(103, 1), rational(49, 1), rational(12, 1)]) },
            Field { tag: Tag::GPSAltitudeRef, ifd_num: In::PRIMARY, value: Value::Byte(vec![1]) },
            Field { tag: Tag::GPSAltitude, ifd_num: In::PRIMARY, value: Value::Rational(vec![rational(5, 2)]) },
        ];
        let mut writer = Writer::new();
        for field in &fields {
            writer.push_field(field);
        }
        let mut tiff = Cursor::new(Vec::new());
        writer.write(&mut tiff, false).unwrap();
        let tiff = tiff.into_inner();
        let image = image::RgbImage::from_pixel(4, 2, image::Rgb([10, 20, 30]));
        let mut jpeg = Vec::new();
        image::codecs::jpeg::JpegEncoder::new(&mut jpeg).encode_image(&image).unwrap();
        let mut with_exif = jpeg[..2].to_vec();
        with_exif.extend_from_slice(b"\xff\xe1");
        with_exif.extend_from_slice(&((tiff.len() + 8) as u16).to_be_bytes());
        with_exif.extend_from_slice(b"Exif\0\0");
        with_exif.extend_from_slice(&tiff);
        with_exif.extend_from_slice(&jpeg[2..]);
        let info = camera_info(&with_exif);
        let latitude = info.latitude.unwrap();
        let longitude = info.longitude.unwrap();
        assert!((latitude - (1.0 + 21.0 / 60.0 + 36.0 / 3600.0)).abs() < 1e-9);
        assert!((longitude - (103.0 + 49.0 / 60.0 + 12.0 / 3600.0)).abs() < 1e-9);
        assert_eq!(info.altitude, Some(-2.5));
    }

    #[test]
    fn fractions_of_a_second_sit_before_the_offset() {
        assert_eq!(
            iso_capture_date_with_fraction("2024:05:01 07:08:09", Some("25"), Some("+08:00")).as_deref(),
            Some("2024-05-01T07:08:09.25+08:00")
        );
        assert_eq!(iso_capture_date_with_fraction("2024:05:01 07:08:09", Some("x1"), None).as_deref(), Some("2024-05-01T07:08:09"));
    }

    #[test]
    fn shutter_and_aperture_match_the_mac_inspector() {
        assert_eq!(format_shutter(1.0 / 200.0), "1/200 s");
        assert_eq!(format_shutter(1.5), "1.5 s");
        assert_eq!(format_number(5.6), "5.6");
        assert_eq!(format_number(400.0), "400");
        assert_eq!(camera_name(Some("Canon"), Some("Canon EOS R5")), Some("Canon EOS R5".to_string()));
        assert_eq!(camera_name(Some("Canon"), Some("EOS R5")), Some("Canon EOS R5".to_string()));
    }

    #[test]
    fn a_jpeg_without_exif_still_reports_its_pixel_size() {
        let image = image::RgbImage::from_pixel(4, 2, image::Rgb([10, 20, 30]));
        let mut jpeg = Vec::new();
        image::codecs::jpeg::JpegEncoder::new(&mut jpeg)
            .encode_image(&image)
            .expect("jpeg");
        let info = camera_info(&jpeg);
        assert_eq!((info.width, info.height), (4, 2));
        assert_eq!(info.metadata_status, MetadataStatus::Missing);
        assert_eq!(info.camera, None);
        assert_eq!(info.iso, None);
        assert_eq!(info.shutter, None);
        assert_eq!(info.focal_length, None);
    }
}
