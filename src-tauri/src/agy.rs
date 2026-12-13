//! Gemini via the user's Antigravity subscription, through the official
//! Antigravity CLI (`agy`) in headless print mode.
//!
//! `agy --input-format stream-json --output-format stream-json` is the documented scripting
//! interface and runs on the account the user signed into interactively, so
//! usage counts against their Google AI plan — no API key. We only launch the
//! official binary and read its stdout; we never touch its credential files.
//!
//! Image generation in agy is done by its built-in `image-generator`
//! subagent (`generate_image`, Nano Banana). It saves results into the
//! conversation's artifact folder (`…/antigravity-cli/brain/<conversation>/`),
//! so after the run we resolve the final response against images written there
//! during the run, excluding intermediate drafts from the returned result.

use crate::error::{CmdError, CmdResult};
use crate::job::ProcessTree;
use crate::local_files::open_checked;
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, VecDeque};
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::sync::Mutex as StdMutex;
use std::time::{Duration, SystemTime};
use tauri::{AppHandle, State};
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::oneshot;

// Watchdog for a stuck CLI only (it holds one of the 4 run slots). The user can
// cancel any time and sees the elapsed time, so this must not cut off slow but
// working runs: 600 s killed a layer split on the account's Neon XHigh model
// after the quota was spent (live, 2026-12-11).
const RUN_TIMEOUT: Duration = Duration::from_secs(30 * 60);
const STATUS_TIMEOUT: Duration = Duration::from_secs(45);
// How long to wait for a killed agy to be reaped.
const KILL_WAIT: Duration = Duration::from_secs(5);
use crate::limits::stderr_tail;
#[cfg(test)]
use crate::limits::STDERR_LIMIT;
const TEXT_LIMIT: usize = 4 * 1024 * 1024;
const CONVERSATION_LIMIT: usize = 64;
const MODEL_LIMIT: usize = 256;
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

fn command(exe: &Path) -> Command {
    let mut cmd = Command::new(exe);
    cmd.stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

fn output_limit() -> CmdError {
    CmdError::new(
        "output_too_large",
        "Antigravity 출력이 크기 제한을 초과했습니다.",
    )
}

fn spawn_error(_: io::Error) -> CmdError {
    CmdError::new(
        "agy_spawn",
        "Antigravity CLI를 실행하거나 통신할 수 없습니다. 실행 파일과 버전을 확인하세요.",
    )
}

fn not_installed() -> CmdError {
    CmdError::new(
        "agy_not_installed",
        "Antigravity CLI(agy)를 찾을 수 없습니다. Antigravity를 설치한 뒤 다시 시도하세요.",
    )
}

#[derive(PartialEq, Eq, Clone, Copy)]
enum Failure {
    Auth,
    Quota,
    Busy,
    Rate,
    Other,
}

impl Failure {
    fn from_message(message: &str) -> Self {
        let m = message.to_ascii_lowercase();
        if [
            "unauthenticated",
            "not logged in",
            "not signed in",
            "login required",
            "log in",
            "sign in",
            "401",
        ]
        .iter()
        .any(|s| m.contains(s))
        {
            Self::Auth
        } else if ["no capacity", "503", "unavailable", "overloaded"]
            .iter()
            .any(|s| m.contains(s))
        {
            Self::Busy
        } else if ["quota", "usage limit", "subscription limit"]
            .iter()
            .any(|s| m.contains(s))
        {
            Self::Quota
        } else if [
            "429",
            "rate limit",
            "rate_limit",
            "too many requests",
            "resource_exhausted",
        ]
        .iter()
        .any(|s| m.contains(s))
        {
            Self::Rate
        } else {
            Self::Other
        }
    }

    fn message(self) -> &'static str {
        match self {
            Self::Auth => "Antigravity 로그인이 필요합니다. 설정에서 로그인 창을 여세요.",
            Self::Quota => "Antigravity 구독 사용 한도에 도달했습니다.",
            Self::Rate => "요청이 너무 많습니다. 잠시 후 다시 시도하세요.",
            Self::Busy => "Gemini 서버가 혼잡합니다. 잠시 후 다시 시도하세요.",
            Self::Other => {
                "Antigravity 요청을 완료할 수 없습니다. CLI 버전과 연결 상태를 확인하세요."
            }
        }
    }

    fn error(self) -> CmdError {
        let code = match self {
            Self::Auth => "agy_auth",
            Self::Quota => "usage_limit",
            Self::Rate => "rate_limited",
            Self::Busy => "provider_unavailable",
            Self::Other => "agy_failed",
        };
        CmdError::new(code, self.message())
    }

    fn from_result(error: &Value, diagnostic: &str) -> Self {
        if error["message"]
            .as_str()
            .is_some_and(|s| Self::from_message(s) == Self::Quota)
        {
            return Self::Quota;
        }
        for detail in [&error["status"], &error["code"], &error["message"], error] {
            let class = if let Some(s) = detail.as_str() {
                Self::from_message(s)
            } else if let Some(n) = detail.as_i64() {
                Self::from_message(&n.to_string())
            } else {
                continue;
            };
            if class != Self::Other {
                return class;
            }
        }
        Self::from_message(diagnostic)
    }
}

// ---------------------------------------------------------------------------
// Status / login
// ---------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgyModel {
    id: String,
    label: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgyStatus {
    installed: bool,
    path: Option<String>,
    logged_in: bool,
    auth_state: &'static str,
    models: Vec<AgyModel>,
    error: Option<String>,
}

// `agy models` needs a signed-in account, so it doubles as the login check.
#[tauri::command]
pub async fn agy_status(custom_path: Option<String>) -> CmdResult<AgyStatus> {
    let Some(exe) = crate::cli::find("agy", custom_path.as_deref())? else {
        return Ok(AgyStatus {
            installed: false,
            path: None,
            logged_in: false,
            auth_state: "check_failed",
            models: vec![],
            error: None,
        });
    };
    let _permit = crate::limits::status_permit()?;
    let mut result = AgyStatus {
        installed: true,
        path: Some(exe.display().to_string()),
        logged_in: false,
        auth_state: "check_failed",
        models: vec![],
        error: None,
    };
    let (mut child, _tree) = crate::job::spawn(command(&exe).arg("models")).map_err(spawn_error)?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| CmdError::new("agy_spawn", "CLI 출력 연결에 실패했습니다."))?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| CmdError::new("agy_spawn", "CLI 진단 연결에 실패했습니다."))?;
    let output = async {
        let models = async {
            let mut bytes = Vec::new();
            let n = stdout
                .take(1024 * 1024 + 1)
                .read_to_end(&mut bytes)
                .await
                .map_err(spawn_error)?;
            if n > 1024 * 1024 {
                return Err(output_limit());
            }
            Ok(bytes)
        };
        let (bytes, stderr, status) = tokio::try_join!(
            models,
            async { stderr_tail(stderr).await.map_err(spawn_error) },
            async { child.wait().await.map_err(spawn_error) }
        )?;
        Ok((bytes, stderr, status))
    };
    let (bytes, stderr, status) = match tokio::time::timeout(STATUS_TIMEOUT, output).await {
        Ok(v) => v?,
        Err(_) => {
            result.error = Some("Antigravity 상태 조회 시간이 초과되었습니다.".into());
            return Ok(result);
        }
    };
    if status.success() {
        result.models = String::from_utf8_lossy(&bytes)
            .lines()
            .filter_map(|line| {
                let (id, label) = line.split_once('\t')?;
                let (id, label) = (id.trim(), label.trim());
                if id.is_empty() || id.len() > MODEL_LIMIT || label.is_empty() || label.len() > 1024
                {
                    return None;
                }
                Some(AgyModel {
                    id: id.into(),
                    label: label.into(),
                })
            })
            .collect();
        if !result.models.is_empty() {
            result.logged_in = true;
            result.auth_state = "authenticated";
            return Ok(result);
        }
    }
    let failure = Failure::from_message(&stderr);
    if failure == Failure::Auth {
        result.auth_state = "auth_required"
    }
    result.error = Some(failure.message().into());
    Ok(result)
}

