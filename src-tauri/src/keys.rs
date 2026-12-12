//! Per-Windows-user API credentials. The webview receives only configured flags and hints.

use crate::error::{CmdError, CmdResult};
use crate::local_files::open_checked;
use serde::Serialize;
use std::{
    fs::{self, File},
    io::{self, Read},
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{AppHandle, Manager};

const MAX_KEY_BYTES: usize = 4096;
const MAX_BLOB_BYTES: usize = 65536;
static VAULT_LOCK: Mutex<()> = Mutex::new(());

#[derive(Clone, Copy)]
enum Provider {
    OpenAi,
    Gemini,
}

impl Provider {
    fn parse(value: &str) -> CmdResult<Self> {
        match value {
            "openai" => Ok(Self::OpenAi),
            "gemini" => Ok(Self::Gemini),
            _ => Err(CmdError::new(
                "bad_request",
                "지원하지 않는 API 공급자입니다.",
            )),
        }
    }

    fn name(self) -> &'static str {
        match self {
            Self::OpenAi => "openai",
            Self::Gemini => "gemini",
        }
    }

    fn file_name(self) -> &'static str {
        match self {
            Self::OpenAi => "openai.dpapi",
            Self::Gemini => "gemini.dpapi",
        }
    }

    #[cfg(windows)]
    fn entropy(self) -> &'static [u8] {
        match self {
            Self::OpenAi => b"dev.archimaker.desktop:api-vault:v1:openai",
            Self::Gemini => b"dev.archimaker.desktop:api-vault:v1:gemini",
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiKeyStatus {
    openai_configured: bool,
    openai_hint: Option<String>,
    gemini_configured: bool,
    gemini_hint: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiKeyTestResult {
    ok: bool,
    provider: &'static str,
    message: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    model_count: Option<usize>,
}

fn vault_error() -> CmdError {
    CmdError::new(
        "key_vault",
        "이 Windows 사용자 계정의 API 키 저장소에 접근하지 못했습니다.",
    )
}

fn validate_key(key: &str) -> CmdResult<()> {
    if key.is_empty() || key.len() > MAX_KEY_BYTES || !key.bytes().all(|c| c.is_ascii_graphic()) {
        return Err(CmdError::new(
            "bad_request",
            "공백이나 제어 문자가 없는 API 키를 입력하세요.",
        ));
    }
    Ok(())
}

fn mask(key: &str) -> String {
    let prefix = if key.starts_with("sk-") {
        "sk-"
    } else if key.starts_with("AIza") {
        "AIza"
    } else {
        ""
    };
    // Leave at least four undisclosed bytes between a known prefix and its hint.
    if key.len() < prefix.len() + 8 || !key.is_ascii() {
        return "••••".into();
    }
    format!("{prefix}...{}", &key[key.len() - 4..])
}

fn wipe(bytes: &mut [u8]) {
    for byte in bytes {
        // The buffer is about to be freed; retain the overwrite even under LTO.
        unsafe { std::ptr::write_volatile(byte, 0) };
    }
}

#[cfg(windows)]
fn dpapi(provider: Provider, input: &[u8], encrypt: bool) -> CmdResult<Vec<u8>> {
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::{
        Foundation::LocalFree,
        Security::Cryptography::{
            CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
        },
    };
    let blob = |bytes: &[u8]| CRYPT_INTEGER_BLOB {
        cbData: bytes.len() as u32,
        pbData: bytes.as_ptr().cast_mut(),
    };
    let source = blob(input);
    let entropy = blob(provider.entropy());
    let mut output = CRYPT_INTEGER_BLOB::default();
    // Both API calls read input and entropy for the duration of the call.
    // DPAPI owns the returned allocation until we release it with LocalFree.
    let ok = unsafe {
        if encrypt {
            CryptProtectData(
                &source,
                null(),
                &entropy,
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        } else {
            CryptUnprotectData(
                &source,
                null_mut(),
                &entropy,
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        }
    };
    if ok == 0 || output.pbData.is_null() {
        return Err(vault_error());
    }
    let bytes = unsafe { std::slice::from_raw_parts_mut(output.pbData, output.cbData as usize) };
    let limit = if encrypt {
        MAX_BLOB_BYTES
    } else {
        MAX_KEY_BYTES
    };
    let result = if !bytes.is_empty() && bytes.len() <= limit {
        Ok(bytes.to_vec())
    } else {
        Err(vault_error())
    };
    if !encrypt {
        wipe(bytes);
    }
    unsafe { LocalFree(output.pbData.cast()) };
    result
}

#[cfg(not(windows))]
fn dpapi(_provider: Provider, _input: &[u8], _encrypt: bool) -> CmdResult<Vec<u8>> {
    Err(CmdError::new(
        "unsupported",
        "API 키 보관함은 Windows에서 사용할 수 있습니다.",
    ))
}

struct Vault {
    path: PathBuf,
    _app_dir: File,
    _secrets_dir: File,
}

impl Vault {
    fn open(root: &Path, create: bool) -> CmdResult<Option<Self>> {
        fn directory(path: &Path, create: bool) -> io::Result<File> {
            if create {
                match fs::create_dir(path) {
                    Ok(()) => {}
                    Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
                    Err(e) => return Err(e),
                }
            }
            open_checked(path, true)
        }
        let open = || -> io::Result<Self> {
            let app_dir = directory(root, create)?;
            let path = root.join("secrets");
            let secrets_dir = directory(&path, create)?;
            Ok(Self {
                path,
                _app_dir: app_dir,
                _secrets_dir: secrets_dir,
            })
        };
        match open() {
            Ok(vault) => Ok(Some(vault)),
            Err(e) if !create && e.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(_) => Err(vault_error()),
        }
    }

    fn load(&self, provider: Provider) -> CmdResult<Option<String>> {
        let file = match open_checked(&self.path.join(provider.file_name()), false) {
            Ok(file) => file,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err(vault_error()),
        };
        let mut blob = Vec::new();
        file.take(MAX_BLOB_BYTES as u64 + 1)
            .read_to_end(&mut blob)
            .map_err(|_| vault_error())?;
        if blob.is_empty() || blob.len() > MAX_BLOB_BYTES {
            return Err(vault_error());
        }
        let bytes = dpapi(provider, &blob, false)?;
        let key = String::from_utf8(bytes).map_err(|e| {
            wipe(&mut e.into_bytes());
            vault_error()
        })?;
        if validate_key(&key).is_err() {
            wipe(&mut key.into_bytes());
            return Err(vault_error());
        }
        Ok(Some(key))
    }

    fn store(&self, provider: Provider, key: String) -> CmdResult<()> {
        let mut bytes = key.into_bytes();
        let sealed = dpapi(provider, &bytes, true);
        wipe(&mut bytes);
        let sealed = sealed?;
        let path = self.path.join(provider.file_name());
        match open_checked(&path, false) {
            Ok(_) => {}
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            Err(_) => return Err(vault_error()),
        }
        crate::files::atomic_write(&path, &sealed).map_err(|_| vault_error())
    }

    fn delete(&self, provider: Provider) -> CmdResult<()> {
        let path = self.path.join(provider.file_name());
        match open_checked(&path, false) {
            Ok(file) => drop(file),
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(_) => return Err(vault_error()),
        }
        match fs::remove_file(path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(_) => Err(vault_error()),
        }
    }
}

fn status(vault: Option<&Vault>) -> CmdResult<ApiKeyStatus> {
    let hint = |provider| -> CmdResult<Option<String>> {
        let Some(vault) = vault else { return Ok(None) };
        Ok(vault.load(provider)?.map(|key| {
            let hint = mask(&key);
            wipe(&mut key.into_bytes());
            hint
        }))
    };
    let openai_hint = hint(Provider::OpenAi)?;
    let gemini_hint = hint(Provider::Gemini)?;
    Ok(ApiKeyStatus {
        openai_configured: openai_hint.is_some(),
        openai_hint,
        gemini_configured: gemini_hint.is_some(),
        gemini_hint,
    })
}

async fn with_vault<T: Send + 'static>(
    app: &AppHandle,
    create: bool,
    operation: impl FnOnce(Option<&Vault>) -> CmdResult<T> + Send + 'static,
) -> CmdResult<T> {
    let root = app.path().app_local_data_dir().map_err(|_| vault_error())?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = VAULT_LOCK.lock().map_err(|_| vault_error())?;
        let vault = Vault::open(&root, create)?;
        operation(vault.as_ref())
    })
    .await
    .map_err(|_| vault_error())?
}

pub async fn load_api_key(app: &AppHandle, provider: &str) -> CmdResult<Option<String>> {
    let provider = Provider::parse(provider)?;
    with_vault(app, false, move |vault| match vault {
        Some(vault) => vault.load(provider),
        None => Ok(None),
    })
    .await
}

#[tauri::command]
pub async fn api_key_status(app: AppHandle) -> CmdResult<ApiKeyStatus> {
    with_vault(&app, false, status).await
}

#[tauri::command]
pub async fn api_key_set(
    app: AppHandle,
    provider: String,
    api_key: String,
) -> CmdResult<ApiKeyStatus> {
    let provider = Provider::parse(&provider)?;
    validate_key(&api_key)?;
    with_vault(&app, true, move |vault| {
        let vault = vault.ok_or_else(vault_error)?;
        vault.store(provider, api_key)?;
        status(Some(vault))
    })
    .await
}

#[tauri::command]
pub async fn api_key_delete(app: AppHandle, provider: String) -> CmdResult<ApiKeyStatus> {
    let provider = Provider::parse(&provider)?;
    with_vault(&app, false, move |vault| {
        if let Some(vault) = vault {
            vault.delete(provider)?;
        }
        status(vault)
    })
    .await
}

#[tauri::command]
pub async fn api_key_test(app: AppHandle, provider: String) -> CmdResult<ApiKeyTestResult> {
    let provider = Provider::parse(&provider)?.name();
    let Some(key) = load_api_key(&app, provider).await? else {
        return Ok(ApiKeyTestResult {
            ok: false,
            provider,
            message: "먼저 API 키를 저장하세요.",
            model_count: None,
        });
    };
    let model_count = crate::api_providers::test_key(provider, key).await?;
    Ok(ApiKeyTestResult {
        ok: true,
        provider,
        message: "API 키로 모델 목록을 조회했습니다.",
        model_count: Some(model_count),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hints_hide_short_keys_and_never_expose_the_middle() {
        assert_eq!(mask("sk-1234"), "••••");
        assert_eq!(mask("x"), "••••");
        assert_eq!(mask("sk-example-1234"), "sk-...1234");
        assert_eq!(mask("AIzaexample-1234"), "AIza...1234");
        assert_eq!(mask("example-1234"), "...1234");
    }

    #[test]
    fn keys_are_single_header_values_and_providers_are_fixed() {
        assert!(validate_key("sk-synthetic").is_ok());
        for value in ["", " embedded space ", "bad\r\nheader", "bad\0header", "ü"] {
            assert!(validate_key(value).is_err());
        }
        assert!(validate_key(&"a".repeat(MAX_KEY_BYTES + 1)).is_err());
        assert!(Provider::parse("../other").is_err());
    }

    #[cfg(windows)]
    #[test]
    fn dpapi_vault_roundtrips_replaces_and_deletes_only_its_provider() {
        let path = std::env::temp_dir().join(format!("archimaker-vault-{}", uuid::Uuid::new_v4()));
        let vault = Vault::open(&path, true).unwrap().unwrap();
        let key = "synthetic-key-for-test-0123";
        vault.store(Provider::OpenAi, key.into()).unwrap();
        let blob = fs::read(vault.path.join(Provider::OpenAi.file_name())).unwrap();
        assert!(!blob.windows(key.len()).any(|w| w == key.as_bytes()));
        assert!(dpapi(Provider::Gemini, &blob, false).is_err());
        assert_eq!(vault.load(Provider::OpenAi).unwrap().as_deref(), Some(key));
        vault
            .store(Provider::OpenAi, "synthetic-new-key-0001".into())
            .unwrap();
        vault
            .store(Provider::Gemini, "synthetic-other-0002".into())
            .unwrap();
        let hints = status(Some(&vault)).unwrap();
        assert_eq!(hints.openai_hint.as_deref(), Some("...0001"));
        assert_eq!(hints.gemini_hint.as_deref(), Some("...0002"));
        vault.delete(Provider::OpenAi).unwrap();
        vault.delete(Provider::OpenAi).unwrap();
        assert!(vault.load(Provider::OpenAi).unwrap().is_none());
        assert!(vault.load(Provider::Gemini).unwrap().is_some());
        vault.delete(Provider::Gemini).unwrap();
        drop(vault);
        fs::remove_dir(path.join("secrets")).unwrap();
        fs::remove_dir(path).unwrap();
    }
}
