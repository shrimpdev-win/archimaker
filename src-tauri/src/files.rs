use crate::error::{CmdError, CmdResult};
use crate::limits;
use std::fs::{self, File};
use std::io::{self, Write};
use std::path::Path;
use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

fn write_replacing(path: &Path, write: impl FnOnce(&mut File) -> io::Result<()>) -> io::Result<()> {
    let parent = path.parent().ok_or(io::ErrorKind::InvalidInput)?;
    let temp = parent.join(format!(".archimaker-{}.tmp", uuid::Uuid::new_v4()));
    let mut file = File::create_new(&temp)?;
    let result = write(&mut file).and_then(|_| file.sync_all());
    drop(file);
    let result = result.and_then(|_| fs::rename(&temp, path));
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}

pub fn atomic_write(path: &Path, data: &[u8]) -> io::Result<()> {
    write_replacing(path, |f| f.write_all(data))
}

fn extensions(mime: &str) -> &'static [&'static str] {
    match mime {
        "image/jpeg" => &["jpg", "jpeg"],
        "image/webp" => &["webp"],
        limits::PSD_MIME => &["psd"],
        _ => &["png"],
    }
}

fn filter_name(mime: &str) -> &'static str {
    if mime == limits::PSD_MIME {
        "Photoshop 문서"
    } else {
        "이미지"
    }
}

fn safe_file_name(suggested: &str, mime: &str) -> String {
    let leaf = suggested.rsplit(['/', '\\']).next().unwrap_or("");
    let stem = Path::new(leaf)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("");
    let clean: String = stem
        .chars()
        .filter(|c| !c.is_control() && !r#"<>:"/\|?*"#.contains(*c))
        .take(80)
        .collect();
    let clean = clean.trim_matches(['.', ' ']);
    let device = clean.split('.').next().unwrap_or("").to_ascii_uppercase();
    let reserved = matches!(
        device.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) || (["COM", "LPT"].iter().any(|p| {
        device.strip_prefix(p).is_some_and(|n| {
            n.len() == 1 && n.as_bytes()[0].is_ascii_digit() || matches!(n, "¹" | "²" | "³")
        })
    }));
    let stem = if clean.is_empty() || reserved {
        "ArchiMaker"
    } else {
        clean
    };
    format!("{stem}.{}", extensions(mime)[0])
}

#[tauri::command]
pub async fn save_image(
    app: AppHandle,
    file_name: String,
    data: String,
) -> CmdResult<Option<String>> {
    let _slot = limits::file_permit()?;
    // Images and the layer tool's PSD export; the type comes from the bytes,
    // never from the suggested name.
    let (bytes, mime) = limits::decode_saveable(&data)?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_file_name(safe_file_name(&file_name, mime))
        .add_filter(filter_name(mime), extensions(mime))
        .save_file(move |p| {
            let _ = tx.send(p);
        });
    let Some(path) = rx
        .await
        .map_err(|_| CmdError::new("io", "저장 창이 닫혔습니다."))?
    else {
        return Ok(None);
    };
    let path = path
        .into_path()
        .map_err(|_| CmdError::new("io", "저장 위치를 확인하세요."))?;
    if !path
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|ext| {
            extensions(mime)
                .iter()
                .any(|ok| ok.eq_ignore_ascii_case(ext))
        })
    {
        return Err(CmdError::new(
            "bad_request",
            "파일 확장자가 이미지 형식과 일치하지 않습니다.",
        ));
    }
    tauri::async_runtime::spawn_blocking(move || {
        atomic_write(&path, &bytes).map_err(|_| {
            CmdError::new(
                "io",
                "이미지를 저장할 수 없습니다. 디스크 공간과 쓰기 권한을 확인하세요.",
            )
        })?;
        Ok(Some(path.display().to_string()))
    })
    .await
    .map_err(|_| CmdError::new("io", "저장을 완료하지 못했습니다."))?
}