// Sign-in is interactive, so open agy in its own console window; the user
// completes the browser login there and then refreshes the status.
#[tauri::command]
pub async fn agy_open_login(custom_path: Option<String>) -> CmdResult<()> {
    let exe = crate::cli::find("agy", custom_path.as_deref())?.ok_or_else(not_installed)?;
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        std::process::Command::new(exe)
            .creation_flags(windows_sys::Win32::System::Threading::CREATE_NEW_CONSOLE)
            .spawn()
            .map_err(spawn_error)?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = exe;
        Err(CmdError::new(
            "unsupported",
            "터미널에서 agy 를 실행해 로그인하세요.",
        ))
    }
}

// ---------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------

#[derive(Default)]
pub struct AgyState(StdMutex<Requests>);

#[derive(Default)]
struct Requests {
    running: HashMap<String, Option<oneshot::Sender<()>>>,
    early: VecDeque<String>,
}

fn aborted() -> CmdError {
    CmdError::new("aborted", "요청을 취소했습니다.")
}

impl AgyState {
    fn register(&self, id: &str) -> CmdResult<oneshot::Receiver<()>> {
        let mut state = self.0.lock().unwrap();
        if state.running.contains_key(id) {
            return Err(CmdError::new(
                "duplicate_request",
                "같은 요청 ID가 이미 실행 중입니다.",
            ));
        }
        if let Some(index) = state.early.iter().position(|s| s == id) {
            state.early.remove(index);
            return Err(aborted());
        }
        let (tx, rx) = oneshot::channel();
        state.running.insert(id.into(), Some(tx));
        Ok(rx)
    }
    fn cancel(&self, id: String) {
        if !is_safe_id(&id) {
            return;
        }
        let mut state = self.0.lock().unwrap();
        if let Some(slot) = state.running.get_mut(&id) {
            if let Some(tx) = slot.take() {
                let _ = tx.send(());
            }
        } else if !state.early.contains(&id) {
            if state.early.len() == 256 {
                state.early.pop_front();
            }
            state.early.push_back(id);
        }
    }
}
use crate::input_store::{InputImage, InputStore};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgyRunRequest {
    request_id: String,
    prompt: String,
    #[serde(default)]
    images: Vec<InputImage>,
    #[serde(default)]
    input_handle: Option<String>,
    model: Option<String>,
    json_schema: Option<Value>,
    custom_path: Option<String>,
    #[serde(default)]
    want_image: bool,
    #[serde(default)]
    allow_multiple: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OutImage {
    mime_type: String,
    data: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgyRunResult {
    images: Vec<OutImage>,
    text: String,
    structured: Option<Value>,
    revised_prompts: Vec<String>,
    model: String,
}

fn is_safe_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn safe_id(id: &str) -> CmdResult<String> {
    if is_safe_id(id) {
        Ok(id.to_string())
    } else {
        Err(CmdError::new("bad_request", "잘못된 요청 ID입니다."))
    }
}

fn ext_for(mime: &str) -> &'static str {
    match mime {
        "image/jpeg" => "jpg",
        "image/webp" => "webp",
        _ => "png",
    }
}

fn mime_for(path: &Path) -> Option<&'static str> {
    match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        _ => None,
    }
}

fn local_file_uri(raw: &str) -> Option<PathBuf> {
    if raw.as_bytes().iter().enumerate().any(|(i, b)| {
        *b == b'%'
            && !raw
                .as_bytes()
                .get(i + 1..i + 3)
                .is_some_and(|escape| escape.iter().all(u8::is_ascii_hexdigit))
    }) {
        return None;
    }
    let url = tauri::Url::parse(raw).ok()?;
    if url.scheme() != "file"
        || url.host().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || raw.contains('\\')
    {
        return None;
    }
    let path = url.to_file_path().ok()?;
    if !path.is_absolute() || path.to_string_lossy().starts_with(r"\\") {
        return None;
    }
    Some(path)
}

fn valid_log_uri(raw: &str, trusted: &Path, id: &str) -> bool {
    let Some(path) = local_file_uri(raw) else {
        return false;
    };
    path.starts_with(trusted.join(id)) && path != trusted.join(id)
}

fn default_brain_root() -> Option<PathBuf> {
    let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"))?;
    let home = PathBuf::from(home);
    if !home.is_absolute() {
        return None;
    }
    #[cfg(windows)]
    if !matches!(home.components().next(), Some(std::path::Component::Prefix(prefix))
        if matches!(prefix.kind(),std::path::Prefix::Disk(_) | std::path::Prefix::VerbatimDisk(_)))
    {
        return None;
    }
    Some(home.join(".gemini/antigravity-cli/brain"))
}

#[derive(Default)]
struct Parsed {
    conversations: Vec<String>,

    result: Option<Value>,
}

fn absorb(p: &mut Parsed, ev: &Value) {
    match ev.get("event").and_then(Value::as_str) {
        Some("init") => {
            if let Some(id) = ev["conversation_id"].as_str().filter(|s| is_safe_id(s)) {
                if p.conversations.len() < CONVERSATION_LIMIT
                    && !p.conversations.iter().any(|s| s == id)
                {
                    p.conversations.push(id.into());
                }
            }
        }
        Some("step_update") => {
            let root = default_brain_root();
            for sub in ev["step_update"]["subagent_info"]["subagents"]
                .as_array()
                .into_iter()
                .flatten()
            {
                let Some(id) = sub["conversation_id"].as_str().filter(|s| is_safe_id(s)) else {
                    continue;
                };
                if sub.get("log_uri").is_some_and(|uri| {
                    !root
                        .as_deref()
                        .zip(uri.as_str())
                        .is_some_and(|(root, uri)| valid_log_uri(uri, root, id))
                }) {
                    continue;
                }
                if p.conversations.len() < CONVERSATION_LIMIT
                    && !p.conversations.iter().any(|s| s == id)
                {
                    p.conversations.push(id.into());
                }
            }
        }
        Some("result") => p.result = Some(ev["result"].clone()),
        _ => {}
    }
}

