//! HEIC and camera RAW through the operating system's image decoders.
//!
//! macOS decodes both with ImageIO, the framework the native app uses. Windows
//! decodes them with WIC when the HEIF and Raw Image extensions are installed.
//! Other systems, and Windows without those extensions, return `None` and the
//! caller falls back to the JPEG preview embedded in a RAW file.

use image::RgbImage;

/// Upright pixels whose longer side is at most the requested edge, plus the
/// oriented size of the full original.
pub(crate) struct PlatformImage {
    pub image: RgbImage,
    pub source_width: u32,
    pub source_height: u32,
    /// The pixels are already upright. WIC returns stored pixels, so the caller rotates them.
    pub oriented: bool,
}

/// Decode `bytes` at no more than `max_edge` on the longer side.
#[cfg(target_os = "macos")]
pub(crate) fn decode(bytes: &[u8], max_edge: u32) -> Option<PlatformImage> {
    mac::decode(bytes, max_edge)
}

#[cfg(windows)]
pub(crate) fn decode(bytes: &[u8], max_edge: u32) -> Option<PlatformImage> {
    wic::decode(bytes, max_edge)
}

#[cfg(not(any(target_os = "macos", windows)))]
pub(crate) fn decode(_bytes: &[u8], _max_edge: u32) -> Option<PlatformImage> {
    None
}

/// Oriented pixel size without decoding the pixels.
#[cfg(target_os = "macos")]
pub(crate) fn dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    mac::dimensions(bytes)
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    // WIC has to open a decoder for the size anyway; a small decode is cheap enough
    // and only runs for HEIC and RAW files whose headers the `image` crate can't read.
    decode(bytes, 64).map(|decoded| (decoded.source_width, decoded.source_height))
}

#[cfg(target_os = "macos")]
mod mac {
    use std::ffi::c_void;

    use super::PlatformImage;

    type CFTypeRef = *const c_void;

    #[repr(C)]
    struct CGRect {
        x: f64,
        y: f64,
        width: f64,
        height: f64,
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        static kCFTypeDictionaryKeyCallBacks: c_void;
        static kCFTypeDictionaryValueCallBacks: c_void;
        static kCFBooleanTrue: CFTypeRef;
        fn CFDataCreate(allocator: CFTypeRef, bytes: *const u8, length: isize) -> CFTypeRef;
        fn CFDictionaryCreate(
            allocator: CFTypeRef,
            keys: *const CFTypeRef,
            values: *const CFTypeRef,
            count: isize,
            key_callbacks: *const c_void,
            value_callbacks: *const c_void,
        ) -> CFTypeRef;
        fn CFDictionaryGetValue(dictionary: CFTypeRef, key: CFTypeRef) -> CFTypeRef;
        fn CFNumberCreate(allocator: CFTypeRef, kind: isize, value: *const c_void) -> CFTypeRef;
        fn CFNumberGetValue(number: CFTypeRef, kind: isize, value: *mut c_void) -> u8;
        fn CFRelease(object: CFTypeRef);
    }

