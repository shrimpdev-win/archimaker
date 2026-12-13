use crate::error::{CmdError, CmdResult};
use base64::{engine::general_purpose::STANDARD, Engine};
use tokio::sync::{Semaphore, SemaphorePermit};

pub const MAX_IMAGES: usize = 12;
pub const MAX_IMAGE_BYTES: usize = 32 * 1024 * 1024;
pub const MAX_TOTAL_BYTES: usize = 128 * 1024 * 1024;
static SLOTS: Semaphore = Semaphore::const_new(4);

static STATUS_SLOTS: Semaphore = Semaphore::const_new(2);
static FILE_SLOTS: Semaphore = Semaphore::const_new(1);

pub fn status_permit() -> CmdResult<SemaphorePermit<'static>> {
    acquire(&STATUS_SLOTS)
}
pub fn file_permit() -> CmdResult<SemaphorePermit<'static>> {
    acquire(&FILE_SLOTS)
}
pub fn permit() -> CmdResult<SemaphorePermit<'static>> {
    acquire(&SLOTS)
}

fn acquire(slots: &'static Semaphore) -> CmdResult<SemaphorePermit<'static>> {
    slots
        .try_acquire()
        .map_err(|_| CmdError::new("busy", "다른 작업이 완료된 후 다시 시도하세요."))
}

fn decoded_length(data: &str) -> CmdResult<usize> {
    decoded_length_within(data, MAX_IMAGE_BYTES, "이미지는 한 장당 최대 32 MiB입니다.")
}

fn decoded_length_within(data: &str, max: usize, too_large: &str) -> CmdResult<usize> {
    let bytes = data.as_bytes();
    if bytes.is_empty() || !bytes.len().is_multiple_of(4) || bytes.len() > max.div_ceil(3) * 4 {
        return Err(CmdError::new(
            "bad_request",
            "이미지 데이터의 길이가 올바르지 않습니다.",
        ));
    }
    let padding = bytes
        .iter()
        .rev()
        .take(2)
        .take_while(|&&c| c == b'=')
        .count();
    let length = bytes.len() / 4 * 3 - padding;
    if length > max {
        return Err(CmdError::new("bad_request", too_large));
    }
    Ok(length)
}

pub fn validate_images<'a>(images: impl Iterator<Item = &'a str>) -> CmdResult<()> {
    let mut total = 0;
    for (index, image) in images.enumerate() {
        total += decoded_length(image)?;
        if index >= MAX_IMAGES || total > MAX_TOTAL_BYTES {
            return Err(CmdError::new(
                "bad_request",
                "이미지는 최대 12장, 합계 128 MiB까지 사용할 수 있습니다.",
            ));
        }
    }
    Ok(())
}

pub fn image_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        Some("image/jpeg")
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        Some("image/webp")
    } else {
        None
    }
}

pub fn decode_image(data: &str) -> CmdResult<(Vec<u8>, &'static str)> {
    decoded_length(data)?;
    let bytes = STANDARD
        .decode(data)
        .map_err(|_| CmdError::new("bad_request", "이미지 인코딩을 확인하세요."))?;
    let mime = image_mime(&bytes).ok_or_else(|| {
        CmdError::new("bad_request", "PNG, JPEG, WebP 파일만 사용할 수 있습니다.")
    })?;
    Ok((bytes, mime))
}

// Layered Photoshop documents the layer tool exports. Save-only: PSD is never
// accepted as AI input (`decode_image`/`image_mime` above stay image-only).
pub const PSD_MIME: &str = "image/vnd.adobe.photoshop";
// Twelve full-frame 2048² RGBA layers are 192 MiB raw before RLE.
pub const MAX_PSD_BYTES: usize = 256 * 1024 * 1024;

// "8BPS" + version 1. Version 2 is PSB (large document), which we never write.
pub fn is_psd(bytes: &[u8]) -> bool {
    bytes.starts_with(b"8BPS\x00\x01")
}

// What `save_image` writes: an image (32 MiB) or a PSD (256 MiB).
pub fn decode_saveable(data: &str) -> CmdResult<(Vec<u8>, &'static str)> {
    decoded_length_within(data, MAX_PSD_BYTES, "PSD 파일은 최대 256 MiB입니다.")?;
    let bytes = STANDARD
        .decode(data)
        .map_err(|_| CmdError::new("bad_request", "이미지 인코딩을 확인하세요."))?;
    if is_psd(&bytes) {
        return Ok((bytes, PSD_MIME));
    }
    let mime = image_mime(&bytes).ok_or_else(|| {
        CmdError::new(
            "bad_request",
            "PNG, JPEG, WebP, PSD 파일만 저장할 수 있습니다.",
        )
    })?;
    if bytes.len() > MAX_IMAGE_BYTES {
        return Err(CmdError::new(
            "bad_request",
            "이미지는 한 장당 최대 32 MiB입니다.",
        ));
    }
    Ok((bytes, mime))
}