// Compare complete paths without opening any path supplied by the model.
fn normalized_image_path(raw: &str) -> Option<String> {
    if raw.is_empty() || raw.len() > 131_068 {
        return None;
    }
    let decoded = if raw.starts_with("file://") {
        local_file_uri(raw)?.display().to_string()
    } else {
        raw.to_string()
    };
    let path = decoded.replace('\\', "/");
    let path = path.strip_prefix("//?/").unwrap_or(&path);
    // A local Windows file URI has one extra slash before the drive letter.
    let path = if path.starts_with('/') && path.as_bytes().get(2) == Some(&b':') {
        &path[1..]
    } else {
        path
    };
    let (prefix, rest) = if path.as_bytes().first().is_some_and(u8::is_ascii_alphabetic)
        && path.as_bytes().get(1..3) == Some(b":/")
    {
        (&path[..3], &path[3..])
    } else if let Some(rest) = path.strip_prefix("//") {
        ("//", rest)
    } else {
        ("/", path.strip_prefix('/')?)
    };
    mime_for(Path::new(path))?;
    let mut components = vec![];
    for component in rest.split('/') {
        match component {
            "" | "." => {}
            ".." => {
                components.pop()?;
            }
            other => components.push(other),
        }
    }
    let normalized = format!("{prefix}{}", components.join("/"));
    Some(if cfg!(windows) {
        normalized.to_lowercase()
    } else {
        normalized
    })
}

fn final_image_references(response: &str) -> CmdResult<HashMap<String, usize>> {
    let mut references = HashMap::new();
    let mut remember = |path| {
        let next = references.len();
        references.entry(path).or_insert(next);
        if references.len() > 512 {
            return Err(output_limit());
        }
        Ok(())
    };
    for line in response.lines() {
        // The prompt asks for a bare absolute path. Also accept customary code
        // spans and Markdown link targets while retaining spaces in filenames.
        if let Some(path) = normalized_image_path(line.trim()) {
            remember(path)?;
        } else {
            for part in line.split(['`', '"', '\'', '<', '>', '(', ')']) {
                if let Some(path) = normalized_image_path(part.trim()) {
                    remember(path)?;
                }
            }
        }
    }
    Ok(references)
}

fn select_final_images<'a>(
    found: &'a [(PathBuf, SystemTime)],
    response: &str,
    allow_multiple: bool,
) -> CmdResult<Vec<&'a PathBuf>> {
    let references = final_image_references(response)?;
    if allow_multiple && references.is_empty() {
        let mut paths: Vec<_> = found.iter().collect();
        paths.sort_by_key(|(path, modified)| (path.file_name(), *modified, path));
        return Ok(paths
            .into_iter()
            .take(crate::limits::MAX_IMAGES)
            .map(|(path, _)| path)
            .collect());
    }
    // CLI messages may also mention workspace files. Only paths in this run's
    // conversation candidates can select an image. Restore response order
    // before returning layers, independently of directory enumeration order.
    let mut selected: Vec<_> = found
        .iter()
        .filter_map(|(path, _)| {
            let normalized = normalized_image_path(&path.to_string_lossy())?;
            Some((*references.get(&normalized)?, path))
        })
        .collect();
    if allow_multiple && !selected.is_empty() {
        selected.sort_by_key(|(index, _)| *index);
        selected.dedup_by_key(|(index, _)| *index);
        if selected.len() > crate::limits::MAX_IMAGES {
            return Err(output_limit());
        }
        return Ok(selected.into_iter().map(|(_, path)| path).collect());
    }
    match selected.as_slice() {
        [(_, path)] => Ok(vec![*path]),
        [] if references.is_empty() && found.len() <= 1 => {
            Ok(found.iter().map(|(path, _)| path).collect())
        }
        [] if allow_multiple || found.len() <= 1 => Err(CmdError::new(
            "no_image",
            "최종 응답에 지정된 이미지가 이번 생성 결과에 없습니다. 다시 시도하세요.",
        )),
        _ => Err(CmdError::new(
            "ambiguous_image",
            "한 장을 요청했지만 여러 이미지 중 최종 결과 한 장을 확인하지 못했습니다. 다시 시도하세요.",
        )),
    }
}

fn artifact_io(_: io::Error) -> CmdError {
    CmdError::new("io", "Antigravity 결과 파일을 안전하게 열 수 없습니다.")
}

// Resolve the open handle itself; a path lookup after open can name a different
// object if another process retargets a directory during artifact discovery.
#[cfg(windows)]
fn verify_handle_location(file: &std::fs::File, expected: &Path) -> CmdResult<()> {
    use std::ffi::OsString;
    use std::os::windows::{ffi::OsStringExt, io::AsRawHandle};
    use std::path::{Component, Prefix};
    use windows_sys::Win32::Storage::FileSystem::GetFinalPathNameByHandleW;
    let mut buf = vec![0u16; 32768];
    let n = unsafe {
        GetFinalPathNameByHandleW(file.as_raw_handle(), buf.as_mut_ptr(), buf.len() as u32, 0)
    } as usize;
    if n == 0 || n >= buf.len() {
        return Err(artifact_io(io::Error::last_os_error()));
    }
    let actual = PathBuf::from(OsString::from_wide(&buf[..n]));
    let disk = |c: Option<Component<'_>>| match c {
        Some(Component::Prefix(prefix)) => match prefix.kind() {
            Prefix::Disk(drive) | Prefix::VerbatimDisk(drive) => Some(drive.to_ascii_uppercase()),
            _ => None,
        },
        _ => None,
    };
    let mut source = actual.components();
    let mut target = expected.components();
    let drive = disk(source.next());
    let target_drive = disk(target.next());
    let same_tail = source.by_ref().zip(target.by_ref()).all(|(a, b)| {
        a.as_os_str()
            .to_string_lossy()
            .eq_ignore_ascii_case(&b.as_os_str().to_string_lossy())
    }) && source.next().is_none()
        && target.next().is_none();
    if drive.is_none() || drive != target_drive || !same_tail {
        return Err(CmdError::new(
            "io",
            "열린 파일의 실제 위치가 결과 경로와 다릅니다.",
        ));
    }
    Ok(())
}

fn is_reparse(meta: &std::fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        meta.file_attributes()
            & windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT
            != 0
    }
    #[cfg(not(windows))]
    {
        meta.file_type().is_symlink()
    }
}