fn official_url(target: &str) -> CmdResult<&'static str> {
    match target {
        "openai_api_keys" => Ok("https://platform.openai.com/api-keys"),
        "gemini_api_keys" => Ok("https://aistudio.google.com/apikey"),
        "openai_billing_limits" => Ok("https://platform.openai.com/settings/organization/limits"),
        "gemini_billing_limits" => Ok("https://ai.google.dev/gemini-api/docs/billing"),
        "codex_docs" => Ok("https://developers.openai.com/codex/cli/"),
        "agy_docs" => Ok("https://antigravity.google/docs/cli-getting-started?app=antigravity"),
        "openai_privacy" => Ok("https://openai.com/policies/privacy-policy/"),
        "google_ai_terms" => Ok("https://ai.google.dev/gemini-api/terms"),
        "webview2_runtime" => Ok("https://developer.microsoft.com/en-us/microsoft-edge/webview2/"),
        _ => Err(CmdError::new("bad_request", "등록되지 않은 링크입니다.")),
    }
}

#[tauri::command]
pub fn open_official_url(app: AppHandle, target: String) -> CmdResult<()> {
    app.opener()
        .open_url(official_url(&target)?, None::<&str>)
        .map_err(|_| CmdError::new("io", "기본 브라우저를 열 수 없습니다."))
}

#[tauri::command]
pub async fn pick_cli_executable(app: AppHandle, kind: String) -> CmdResult<Option<String>> {
    let title = match kind.as_str() {
        "codex" => "Codex CLI 실행 파일 선택",
        "agy" => "Antigravity CLI 실행 파일 선택",
        _ => return Err(CmdError::new("bad_request", "알 수 없는 CLI입니다.")),
    };
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_title(title)
        .add_filter("Windows 실행 파일", &["exe"])
        .pick_file(move |p| {
            let _ = tx.send(p);
        });
    let Some(p) = rx
        .await
        .map_err(|_| CmdError::new("io", "파일 선택 창이 닫혔습니다."))?
    else {
        return Ok(None);
    };
    let p = p
        .into_path()
        .map_err(|_| CmdError::new("invalid_cli_path", "로컬 실행 파일을 선택하세요."))?;
    crate::cli::record_selection(&kind, &p)?;
    Ok(Some(p.display().to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn keeps_image_type_and_discards_unsafe_names() {
        assert_eq!(safe_file_name("../도면.txt", "image/png"), "도면.png");
        assert_eq!(safe_file_name("NUL.jpg", "image/webp"), "ArchiMaker.webp");
        assert_eq!(safe_file_name("레이어.png", limits::PSD_MIME), "레이어.psd");
        assert_eq!(extensions(limits::PSD_MIME), ["psd"]);
        assert_eq!(filter_name(limits::PSD_MIME), "Photoshop 문서");
        assert_eq!(filter_name("image/png"), "이미지");
        assert!(official_url("https://example.org").is_err());
        assert!(official_url("codex_docs")
            .unwrap()
            .starts_with("https://developers.openai.com/"));
        assert!(official_url("openai_billing_limits")
            .unwrap()
            .starts_with("https://platform.openai.com/"));
        assert!(official_url("gemini_billing_limits")
            .unwrap()
            .starts_with("https://ai.google.dev/"));
    }
    #[test]
    fn failed_replacement_preserves_previous_file() {
        let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&dir).unwrap();
        let path = dir.join("image.png");
        atomic_write(&path, b"old").unwrap();
        let failed = write_replacing(&path, |f| {
            f.write_all(b"partial")?;
            Err(io::ErrorKind::StorageFull.into())
        });
        assert!(failed.is_err());
        assert_eq!(fs::read(&path).unwrap(), b"old");
        atomic_write(&path, b"complete").unwrap();
        assert_eq!(fs::read(path).unwrap(), b"complete");
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        fs::remove_dir_all(dir).unwrap();
    }
}