    #[link(name = "ImageIO", kind = "framework")]
    extern "C" {
        static kCGImageSourceCreateThumbnailFromImageAlways: CFTypeRef;
        static kCGImageSourceCreateThumbnailWithTransform: CFTypeRef;
        static kCGImageSourceThumbnailMaxPixelSize: CFTypeRef;
        static kCGImageSourceShouldCache: CFTypeRef;
        static kCGImagePropertyPixelWidth: CFTypeRef;
        static kCGImagePropertyPixelHeight: CFTypeRef;
        static kCGImagePropertyOrientation: CFTypeRef;
        fn CGImageSourceCreateWithData(data: CFTypeRef, options: CFTypeRef) -> CFTypeRef;
        fn CGImageSourceGetCount(source: CFTypeRef) -> usize;
        fn CGImageSourceCopyPropertiesAtIndex(source: CFTypeRef, index: usize, options: CFTypeRef) -> CFTypeRef;
        fn CGImageSourceCreateThumbnailAtIndex(source: CFTypeRef, index: usize, options: CFTypeRef) -> CFTypeRef;
    }

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        static kCGColorSpaceSRGB: CFTypeRef;
        fn CGColorSpaceCreateWithName(name: CFTypeRef) -> CFTypeRef;
        fn CGImageGetWidth(image: CFTypeRef) -> usize;
        fn CGImageGetHeight(image: CFTypeRef) -> usize;
        fn CGBitmapContextCreate(
            data: *mut c_void,
            width: usize,
            height: usize,
            bits_per_component: usize,
            bytes_per_row: usize,
            space: CFTypeRef,
            bitmap_info: u32,
        ) -> CFTypeRef;
        fn CGContextDrawImage(context: CFTypeRef, rect: CGRect, image: CFTypeRef);
    }

    const NUMBER_SINT64: isize = 4;
    /// `kCGImageAlphaNoneSkipLast`: RGBX, one byte per channel.
    const RGBX: u32 = 5;

    /// Releases a Core Foundation object when dropped.
    struct Owned(CFTypeRef);

    impl Owned {
        fn new(object: CFTypeRef) -> Option<Self> {
            (!object.is_null()).then_some(Self(object))
        }
    }

    impl Drop for Owned {
        fn drop(&mut self) {
            unsafe { CFRelease(self.0) }
        }
    }

    fn source(bytes: &[u8]) -> Option<Owned> {
        let length = isize::try_from(bytes.len()).ok()?;
        unsafe {
            let data = Owned::new(CFDataCreate(std::ptr::null(), bytes.as_ptr(), length))?;
            let source = Owned::new(CGImageSourceCreateWithData(data.0, std::ptr::null()))?;
            (CGImageSourceGetCount(source.0) > 0).then_some(source)
        }
    }

    fn number(dictionary: CFTypeRef, key: CFTypeRef) -> Option<i64> {
        unsafe {
            let value = CFDictionaryGetValue(dictionary, key);
            if value.is_null() {
                return None;
            }
            let mut out: i64 = 0;
            (CFNumberGetValue(value, NUMBER_SINT64, (&mut out as *mut i64).cast()) != 0).then_some(out)
        }
    }

    fn oriented_size(source: &Owned) -> Option<(u32, u32)> {
        unsafe {
            let properties = Owned::new(CGImageSourceCopyPropertiesAtIndex(source.0, 0, std::ptr::null()))?;
            let width = u32::try_from(number(properties.0, kCGImagePropertyPixelWidth)?).ok()?;
            let height = u32::try_from(number(properties.0, kCGImagePropertyPixelHeight)?).ok()?;
            let orientation = number(properties.0, kCGImagePropertyOrientation).unwrap_or(1);
            if width == 0 || height == 0 {
                return None;
            }
            Some(if (5..=8).contains(&orientation) { (height, width) } else { (width, height) })
        }
    }

    pub(super) fn dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
        oriented_size(&source(bytes)?)
    }

    pub(super) fn decode(bytes: &[u8], max_edge: u32) -> Option<PlatformImage> {
        let source = source(bytes)?;
        let (source_width, source_height) = oriented_size(&source)?;
        let edge = i64::from(max_edge.min(source_width.max(source_height)).max(1));
        unsafe {
            let edge_number = Owned::new(CFNumberCreate(std::ptr::null(), NUMBER_SINT64, (&edge as *const i64).cast()))?;
            let keys = [
                kCGImageSourceCreateThumbnailFromImageAlways,
                kCGImageSourceCreateThumbnailWithTransform,
                kCGImageSourceThumbnailMaxPixelSize,
                kCGImageSourceShouldCache,
            ];
            let values = [kCFBooleanTrue, kCFBooleanTrue, edge_number.0, kCFBooleanTrue];
            let options = Owned::new(CFDictionaryCreate(
                std::ptr::null(),
                keys.as_ptr(),
                values.as_ptr(),
                keys.len() as isize,
                &kCFTypeDictionaryKeyCallBacks,
                &kCFTypeDictionaryValueCallBacks,
            ))?;
            let image = Owned::new(CGImageSourceCreateThumbnailAtIndex(source.0, 0, options.0))?;
            let width = CGImageGetWidth(image.0);
            let height = CGImageGetHeight(image.0);
            if width == 0 || height == 0 || width > 16_384 || height > 16_384 {
                return None;
            }
            let row = width * 4;
            let mut pixels = vec![0u8; row * height];
            let space = Owned::new(CGColorSpaceCreateWithName(kCGColorSpaceSRGB))?;
            let context = Owned::new(CGBitmapContextCreate(
                pixels.as_mut_ptr().cast(),
                width,
                height,
                8,
                row,
                space.0,
                RGBX,
            ))?;
            let rect = CGRect { x: 0.0, y: 0.0, width: width as f64, height: height as f64 };
            CGContextDrawImage(context.0, rect, image.0);
            drop(context);
            let rgb: Vec<u8> = pixels.chunks_exact(4).flat_map(|pixel| [pixel[0], pixel[1], pixel[2]]).collect();
            let image = image::RgbImage::from_raw(width as u32, height as u32, rgb)?;
            Some(PlatformImage { image, source_width, source_height, oriented: true })
        }
    }
}

#[cfg(windows)]
pub(crate) use wic::missing_wic_decoder;