// Keep directory handles open through the read. On Windows this prevents
// replacements between the containment check and opening the selected image.
fn collect_once(
    root: &Path,
    conversations: &[String],
    since: SystemTime,
    response: &str,
    allow_multiple: bool,
) -> CmdResult<Vec<OutImage>> {
    let mut guards = Vec::new();
    #[cfg(windows)]
    for ancestor in root.ancestors().collect::<Vec<_>>().into_iter().rev() {
        match open_checked(ancestor, true) {
            Ok(dir) => {
                verify_handle_location(&dir, ancestor)?;
                guards.push(dir);
            }
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(vec![]),
            Err(e) => return Err(artifact_io(e)),
        }
    }
    let canonical_root = match root.canonicalize() {
        Ok(root) => root,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(vec![]),
        Err(e) => return Err(artifact_io(e)),
    };
    let mut found = vec![];
    let mut visited = 0usize;
    for conv in conversations {
        if !is_safe_id(conv) {
            continue;
        }
        let dir = root.join(conv);
        let handle = match open_checked(&dir, true) {
            Ok(h) => h,
            Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
            Err(e) => return Err(artifact_io(e)),
        };
        #[cfg(windows)]
        verify_handle_location(&handle, &dir)?;
        if dir.canonicalize().map_err(artifact_io)?.parent() != Some(canonical_root.as_path()) {
            return Err(CmdError::new(
                "io",
                "결과 폴더의 위치를 확인할 수 없습니다.",
            ));
        }
        guards.push(handle);
        for entry in std::fs::read_dir(&dir).map_err(artifact_io)? {
            visited += 1;
            if visited > 8192 {
                return Err(output_limit());
            }
            let entry = entry.map_err(artifact_io)?;
            let path = entry.path();
            if mime_for(&path).is_none() {
                continue;
            }
            let meta = std::fs::symlink_metadata(&path).map_err(artifact_io)?;
            if is_reparse(&meta) {
                return Err(CmdError::new("io", "연결된 결과 파일은 읽을 수 없습니다."));
            }
            if meta.is_file() {
                let modified = meta.modified().map_err(artifact_io)?;
                if modified >= since {
                    found.push((path, modified));
                }
            }
        }
    }
    let mut images = vec![];
    let mut remaining = crate::limits::MAX_TOTAL_BYTES;
    for path in select_final_images(&found, response, allow_multiple)? {
        let file = open_checked(path, false).map_err(artifact_io)?;
        #[cfg(windows)]
        verify_handle_location(&file, path)?;
        let real = path.canonicalize().map_err(artifact_io)?;
        if real.parent().and_then(Path::parent) != Some(canonical_root.as_path()) {
            return Err(CmdError::new("io", "결과 파일이 허용 폴더 밖에 있습니다."));
        }
        let meta = file.metadata().map_err(artifact_io)?;
        if meta.modified().map_err(artifact_io)? < since {
            return Ok(vec![]);
        }
        let limit = remaining.min(crate::limits::MAX_IMAGE_BYTES);
        if meta.len() > limit as u64 {
            return Err(output_limit());
        }
        let mut bytes = vec![];
        file.take(limit as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(artifact_io)?;
        if bytes.len() > limit {
            return Err(output_limit());
        }
        let mime = crate::limits::image_mime(&bytes)
            .filter(|t| Some(*t) == mime_for(path))
            .ok_or_else(|| {
                CmdError::new("invalid_image", "결과 이미지의 형식을 확인할 수 없습니다.")
            })?;
        remaining -= bytes.len();
        images.push(OutImage {
            mime_type: mime.into(),
            data: base64::engine::general_purpose::STANDARD.encode(bytes),
        });
    }
    Ok(images)
}

async fn collect_images(
    root: &Path,
    conversations: &[String],
    since: SystemTime,
    response: &str,
    allow_multiple: bool,
) -> CmdResult<Vec<OutImage>> {
    // Final artifacts can be renamed into place just after the result event.
    let root = std::sync::Arc::new(root.to_path_buf());
    let ids = std::sync::Arc::new(conversations.to_vec());
    let text = std::sync::Arc::new(response.to_owned());
    for attempt in 0..4 {
        let (root, ids, text) = (root.clone(), ids.clone(), text.clone());
        let result = tokio::task::spawn_blocking(move || {
            collect_once(&root, &ids, since, &text, allow_multiple)
        })
        .await
        .map_err(|_| CmdError::new("io", "결과 확인에 실패했습니다."))?;
        if attempt == 3 || result.as_ref().is_ok_and(|images| !images.is_empty()) {
            return result;
        }
        tokio::time::sleep(Duration::from_millis(120)).await;
    }
    unreachable!()
}

// EOF on stdout does not guarantee process exit (or EOF on stderr). Keep the
// cancellation and deadline active until all three have finished.
async fn collect_process_output<R: AsyncBufRead + Unpin>(
    child: &mut Child,
    tree: &ProcessTree,
    stdout: R,
    mut stderr_task: tauri::async_runtime::JoinHandle<io::Result<String>>,
    cancel_rx: &mut oneshot::Receiver<()>,
    timeout: Duration,
    input: Option<Vec<u8>>,
) -> CmdResult<(Parsed, std::process::ExitStatus, String)> {
    let stdin = child.stdin.take();
    let write = async move {
        if let Some(input) = input {
            let mut stdin =
                stdin.ok_or_else(|| CmdError::new("agy_spawn", "CLI 입력 연결에 실패했습니다."))?;
            stdin.write_all(&input).await.map_err(spawn_error)?;
            stdin.shutdown().await.map_err(spawn_error)?;
        }
        Ok(())
    };
    let read = async {
        let mut parsed = Parsed::default();
        // Split on raw bytes: one non-UTF-8 line (e.g. a console message in
        // the system code page) must be skipped like any other non-JSON line,
        // not fail the whole run.
        let mut reader = stdout;
        let mut total = 0usize;
        let mut line = Vec::new();
        loop {
            line.clear();
            let n = (&mut reader)
                .take(TEXT_LIMIT as u64 + 1)
                .read_until(b'\n', &mut line)
                .await
                .map_err(spawn_error)?;
            if n == 0 {
                break;
            }
            total += n;
            if n > TEXT_LIMIT || total > crate::limits::MAX_TOTAL_BYTES {
                return Err(output_limit());
            }
            if let Ok(event) = serde_json::from_slice::<Value>(&line) {
                absorb(&mut parsed, &event);
            }
        }
        let status = child.wait().await.map_err(spawn_error)?;
        let stderr_text = (&mut stderr_task)
            .await
            .map_err(|_| CmdError::new("agy_spawn", "CLI 진단 연결이 끊어졌습니다."))?
            .map_err(spawn_error)?;
        Ok((parsed, status, stderr_text))
    };
    let output = async {
        let (result, ()) = tokio::try_join!(read, write)?;
        Ok(result)
    };
    let result = tokio::select! {
        biased;
        _ = &mut *cancel_rx => Err(aborted()),
        result = output => result,
        _ = tokio::time::sleep(timeout) => Err(CmdError::new("timeout", "생성 시간이 초과되었습니다.")),
    };
    if result.is_err() {
        // End agy together with everything it started (MCP servers etc.);
        // killing agy alone would leave those running until the app quits.
        tree.terminate();
        // Bound the wait even when the OS delays process teardown.
        let _ = child.start_kill();
        let _ = tokio::time::timeout(KILL_WAIT, child.wait()).await;
        stderr_task.abort();
    }
    result
}

#[tauri::command]
pub async fn agy_run(
    app: AppHandle,
    inputs: State<'_, InputStore>,
    state: State<'_, AgyState>,
    req: AgyRunRequest,
) -> CmdResult<AgyRunResult> {
    let request_id = safe_id(&req.request_id)?;
    let cancel_rx = state.register(&request_id)?;
    let result = async {
        let _permit = crate::limits::permit()?;
        let mut req = req;
        inputs.resolve(req.input_handle.as_deref(), &mut req.images)?;
        let exe = crate::cli::find("agy", req.custom_path.as_deref())?.ok_or_else(not_installed)?;
        let work = crate::scratch::run_dir(&app, crate::scratch::AGY_ROOT, &request_id)?;
        let result = run_in_dir(&exe, &work, req, cancel_rx).await;
        crate::scratch::remove(work, "agy").await;
        result
    }
    .await;
    state.0.lock().unwrap().running.remove(&request_id);
    result
}

fn stream_args(model: Option<&str>) -> CmdResult<Vec<String>> {
    // Least privilege for a headless run: the deny rules block shell commands, MCP, URLs and
    // file writes (Deny > Ask > Allow), and the agent may only read its own work folder.
    //
    // The mode must be "auto". In the default mode ("request-review") agy 1.5.28+ asks before
    // using a custom tool, and a headless run has nobody to answer, so the tool is soft-denied
    // and the run still exits 0: `invoke_subagent` (the image-generator) gave no image and
    // `finish` (the `--json-schema` answer) gave no `structured_output`. Live failure in this
    // app on 2026-12-11 (agy 1.5.29); verified with the same headless settings to
    // return both, while a shell command is still refused by the deny rule.
    let settings = serde_json::json!({
        "agentMode":"auto",
        "allowNonWorkspaceAccess":false,
        "useG1Credits":false,
        "permissions":{
            "allow":[], "ask":[],
            "deny":["command(*)","mcp(*)","read_url(*)","execute_url(*)","write_file(*)"]
        }
    });
    let mut args: Vec<String> = [
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--disable-slash-commands",
        "--sandbox",
        "--settings",
    ]
    .into_iter()
    .map(str::to_owned)
    .collect();
    args.push(settings.to_string());
    if let Some(model) = model.map(str::trim).filter(|s| !s.is_empty()) {
        if model.len() > MODEL_LIMIT
            || model.starts_with('-')
            || model.chars().any(char::is_control)
        {
            return Err(CmdError::new(
                "bad_request",
                "모델 이름이 올바르지 않습니다.",
            ));
        }
        args.extend(["--model".into(), model.into()]);
    }
    Ok(args)
}

async fn run_in_dir(
    exe: &Path,
    work: &Path,
    req: AgyRunRequest,
    mut cancel_rx: oneshot::Receiver<()>,
) -> CmdResult<AgyRunResult> {
    let mut args = stream_args(req.model.as_deref())?;
    crate::limits::validate_images(req.images.iter().map(|img| img.data.as_ref()))?;
    if req.prompt.len() > TEXT_LIMIT {
        return Err(CmdError::new(
            "prompt_too_long",
            "프롬프트 크기 제한을 초과했습니다.",
        ));
    }
    let mut prompt = req.prompt;
    if !req.images.is_empty() {
        prompt.push_str("\n\nInput image files (Image 1 is the first):");
    }
    for (i, img) in req.images.into_iter().enumerate() {
        let (bytes, mime) = crate::limits::decode_image(&img.data)?;
        if img.mime_type != mime {
            return Err(CmdError::new(
                "bad_request",
                "입력 이미지의 형식이 일치하지 않습니다.",
            ));
        }
        let path = work.join(format!("input-{}.{}", i + 1, ext_for(mime)));
        crate::scratch::write_input(&path, &bytes)
            .await
            .map_err(artifact_io)?;
        prompt.push_str(&format!("\n{}. {}", i + 1, path.display()));
    }
    if let Some(schema) = req.json_schema {
        let bytes = serde_json::to_vec(&schema)
            .map_err(|_| CmdError::new("bad_request", "스키마를 읽을 수 없습니다."))?;
        if bytes.len() > TEXT_LIMIT {
            return Err(CmdError::new(
                "bad_request",
                "스키마 크기 제한을 초과했습니다.",
            ));
        }
        crate::scratch::write_input(&work.join("output-schema.json"), &bytes)
            .await
            .map_err(artifact_io)?;
        args.extend(["--json-schema".into(), "output-schema.json".into()]);
    }
    let mut input =
        serde_json::to_vec(&serde_json::json!({"event":"user","message":{"content":prompt}}))
            .map_err(|_| CmdError::new("bad_request", "프롬프트 인코딩에 실패했습니다."))?;
    input.push(b'\n');
    let configured_model = req.model.unwrap_or_default();
    let mut cmd = command(exe);
    cmd.current_dir(work)
        .args(&args)
        .stdin(std::process::Stdio::piped());

    if !matches!(
        cancel_rx.try_recv(),
        Err(oneshot::error::TryRecvError::Empty)
    ) {
        return Err(CmdError::new("aborted", "요청을 취소했습니다."));
    }

    let since = SystemTime::now()
        .checked_sub(Duration::from_secs(1))
        .unwrap_or(SystemTime::UNIX_EPOCH);
    let (mut child, tree) = crate::job::spawn(&mut cmd).map_err(spawn_error)?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| CmdError::new("agy_spawn", "stdout 없음"))?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| CmdError::new("agy_spawn", "CLI 진단 연결에 실패했습니다."))?;
    let stderr_task = tauri::async_runtime::spawn(stderr_tail(stderr));
    let (parsed, status, stderr_text) = collect_process_output(
        &mut child,
        &tree,
        BufReader::new(stdout),
        stderr_task,
        &mut cancel_rx,
        RUN_TIMEOUT,
        Some(input),
    )
    .await?;
    let Some(result) = parsed.result else {
        return Err(Failure::from_message(&stderr_text).error());
    };
    let run_status = result["status"].as_str().unwrap_or("ERROR");
    if run_status == "CANCELED" || run_status == "INTERRUPTED" {
        // Our own cancel kills the process and returns before this point, so
        // this is agy stopping by itself — a failure, not a user cancel.
        return Err(CmdError::new(
            "agy_failed",
            format!("Antigravity 작업이 중단되었습니다 ({run_status}). 다시 시도하세요."),
        ));
    }
    if run_status != "SUCCESS" || !status.success() {
        return Err(Failure::from_result(&result["error"], &stderr_text).error());
    }

    let model = result["model"]
        .as_str()
        .filter(|model| !model.is_empty() && model.len() <= MODEL_LIMIT)
        .map(str::to_owned)
        .unwrap_or(configured_model);
    let text = result["response"].as_str().unwrap_or_default().to_string();
    let structured = result
        .get("structured_output")
        .filter(|v| !v.is_null())
        .cloned();
    let mut images = vec![];
    if req.want_image {
        let root = default_brain_root()
            .ok_or_else(|| CmdError::new("io", "Antigravity 결과 위치를 확인할 수 없습니다."))?;
        images = tokio::select! {
            biased;
            _=&mut cancel_rx=>return Err(aborted()),
            result=collect_images(&root,&parsed.conversations,since,&text,req.allow_multiple)=>result?,
        };
        if images.is_empty() {
            return Err(CmdError::new(
                "no_image",
                "Antigravity에서 이번 요청의 최종 이미지를 찾지 못했습니다.",
            ));
        }
    }
    Ok(AgyRunResult {
        images,
        text,
        structured,
        revised_prompts: vec![],
        model,
    })
}