pub const STDERR_LIMIT: usize = 64 * 1024;

pub async fn stderr_tail(mut stream: impl tokio::io::AsyncRead + Unpin) -> std::io::Result<String> {
    use tokio::io::AsyncReadExt;
    let mut tail = std::collections::VecDeque::<u8>::with_capacity(STDERR_LIMIT);
    let mut chunk = [0; 8192];
    loop {
        let n = stream.read(&mut chunk).await?;
        if n == 0 {
            break;
        }
        let overflow = (tail.len() + n).saturating_sub(STDERR_LIMIT);
        tail.drain(..overflow);
        tail.extend(&chunk[..n]);
    }
    Ok(String::from_utf8_lossy(tail.make_contiguous()).into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn status_and_save_do_not_use_generation_slots() {
        let _runs: Vec<_> = (0..4).map(|_| permit().unwrap()).collect();
        assert!(permit().is_err());
        let _status = status_permit().unwrap();
        let _save = file_permit().unwrap();
    }

    #[test]
    fn validates_signatures_and_count() {
        assert_eq!(image_mime(b"RIFF0000WAVE"), None);
        assert_eq!(image_mime(b"RIFF0000WEBP"), Some("image/webp"));
        assert_eq!(image_mime(b"\x89PNG\r\n\x1a\n"), Some("image/png"));
        assert_eq!(image_mime(&[255, 216, 255]), Some("image/jpeg"));
        assert!(decode_image("AAAA").is_err());
        assert!(validate_images(std::iter::repeat_n("AAAA", 12)).is_ok());
        assert!(validate_images(std::iter::repeat_n("AAAA", 13)).is_err());
    }

    #[test]
    fn accepts_128_mib_in_total_but_rejects_one_extra_byte() {
        // Reuse one encoded 32 MiB buffer; validation only reads its length and padding.
        let mut image = "A".repeat(MAX_IMAGE_BYTES.div_ceil(3) * 4 - 1);
        image.push('=');
        let at_limit = std::iter::repeat_n(image.as_str(), 4);
        assert!(validate_images(at_limit.clone()).is_ok());
        assert!(validate_images(at_limit.chain(["AA=="])).is_err());
    }

    fn psd_header(version: u8) -> Vec<u8> {
        let mut b = b"8BPS".to_vec();
        b.extend([
            0, version, 0, 0, 0, 0, 0, 0, 0, 3, 0, 0, 0, 4, 0, 0, 0, 4, 0, 8, 0, 3,
        ]);
        b
    }

    #[test]
    fn psd_is_saveable_but_never_ai_input() {
        let psd = STANDARD.encode(psd_header(1));
        assert_eq!(image_mime(&psd_header(1)), None);
        assert!(decode_image(&psd).is_err());
        let (bytes, mime) = decode_saveable(&psd).unwrap();
        assert_eq!(mime, PSD_MIME);
        assert_eq!(bytes, psd_header(1));
        // PSB (version 2) and unknown data are refused.
        assert!(decode_saveable(&STANDARD.encode(psd_header(2))).is_err());
        assert!(decode_saveable(&STANDARD.encode(b"GIF89a__")).is_err());
        let png = STANDARD.encode(b"\x89PNG\r\n\x1a\n");
        assert_eq!(decode_saveable(&png).unwrap().1, "image/png");
    }

    #[test]
    fn saveable_limits_are_per_format() {
        // A PNG over 32 MiB is refused even though PSDs may be larger.
        let mut big_png = b"\x89PNG\r\n\x1a\n".to_vec();
        big_png.resize(MAX_IMAGE_BYTES + 3, 0);
        assert!(decode_saveable(&STANDARD.encode(&big_png)).is_err());
        let mut big_psd = psd_header(1);
        big_psd.resize(MAX_IMAGE_BYTES + 3, 0);
        assert!(decode_saveable(&STANDARD.encode(&big_psd)).is_ok());
        // Length is checked before decoding anything.
        let over = "A".repeat((MAX_PSD_BYTES.div_ceil(3) + 1) * 4);
        assert!(decode_saveable(&over).is_err());
    }
}