#[cfg(windows)]
mod wic {
    use windows::Win32::Graphics::Imaging::{
        CLSID_WICImagingFactory, GUID_WICPixelFormat24bppRGB, IWICBitmapSource, IWICImagingFactory,
        WICBitmapDitherTypeNone, WICBitmapInterpolationModeFant, WICBitmapPaletteTypeCustom,
        WICDecodeMetadataCacheOnDemand,
    };
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED};
    use windows_core::Interface;

    use super::PlatformImage;

    // Balance each successful CoInitializeEx, including S_FALSE on a reused thread.
    struct Apartment(bool);

    impl Apartment {
        fn enter() -> Option<Self> {
            let status = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
            (status.is_ok() || status == windows::Win32::Foundation::RPC_E_CHANGED_MODE)
                .then_some(Self(status.is_ok()))
        }
    }

    impl Drop for Apartment {
        fn drop(&mut self) {
            if self.0 { unsafe { windows::Win32::System::Com::CoUninitialize() }; }
        }
    }

    pub(crate) fn missing_wic_decoder(path: &str, kind: crate::ImageExtension) -> bool {
        use windows::core::HSTRING;
        use windows::Win32::Foundation::{GENERIC_READ, WINCODEC_ERR_COMPONENTNOTFOUND, WINCODEC_ERR_UNKNOWNIMAGEFORMAT};
        use windows::Win32::Graphics::Imaging::{GUID_ContainerFormatTiff, WICConvertBitmapSource, WICRect};

        let Some(_apartment) = Apartment::enter() else { return false };
        let result = (|| unsafe {
            let factory: IWICImagingFactory = CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER)?;
            let decoder = factory.CreateDecoderFromFilename(&HSTRING::from(path), None, GENERIC_READ, WICDecodeMetadataCacheOnDemand)?;
            // A generic TIFF reader can expose a RAW file's embedded image without
            // understanding the camera data. It is not an original RAW decoder.
            if kind == crate::ImageExtension::Raw && decoder.GetContainerFormat()? == GUID_ContainerFormatTiff {
                return Ok(true);
            }
            let frame = decoder.GetFrame(0)?;
            let source = WICConvertBitmapSource(&GUID_WICPixelFormat24bppRGB, &frame)?;
            // Some codecs defer opening the image until pixels are requested.
            source.CopyPixels(&WICRect { X: 0, Y: 0, Width: 1, Height: 1 }, 3, &mut [0; 3])?;
            Ok(false)
        })();
        result.unwrap_or_else(|error: windows::core::Error| {
            matches!(error.code(), WINCODEC_ERR_COMPONENTNOTFOUND | WINCODEC_ERR_UNKNOWNIMAGEFORMAT)
        })
    }

    pub(super) fn decode(bytes: &[u8], max_edge: u32) -> Option<PlatformImage> {
        unsafe {
            let _apartment = Apartment::enter()?;
            let factory: IWICImagingFactory = CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER).ok()?;
            let stream = factory.CreateStream().ok()?;
            stream.InitializeFromMemory(bytes).ok()?;
            let decoder = factory
                .CreateDecoderFromStream(&stream, std::ptr::null(), WICDecodeMetadataCacheOnDemand)
                .ok()?;
            let frame = decoder.GetFrame(0).ok()?;
            let (mut width, mut height) = (0u32, 0u32);
            frame.GetSize(&mut width, &mut height).ok()?;
            if width == 0 || height == 0 {
                return None;
            }
            let long_edge = width.max(height);
            let mut source: IWICBitmapSource = frame.cast().ok()?;
            let (mut out_width, mut out_height) = (width, height);
            if long_edge > max_edge {
                let scale = f64::from(max_edge) / f64::from(long_edge);
                out_width = ((f64::from(width) * scale).round() as u32).max(1);
                out_height = ((f64::from(height) * scale).round() as u32).max(1);
                let scaler = factory.CreateBitmapScaler().ok()?;
                scaler.Initialize(&source, out_width, out_height, WICBitmapInterpolationModeFant).ok()?;
                source = scaler.cast().ok()?;
            }
            let converter = factory.CreateFormatConverter().ok()?;
            converter
                .Initialize(
                    &source,
                    &GUID_WICPixelFormat24bppRGB,
                    WICBitmapDitherTypeNone,
                    None,
                    0.0,
                    WICBitmapPaletteTypeCustom,
                )
                .ok()?;
            let stride = out_width.checked_mul(3)?;
            let mut pixels = vec![0u8; (stride as usize).checked_mul(out_height as usize)?];
            converter.CopyPixels(std::ptr::null(), stride, &mut pixels).ok()?;
            let image = image::RgbImage::from_raw(out_width, out_height, pixels)?;
            // WIC returns the stored pixels. The caller applies the EXIF orientation.
            Some(PlatformImage { image, source_width: width, source_height: height, oriented: false })
        }
    }
}