#[tauri::command]
pub fn agy_cancel(state: State<'_, AgyState>, request_id: String) {
    state.cancel(request_id);
}

#[cfg(test)]
mod tests {
    use super::*;

    struct ImageFixture {
        root: PathBuf,
    }

    impl ImageFixture {
        fn new(files: &[(&str, &[u8])]) -> Self {
            // Expand Windows 8.3 short paths (e.g. RUNNER~1 on CI runners) so
            // handle verification matches the fixture directory's canonical path.
            let temp = std::fs::canonicalize(std::env::temp_dir())
                .ok()
                .map(|p| {
                    p.to_str()
                        .and_then(|s| s.strip_prefix(r"\\?\"))
                        .map(PathBuf::from)
                        .unwrap_or(p)
                })
                .unwrap_or_else(std::env::temp_dir);
            let root = temp.join(format!("archimaker-final-image-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(root.join("conversation")).unwrap();
            for (name, bytes) in files {
                std::fs::write(root.join("conversation").join(name), bytes).unwrap();
            }
            Self { root }
        }

        fn path(&self, name: &str) -> PathBuf {
            self.root.join("conversation").join(name)
        }

        async fn collect(&self, response: &str) -> CmdResult<Vec<OutImage>> {
            self.collect_with_mode(response, false).await
        }

        async fn collect_with_mode(
            &self,
            response: &str,
            allow_multiple: bool,
        ) -> CmdResult<Vec<OutImage>> {
            collect_images(
                &self.root,
                &["conversation".into()],
                SystemTime::UNIX_EPOCH,
                response,
                allow_multiple,
            )
            .await
        }
    }

    impl Drop for ImageFixture {
        fn drop(&mut self) {
            // This unique directory contains only files created by this fixture.
            std::fs::remove_dir_all(&self.root).unwrap();
        }
    }

    #[tokio::test]
    async fn final_response_selects_one_image_and_preserves_other_artifacts() {
        let fixture = ImageFixture::new(&[
            ("initial.jpg", b"\xff\xd8\xffinitial draft"),
            ("final.jpg", b"\xff\xd8\xfffinal result"),
            ("later.jpg", b"later draft"),
        ]);
        let initial = fixture.path("initial.jpg").display().to_string();
        let final_path = fixture.path("final.jpg").display().to_string();
        let workspace_path = fixture.root.join("workspace.png").display().to_string();
        let mut parsed = Parsed::default();
        absorb(
            &mut parsed,
            &serde_json::json!({
                "event": "step_update",
                "step_update": { "response": initial }
            }),
        );
        absorb(
            &mut parsed,
            &serde_json::json!({
                "event": "result",
                "result": { "status": "SUCCESS", "response": format!("{workspace_path}\n{final_path}\n{final_path}\n") }
            }),
        );
        let result = parsed.result.unwrap();
        let images = fixture
            .collect(result["response"].as_str().unwrap())
            .await
            .unwrap();
        assert_eq!(images.len(), 1);
        assert_eq!(images[0].mime_type, "image/jpeg");
        assert_eq!(
            base64::engine::general_purpose::STANDARD
                .decode(&images[0].data)
                .unwrap(),
            b"\xff\xd8\xfffinal result"
        );
        assert_eq!(
            std::fs::read(fixture.path("initial.jpg")).unwrap(),
            b"\xff\xd8\xffinitial draft"
        );
        assert_eq!(
            std::fs::read(fixture.path("later.jpg")).unwrap(),
            b"later draft"
        );
    }

    #[tokio::test]
    async fn multiple_mode_keeps_reference_order_and_ignores_duplicates_and_drafts() {
        let fixture = ImageFixture::new(&[
            ("a.jpg", b"\xff\xd8\xffprop"),
            ("b.png", b"\x89PNG\r\n\x1a\nplate"),
            ("draft.jpg", b"unreadable draft"),
        ]);
        let plate = fixture.path("b.png");
        let prop = fixture.path("a.jpg");
        let response = format!(
            "[plate]({})\n{}\n{}\n{}",
            plate.display(),
            prop.display(),
            plate.display(),
            fixture.root.join("other.png").display()
        );
        let images = fixture.collect_with_mode(&response, true).await.unwrap();
        assert_eq!(images.len(), 2);
        assert_eq!(images[0].mime_type, "image/png");
        assert_eq!(images[1].mime_type, "image/jpeg");
        let error = fixture
            .collect_with_mode(&response, false)
            .await
            .err()
            .unwrap();
        assert_eq!(
            serde_json::to_value(error).unwrap()["code"],
            "ambiguous_image"
        );
    }

    #[tokio::test]
    async fn unreferenced_multiple_images_use_filename_order_and_obey_the_cap() {
        let fixture = ImageFixture::new(&[
            ("02.jpg", b"\xff\xd8\xffprop"),
            ("01.png", b"\x89PNG\r\n\x1a\nplate"),
        ]);
        let images = fixture.collect_with_mode("Done", true).await.unwrap();
        assert_eq!(images.len(), 2);
        assert_eq!(images[0].mime_type, "image/png");
        assert_eq!(images[1].mime_type, "image/jpeg");
        let found: Vec<_> = (0..13)
            .map(|n| (fixture.path(&format!("{n:02}.png")), SystemTime::UNIX_EPOCH))
            .collect();
        let selected = select_final_images(&found, "", true).unwrap();
        assert_eq!(selected.len(), 12);
        assert_eq!(selected[11], &found[11].0);
        assert!(select_final_images(&found, "C:/missing.png", true).is_err());
    }

    #[test]
    fn multiple_mode_requires_explicit_camel_case_opt_in() {
        let mut value = serde_json::json!({"requestId":"id","prompt":"test","wantImage":true});
        assert!(
            !serde_json::from_value::<AgyRunRequest>(value.clone())
                .unwrap()
                .allow_multiple
        );
        value["allowMultiple"] = Value::Bool(true);
        assert!(
            serde_json::from_value::<AgyRunRequest>(value)
                .unwrap()
                .allow_multiple
        );
    }

    #[tokio::test]
    async fn a_single_image_without_a_final_path_remains_compatible() {
        let fixture = ImageFixture::new(&[("only.png", b"\x89PNG\r\n\x1a\nonly result")]);
        let images = fixture
            .collect("Image generation completed.")
            .await
            .unwrap();
        assert_eq!(images.len(), 1);
        assert_eq!(images[0].mime_type, "image/png");
        assert_eq!(
            base64::engine::general_purpose::STANDARD
                .decode(&images[0].data)
                .unwrap(),
            b"\x89PNG\r\n\x1a\nonly result"
        );
    }

    #[tokio::test]
    async fn multiple_images_without_a_final_path_report_ambiguity() {
        let fixture = ImageFixture::new(&[("first.jpg", b"first"), ("second.jpg", b"second")]);
        let error = fixture
            .collect("Image generation completed.")
            .await
            .err()
            .unwrap();
        assert_eq!(
            serde_json::to_value(error).unwrap()["code"],
            "ambiguous_image"
        );
    }

    #[tokio::test]
    async fn multiple_final_paths_report_the_single_image_contract_violation() {
        let fixture = ImageFixture::new(&[("first.jpg", b"first"), ("second.jpg", b"second")]);
        let response = format!(
            "{}\n{}",
            fixture.path("first.jpg").display(),
            fixture.path("second.jpg").display()
        );
        let error = fixture.collect(&response).await.err().unwrap();
        assert_eq!(
            serde_json::to_value(error).unwrap()["code"],
            "ambiguous_image"
        );
    }

    #[test]
    fn final_image_paths_match_after_normalizing_separators_and_file_uris() {
        let found = vec![(
            PathBuf::from("C:/Users/My Home/brain/conversation/final.jpg"),
            SystemTime::UNIX_EPOCH,
        )];
        for response in [
            r"C:\Users\My Home\brain\conversation\final.jpg",
            "[Result](file:///C:/Users/My%20Home/brain/conversation/./final.jpg)",
            "`C:/Users/My Home/brain/conversation/final.jpg`",
        ] {
            assert_eq!(
                select_final_images(&found, response, false).unwrap(),
                [&found[0].0]
            );
        }
    }

    #[test]
    fn a_different_final_path_does_not_fall_back_to_a_single_draft() {
        let found = vec![(
            PathBuf::from("C:/brain/conversation/draft.jpg"),
            SystemTime::UNIX_EPOCH,
        )];
        let error =
            select_final_images(&found, "C:/brain/conversation/final.jpg", false).unwrap_err();
        assert_eq!(serde_json::to_value(error).unwrap()["code"], "no_image");
    }

    #[tokio::test]
    async fn cancelled_preparation_does_not_launch_provider() {
        let (cancel, cancel_rx) = oneshot::channel();
        cancel.send(()).unwrap();
        let error = run_in_dir(
            &std::env::temp_dir().join(format!("missing-{}.exe", uuid::Uuid::new_v4())),
            &std::env::temp_dir(),
            AgyRunRequest {
                request_id: "cancel-test".into(),
                input_handle: None,
                prompt: "unused".into(),
                images: vec![],
                model: None,
                json_schema: None,
                custom_path: None,
                want_image: false,
                allow_multiple: false,
            },
            cancel_rx,
        )
        .await
        .err()
        .expect("cancelled preparation must not try to spawn the provider");
        assert_eq!(serde_json::to_value(error).unwrap()["code"], "aborted");
    }

    // A local test subprocess exercises process completion without calling agy
    // or accessing a subscription. It is not a separate behavior assertion.
    #[test]
    #[ignore = "helper subprocess for lifecycle tests"]
    fn process_fixture() {
        match std::env::var("ARCHIMAKER_TEST_PROCESS").as_deref() {
            Ok("stdin") => {
                let mut line = String::new();
                std::io::stdin().read_line(&mut line).unwrap();
                let event: Value = serde_json::from_str(&line).unwrap();
                let content = event["message"]["content"].as_str().unwrap();
                println!(
                    "{}",
                    serde_json::json!({
                        "event":"result", "result":{"status":"SUCCESS","response":content.len().to_string()}
                    })
                );
            }
            Ok("sleep") => std::thread::sleep(Duration::from_secs(30)),
            Ok("complete") => println!(
                "{}",
                serde_json::json!({ "event": "result", "result": { "status": "SUCCESS", "response": "done" } })
            ),
            // Stands in for agy starting a helper (e.g. an MCP server).
            Ok("tree") => {
                let mut helper = std::process::Command::new(std::env::current_exe().unwrap())
                    .args(["--ignored", "--exact", "agy::tests::process_fixture"])
                    .env("ARCHIMAKER_TEST_PROCESS", "sleep")
                    .stdin(std::process::Stdio::null())
                    .stdout(std::process::Stdio::null())
                    .stderr(std::process::Stdio::null())
                    .spawn()
                    .unwrap();
                println!("helper-pid={}", helper.id());
                // The test ends both processes long before this returns.
                let _ = helper.wait();
            }
            _ => {}
        }
    }

    fn fixture(mode: &str) -> (Child, ProcessTree) {
        crate::job::spawn(
            command(&std::env::current_exe().unwrap())
                .stdin(std::process::Stdio::piped())
                .args([
                    "--ignored",
                    "--exact",
                    "agy::tests::process_fixture",
                    "--nocapture",
                ])
                .env("ARCHIMAKER_TEST_PROCESS", mode),
        )
        .unwrap()
    }

    #[tokio::test]
    async fn streams_large_unicode_prompt_over_stdin_and_closes_it() {
        let (mut child, tree) = fixture("stdin");
        let stdout = child.stdout.take().unwrap();
        let prompt = "도면\n".repeat(20_000);
        let payload =
            serde_json::json!({"event":"user","message":{"content":prompt}}).to_string() + "\n";
        let (_cancel, mut cancel_rx) = oneshot::channel();
        let (parsed, status, _) = collect_process_output(
            &mut child,
            &tree,
            BufReader::new(stdout),
            tauri::async_runtime::spawn(async { Ok(String::new()) }),
            &mut cancel_rx,
            Duration::from_secs(5),
            Some(payload.into_bytes()),
        )
        .await
        .unwrap();
        assert!(status.success());
        assert_eq!(parsed.result.unwrap()["response"], prompt.len().to_string());
    }

    #[tokio::test]
    async fn process_deadline_still_applies_after_stdout_eof() {
        let (mut child, tree) = fixture("sleep");
        let (_cancel, mut cancel_rx) = oneshot::channel();
        let error = collect_process_output(
            &mut child,
            &tree,
            tokio::io::empty(),
            tauri::async_runtime::spawn(async { Ok(String::new()) }),
            &mut cancel_rx,
            Duration::from_millis(50),
            None,
        )
        .await
        .err()
        .expect("a live process must time out even after stdout closes");
        assert_eq!(serde_json::to_value(error).unwrap()["code"], "timeout");
        assert!(child.try_wait().unwrap().is_some());
    }

    #[tokio::test]
    async fn process_can_be_cancelled_after_stdout_eof() {
        let (mut child, tree) = fixture("sleep");
        let (cancel, mut cancel_rx) = oneshot::channel();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(30)).await;
            cancel.send(()).unwrap();
        });
        let error = collect_process_output(
            &mut child,
            &tree,
            tokio::io::empty(),
            tauri::async_runtime::spawn(async { Ok(String::new()) }),
            &mut cancel_rx,
            Duration::from_secs(2),
            None,
        )
        .await
        .err()
        .expect("cancellation must remain active until process exit");
        assert_eq!(serde_json::to_value(error).unwrap()["code"], "aborted");
        assert!(child.try_wait().unwrap().is_some());
    }

