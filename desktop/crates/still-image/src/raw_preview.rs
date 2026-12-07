//! The full-size JPEG preview a camera stores inside its RAW file.
//!
//! Canon, Nikon, Sony, Fujifilm, Olympus, Panasonic, Pentax, Samsung, and most
//! DNG writers embed a baseline JPEG next to the sensor data. Walking the JPEG
//! markers finds those streams in any container (TIFF, ISO BMFF, or Fujifilm's
//! RAF) without a RAW decoder. Lossless JPEG streams, which some cameras use
//! for the sensor data itself, are skipped.

/// The embedded JPEG with the most pixels, if any.
pub fn largest_embedded_jpeg(bytes: &[u8]) -> Option<&[u8]> {
    let mut best: Option<(usize, usize, u64)> = None;
    let mut index = 0;
    while index + 4 <= bytes.len() {
        let Some(offset) = find_soi(&bytes[index..]) else { break };
        let start = index + offset;
        match parse_jpeg(bytes, start) {
            Some(stream) => {
                if stream.baseline && best.is_none_or(|(_, _, area)| stream.area > area) {
                    best = Some((start, stream.end, stream.area));
                }
                // Skip the stream so its own EXIF thumbnail is not read as another candidate.
                index = stream.end.max(start + 2);
            }
            None => index = start + 2,
        }
    }
    best.map(|(start, end, _)| &bytes[start..end])
}

struct Stream {
    end: usize,
    area: u64,
    /// Baseline or progressive Huffman, which the `image` crate decodes.
    baseline: bool,
}

fn find_soi(bytes: &[u8]) -> Option<usize> {
    bytes.windows(3).position(|window| window == [0xFF, 0xD8, 0xFF])
}

fn parse_jpeg(bytes: &[u8], start: usize) -> Option<Stream> {
    let mut position = start + 2;
    let mut area = 0u64;
    let mut baseline = false;
    let mut seen_frame = false;
    loop {
        if position + 2 > bytes.len() || bytes[position] != 0xFF {
            return None;
        }
        let mut marker = bytes[position + 1];
        while marker == 0xFF {
            position += 1;
            if position + 2 > bytes.len() {
                return None;
            }
            marker = bytes[position + 1];
        }
        position += 2;
        match marker {
            0xD9 => {
                return (seen_frame && area > 0).then_some(Stream { end: position, area, baseline });
            }
            0x01 | 0xD0..=0xD7 => continue,
            _ => {}
        }
        if position + 2 > bytes.len() {
            return None;
        }
        let length = usize::from(u16::from_be_bytes([bytes[position], bytes[position + 1]]));
        if length < 2 || position + length > bytes.len() {
            return None;
        }
        if matches!(marker, 0xC0..=0xCF) && !matches!(marker, 0xC4 | 0xC8 | 0xCC) {
            if length < 8 {
                return None;
            }
            let height = u16::from_be_bytes([bytes[position + 3], bytes[position + 4]]);
            let width = u16::from_be_bytes([bytes[position + 5], bytes[position + 6]]);
            area = u64::from(width) * u64::from(height);
            baseline = matches!(marker, 0xC0 | 0xC1 | 0xC2);
            seen_frame = true;
        }
        position += length;
        if marker == 0xDA {
            position = skip_entropy_data(bytes, position)?;
        }
    }
}

/// The position of the next marker after entropy-coded data.
fn skip_entropy_data(bytes: &[u8], mut position: usize) -> Option<usize> {
    while position + 1 < bytes.len() {
        if bytes[position] == 0xFF {
            let next = bytes[position + 1];
            if next != 0x00 && !(0xD0..=0xD7).contains(&next) && next != 0xFF {
                return Some(position);
            }
        }
        position += 1;
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn jpeg(width: u32, height: u32) -> Vec<u8> {
        let image = image::RgbImage::from_pixel(width, height, image::Rgb([90, 140, 60]));
        let mut out = Vec::new();
        image::codecs::jpeg::JpegEncoder::new(&mut out).encode_image(&image).unwrap();
        out
    }

    #[test]
    fn the_largest_embedded_preview_wins() {
        let small = jpeg(16, 8);
        let large = jpeg(64, 48);
        let mut container = b"II*\0\x08\0\0\0padding-bytes".to_vec();
        container.extend_from_slice(&small);
        container.extend_from_slice(&[0, 1, 2, 3, 0xFF, 0xD8, 0x00]);
        container.extend_from_slice(&large);
        container.extend_from_slice(b"sensor data");
        let found = largest_embedded_jpeg(&container).unwrap();
        assert_eq!(found, large.as_slice());
        let decoded = image::load_from_memory(found).unwrap();
        assert_eq!((decoded.width(), decoded.height()), (64, 48));
    }

    #[test]
    fn no_jpeg_means_no_preview() {
        assert!(largest_embedded_jpeg(b"II*\0 nothing here").is_none());
        // A start marker followed by garbage is not a stream.
        assert!(largest_embedded_jpeg(&[0xFF, 0xD8, 0xFF, 0x12, 0x00]).is_none());
    }

    #[test]
    fn lossless_sensor_streams_are_skipped() {
        let mut lossless = jpeg(32, 32);
        // Rewrite the SOF0 marker as SOF3, which some RAW files use for sensor data.
        let sof = lossless.windows(2).position(|pair| pair == [0xFF, 0xC0]).unwrap();
        lossless[sof + 1] = 0xC3;
        assert!(largest_embedded_jpeg(&lossless).is_none());
    }
}