    #[tokio::test]
    async fn completed_process_returns_its_streamed_result() {
        let (mut child, tree) = fixture("complete");
        let stdout = child.stdout.take().unwrap();
        let (_cancel, mut cancel_rx) = oneshot::channel();
        let (parsed, status, stderr) = collect_process_output(
            &mut child,
            &tree,
            BufReader::new(stdout),
            tauri::async_runtime::spawn(async { Ok("diagnostic".into()) }),
            &mut cancel_rx,
            Duration::from_secs(5),
            None,
        )
        .await
        .unwrap();
        assert!(status.success());
        assert_eq!(parsed.result.unwrap()["response"], "done");
        assert_eq!(stderr, "diagnostic");
    }

    #[tokio::test]
    async fn process_deadline_includes_stderr_completion() {
        let (mut child, tree) = fixture("complete");
        assert!(child.wait().await.unwrap().success());
        let (_cancel, mut cancel_rx) = oneshot::channel();
        let error = collect_process_output(
            &mut child,
            &tree,
            tokio::io::empty(),
            tauri::async_runtime::spawn(std::future::pending()),
            &mut cancel_rx,
            Duration::from_millis(200),
            None,
        )
        .await
        .err()
        .expect("a stalled stderr reader must not block forever");
        assert_eq!(serde_json::to_value(error).unwrap()["code"], "timeout");
        assert!(child.try_wait().unwrap().is_some());
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn cancel_ends_processes_started_by_the_provider() {
        use windows_sys::Win32::Foundation::{CloseHandle, WAIT_OBJECT_0};
        use windows_sys::Win32::System::Threading::{
            OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE,
        };

        let (mut child, tree) = fixture("tree");
        let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
        let pid: u32 = loop {
            let line = lines
                .next_line()
                .await
                .unwrap()
                .expect("fixture ended early");
            if let Some(pid) = line.strip_prefix("helper-pid=") {
                break pid.trim().parse().unwrap();
            }
        };
        let helper = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, pid) };
        assert!(!helper.is_null());
        let (cancel, mut cancel_rx) = oneshot::channel();
        cancel.send(()).unwrap();
        let error = collect_process_output(
            &mut child,
            &tree,
            tokio::io::empty(),
            tauri::async_runtime::spawn(async { Ok(String::new()) }),
            &mut cancel_rx,
            Duration::from_secs(5),
            None,
        )
        .await
        .err()
        .expect("a cancelled run must fail");
        assert_eq!(serde_json::to_value(error).unwrap()["code"], "aborted");
        let waited = unsafe { WaitForSingleObject(helper, 5_000) };
        unsafe { CloseHandle(helper) };
        assert_eq!(waited, WAIT_OBJECT_0, "the helper outlived the cancel");
    }

    #[test]
    fn stream_mode_keeps_prompt_off_arguments_and_defaults_to_account_model() {
        for model in [None, Some(" "), Some("")] {
            let args = stream_args(model).unwrap();
            assert!(!args.iter().any(|a| a == "--model"));
            assert!(args
                .windows(2)
                .any(|pair| pair == ["--input-format", "stream-json"]));
        }
        assert!(stream_args(Some("gemini-model"))
            .unwrap()
            .ends_with(&["--model".into(), "gemini-model".into()]));
        assert!(stream_args(Some("--settings")).is_err());
    }

    #[test]
    fn headless_settings_keep_least_privilege_and_allow_custom_tools() {
        let args = stream_args(None).unwrap();
        let at = args.iter().position(|a| a == "--settings").unwrap();
        let settings: Value = serde_json::from_str(&args[at + 1]).unwrap();
        // "auto" lets `invoke_subagent` (images) and `finish` (structured output) through.
        assert_eq!(settings["agentMode"], "auto");
        assert!(settings.get("toolPermission").is_none());
        assert_eq!(settings["allowNonWorkspaceAccess"], false);
        let deny: Vec<&str> = settings["permissions"]["deny"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap())
            .collect();
        for rule in [
            "command(*)",
            "mcp(*)",
            "read_url(*)",
            "execute_url(*)",
            "write_file(*)",
        ] {
            assert!(deny.contains(&rule), "missing deny rule {rule}");
        }
        assert!(settings["permissions"]["allow"]
            .as_array()
            .unwrap()
            .is_empty());
    }

    #[cfg(windows)]
    #[test]
    fn log_uri_must_belong_to_the_trusted_conversation() {
        let root = Path::new("C:/Users/brain/홍길동 Home/.gemini/antigravity-cli/brain");
        let root_uri="file:///C:/Users/brain/%ED%99%8D%EA%B8%B8%EB%8F%99%20Home/.gemini/antigravity-cli/brain";
        assert!(valid_log_uri(&format!("{root_uri}/abc/log"), root, "abc"));
        for uri in [
            format!("{root_uri}/abc/../def/log"),
            format!("{root_uri}/abcd/log"),
            format!("{root_uri}/abc/log?token=x"),
            "file://server/share/abc/log".into(),
            "file:///C:/brain/abc/log".into(),
        ] {
            assert!(!valid_log_uri(&uri, root, "abc"))
        }
    }

    #[tokio::test]
    async fn stderr_retains_only_the_tail() {
        let mut bytes = vec![b'x'; STDERR_LIMIT + 17];
        bytes.extend(b"end");
        let tail = stderr_tail(bytes.as_slice()).await.unwrap();
        assert_eq!(tail.len(), STDERR_LIMIT);
        assert!(tail.ends_with("end"));
    }

    #[test]
    fn duplicate_registration_stays_rejected_during_cancel() {
        let state = AgyState::default();
        let mut rx = state.register("same").unwrap();
        assert!(state.register("same").is_err());
        state.cancel("same".into());
        assert!(rx.try_recv().is_ok());
        assert!(state.register("same").is_err());
    }

    #[test]
    fn cancel_before_registration_is_not_lost() {
        let state = AgyState::default();
        state.cancel("req-1".into());
        let err = state.register("req-1").unwrap_err();
        assert_eq!(serde_json::to_value(err).unwrap()["code"], "aborted");
        // The early cancel is consumed: a retry with a new id runs normally.
        assert!(state.register("req-2").is_ok());
    }

    #[test]
    fn cancel_after_registration_signals_the_run() {
        let state = AgyState::default();
        let mut rx = state.register("req-1").unwrap();
        state.cancel("req-1".into());
        assert!(rx.try_recv().is_ok());
        assert!(state.0.lock().unwrap().early.is_empty());
    }

    #[test]
    fn auth_and_limit_messages_are_classified() {
        let code = |m: &str| {
            serde_json::to_value(Failure::from_message(m).error()).unwrap()["code"].clone()
        };
        assert_eq!(code("Error: not logged in"), "agy_auth");
        assert_eq!(code("UNAUTHENTICATED: token expired"), "agy_auth");
        assert_eq!(code("HTTP 429 Too Many Requests"), "rate_limited");
        assert_eq!(
            code("API error (attempt 5): UNAVAILABLE (code 503): No capacity available for model gemini-3.8-flash-low on the server"),
            "provider_unavailable"
        );
        assert_eq!(code("HTTP 503 Service Unavailable"), "provider_unavailable");
        assert_eq!(code("something else broke"), "agy_failed");
        let structured = serde_json::json!({"status":"RESOURCE_EXHAUSTED","code":429,"message":"Daily quota exceeded"});
        assert_eq!(
            Failure::from_result(&structured, "").message(),
            Failure::Quota.message()
        );
    }

    #[test]
    fn conversation_ids_must_be_plain() {
        assert!(is_safe_id("3f2c1a9e-77b0-4c2d-9a51-0d6f2f9e1b2a"));
        assert!(!is_safe_id("../../etc"));
        assert!(!is_safe_id("a/b"));
        assert!(!is_safe_id(""));
    }
}
