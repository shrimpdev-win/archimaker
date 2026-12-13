//! Subscription transport for the local Codex app-server. Account queries and
//! browser login share a control connection. A generation owns its process
//! tree so an ambiguous start or unconfirmed interruption can be terminated
//! without disrupting another billed turn.
use crate::error::{CmdError, CmdResult};
use crate::{cli, job, limits, scratch};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet, VecDeque};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};
use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};
use tokio::sync::{mpsc, oneshot, watch, Mutex, OwnedSemaphorePermit, Semaphore};
use tokio::time::{timeout, timeout_at, Instant};

const REQUEST_TIMEOUT: Duration = Duration::from_secs(60);
const STOP_TIMEOUT: Duration = Duration::from_secs(5);
// Watchdog for a stuck turn only, as in agy.rs: users cancel from the app.
const TURN_TIMEOUT: Duration = Duration::from_secs(30 * 60);
const MAX_FRAME: usize = limits::MAX_TOTAL_BYTES;
const MAX_TEXT: usize = 1024 * 1024;
const PROFILE: &str = "archimaker-inputs";
const CANCELLED_CAP: usize = 256;

fn protocol_error() -> CmdError {
    CmdError::new(
        "codex_rpc",
        "Codex 응답 형식을 확인할 수 없습니다. CLI 버전을 확인하세요.",
    )
}

fn disconnected() -> CmdError {
    CmdError::new(
        "codex_died",
        "Codex 연결이 종료되었습니다. 다시 시도하세요.",
    )
}

fn oversized() -> CmdError {
    CmdError::new(
        "size_limit",
        "Codex 요청 또는 응답이 처리 한도를 초과했습니다.",
    )
}

fn cancelled_error() -> CmdError {
    CmdError::new("aborted", "요청을 취소했습니다.")
}

struct JsonBudget(usize);

impl io::Write for JsonBudget {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.0 = self
            .0
            .checked_sub(bytes.len())
            .ok_or_else(|| io::Error::other("size limit"))?;
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

type Pending = HashMap<i64, oneshot::Sender<CmdResult<Value>>>;
type Event = (Value, OwnedSemaphorePermit);

struct Conn {
    exe: PathBuf,
    stdin: Mutex<ChildStdin>,
    child: StdMutex<Child>,
    tree: job::ProcessTree,
    next_id: AtomicI64,
    pending: StdMutex<Pending>,
    thread: StdMutex<Option<(String, mpsc::Sender<Event>)>>,
    credits: Arc<Semaphore>,
    rejection: mpsc::Sender<Value>,
    alive: AtomicBool,
}

impl Conn {
    fn stop(&self) {
        if self.alive.swap(false, Ordering::SeqCst) {
            self.tree.terminate();
            let _ = self.child.lock().unwrap().start_kill();
        }
        self.pending.lock().unwrap().clear();
        self.thread.lock().unwrap().take();
    }

    async fn send(&self, msg: &Value, deadline: Instant) -> CmdResult<()> {
        let mut line = serde_json::to_vec(msg).map_err(|_| protocol_error())?;
        if line.len() >= MAX_FRAME {
            return Err(oversized());
        }
        line.push(b'\n');
        let written = timeout_at(deadline, async {
            let mut stdin = self.stdin.lock().await;
            stdin.write_all(&line).await?;
            stdin.flush().await
        })
        .await;
        match written {
            Ok(Ok(())) => Ok(()),
            _ => {
                // A partial JSON line cannot safely be retried on this pipe.
                self.stop();
                Err(disconnected())
            }
        }
    }

    async fn request(&self, method: &str, params: Value) -> CmdResult<Value> {
        self.request_before(method, params, Instant::now() + REQUEST_TIMEOUT)
            .await
    }

    async fn request_before(
        &self,
        method: &str,
        params: Value,
        deadline: Instant,
    ) -> CmdResult<Value> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        {
            let mut pending = self.pending.lock().unwrap();
            if !self.alive.load(Ordering::SeqCst) {
                return Err(disconnected());
            }
            if pending.len() >= 32 {
                return Err(CmdError::new("busy", "Codex 요청을 처리 중입니다."));
            }
            pending.insert(id, tx);
        }
        let sent = self
            .send(&json!({"id":id,"method":method,"params":params}), deadline)
            .await;
        if let Err(e) = sent {
            self.pending.lock().unwrap().remove(&id);
            return Err(e);
        }
        match timeout_at(deadline, rx).await {
            Ok(Ok(result)) => result,
            Ok(Err(_)) => Err(disconnected()),
            Err(_) => {
                self.stop();
                Err(CmdError::new(
                    "timeout",
                    "Codex 응답 시간이 초과되어 연결을 종료했습니다.",
                ))
            }
        }
    }

    fn route(&self, app: &AppHandle, mut msg: Value, size: usize) -> CmdResult<()> {
        let method = msg.get("method").and_then(Value::as_str);
        let id = msg.get("id").filter(|v| !v.is_null());
        match (method, id) {
            (None, Some(id)) => {
                if let Some(tx) = id
                    .as_i64()
                    .and_then(|id| self.pending.lock().unwrap().remove(&id))
                {
                    let result = if msg.get("error").is_some_and(|v| !v.is_null()) {
                        Err(CmdError::new(
                            "codex_rpc",
                            "Codex가 요청을 처리하지 못했습니다. 로그인과 CLI 버전을 확인하세요.",
                        ))
                    } else {
                        msg.get_mut("result")
                            .map(Value::take)
                            .ok_or_else(protocol_error)
                    };
                    let _ = tx.send(result);
                }
            }
            (Some(_), Some(id)) => {
                if id.as_i64().is_none() && !id.as_str().is_some_and(|s| s.len() <= 256) {
                    return Err(protocol_error());
                }
                let reply =
                    json!({"id":id,"error":{"code":-32601,"message":"Unsupported request"}});
                self.rejection.try_send(reply).map_err(|_| oversized())?;
            }
            (Some(method), None) => {
                let signal = match method {
                    "account/login/completed" => Some("codex://login-completed"),
                    "account/updated" => Some("codex://account-updated"),
                    "account/rateLimits/updated" => Some("codex://rate-limits"),
                    _ => None,
                };
                if let Some(signal) = signal {
                    let _ = app.emit(signal, ());
                }
                if !matches!(method, "item/completed" | "turn/completed" | "error") {
                    return Ok(());
                }
                if method == "item/completed"
                    && !matches!(
                        msg["params"]["item"]["type"].as_str(),
                        Some("agentMessage" | "imageGeneration")
                    )
                {
                    return Ok(());
                }
                let thread = self.thread.lock().unwrap();
                if let Some((id, tx)) = thread.as_ref() {
                    if msg["params"]["threadId"].as_str() == Some(id) {
                        let credit = self
                            .credits
                            .clone()
                            .try_acquire_many_owned(size as u32)
                            .map_err(|_| oversized())?;
                        tx.try_send((msg, credit)).map_err(|_| oversized())?;
                    }
                }
            }
            _ => {}
        }
        Ok(())
    }
}

// read_until alone can grow without bound before the first newline arrives.
async fn next_message<R: AsyncBufRead + Unpin>(
    reader: &mut R,
    max: usize,
) -> io::Result<Option<(Option<Value>, usize)>> {
    let mut frame = Vec::new();
    loop {
        let buf = reader.fill_buf().await?;
        if buf.is_empty() {
            if frame.is_empty() {
                return Ok(None);
            }
            break;
        }
        let newline = buf.iter().position(|b| *b == b'\n');
        let len = newline.unwrap_or(buf.len());
        if len > max - frame.len() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "Codex frame exceeds limit",
            ));
        }
        frame.extend_from_slice(&buf[..len]);
        reader.consume(len + usize::from(newline.is_some()));
        if newline.is_some() {
            break;
        }
    }
    Ok(Some((
        serde_json::from_str(&String::from_utf8_lossy(&frame)).ok(),
        frame.len(),
    )))
}

async fn read_loop(app: AppHandle, conn: Arc<Conn>, stdout: ChildStdout, max: usize) {
    let mut reader = BufReader::new(stdout);
    while let Ok(Some((msg, size))) = next_message(&mut reader, max).await {
        if let Some(msg) = msg {
            if conn.route(&app, msg, size).is_err() {
                break;
            }
        }
    }
    conn.stop();
}

fn executable(custom: Option<&str>) -> CmdResult<PathBuf> {
    cli::find("codex", custom)?.ok_or_else(|| {
        CmdError::new(
            "codex_not_installed",
            "Codex CLI를 찾을 수 없습니다. Codex를 설치하거나 설정에서 실행 파일을 선택하세요.",
        )
    })
}

fn tool_policy_error() -> CmdError {
    CmdError::new(
        "codex_policy",
        "이 Codex CLI에서 외부 도구 차단을 확인하지 못했습니다. CLI 버전을 확인하세요.",
    )
}

// The human-readable inventory redacts environment values. Keep only the
// server-name column, even if a locally configured command contains secrets.
async fn mcp_names(mut reader: impl AsyncBufRead + Unpin) -> CmdResult<Vec<String>> {
    let mut names = Vec::new();
    let mut word = Vec::new();
    let mut first_column = true;
    let mut table = false;
    let mut total = 0;
    loop {
        let chunk = reader.fill_buf().await.map_err(|_| tool_policy_error())?;
        let end = chunk.is_empty();
        total += chunk.len();
        if total > MAX_TEXT {
            return Err(tool_policy_error());
        }
        for &b in chunk.iter().chain(end.then_some(&b'\n')) {
            if b == b'\n' {
                let first = std::str::from_utf8(&word).map_err(|_| tool_policy_error())?;
                match first {
                    "Name" => table = true,
                    "" => (),
                    "No" if !table => (),
                    name if table
                        && names.len() < 100
                        && name.bytes().all(|b| {
                            b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.')
                        }) =>
                    {
                        names.push(name.to_owned());
                    }
                    _ => return Err(tool_policy_error()),
                }
                word.clear();
                first_column = true;
            } else if first_column {
                if b.is_ascii_whitespace() {
                    if !word.is_empty() {
                        first_column = false;
                    }
                } else if word.len() < 128 {
                    word.push(b);
                } else {
                    return Err(tool_policy_error());
                }
            }
        }
        if end {
            return Ok(names);
        }
        let n = chunk.len();
        reader.consume(n);
    }
}

const RUN_CONFIG_ARGS: &[&str] = &[
    "-c",
    "model_provider=\"openai\"",
    "-c",
    "project_doc_max_bytes=0",
    "-c",
    "features.apps=false",
    "-c",
    "features.plugins=false",
    "-c",
    "features.hooks=false",
    "-c",
    "features.memories=false",
    "-c",
    "features.shell_tool=false",
    "-c",
    "web_search=\"disabled\"",
];

async fn configured_mcp(exe: &Path, work: &Path) -> CmdResult<Vec<String>> {
    // Query with the exact same feature flags as the run server so bundled/plugin
    // MCP servers (disabled by features.plugins=false) are never emitted as bare
    // `mcp_servers.<name>={enabled=false}` overrides without a transport.
    let mut cmd = Command::new(exe);
    cmd.args(RUN_CONFIG_ARGS)
        .args(["mcp", "list"])
        .current_dir(work)
        .env_remove("OPENAI_API_KEY")
        .env_remove("OPENAI_BASE_URL")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000);
    let (mut child, _tree) = job::spawn(&mut cmd).map_err(|_| tool_policy_error())?;
    let stdout = child.stdout.take().ok_or_else(tool_policy_error)?;
    timeout(REQUEST_TIMEOUT, async {
        let names = mcp_names(BufReader::new(stdout)).await?;
        let status = child.wait().await.map_err(|_| tool_policy_error())?;
        if !status.success() {
            return Err(tool_policy_error());
        }
        Ok(names)
    })
    .await
    .map_err(|_| tool_policy_error())?
}

async fn start(app: &AppHandle, exe: PathBuf, cwd: Option<&Path>) -> CmdResult<Arc<Conn>> {
    let mut cmd = Command::new(&exe);
    cmd.arg("app-server")
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    if let Some(cwd) = cwd {
        // Codex merges empty TOML tables with user config. Disable each
        // discovered server explicitly before starting the provider.
        let overrides = configured_mcp(&exe, cwd)
            .await?
            .into_iter()
            .map(|name| format!("\"{name}\"={{enabled=false}}"))
            .collect::<Vec<_>>()
            .join(",");
        if !overrides.is_empty() {
            cmd.arg("-c").arg(format!("mcp_servers={{{overrides}}}"));
        }
        cmd.current_dir(cwd)
            .args(RUN_CONFIG_ARGS)
            .env_remove("OPENAI_API_KEY")
            .env_remove("OPENAI_BASE_URL");
    }
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000);
    let (mut child, tree) = job::spawn(&mut cmd).map_err(|_| {
        CmdError::new(
            "codex_spawn",
            "Codex를 시작하지 못했습니다. 실행 파일과 Windows 실행 권한을 확인하세요.",
        )
    })?;
    let stdin = child.stdin.take().ok_or_else(disconnected)?;
    let stdout = child.stdout.take().ok_or_else(disconnected)?;
    let stderr = child.stderr.take().ok_or_else(disconnected)?;
    let startup_diagnostic = tauri::async_runtime::spawn(async move {
        let detail = limits::stderr_tail(stderr).await.ok()?.to_ascii_lowercase();
        if detail.contains("config") || detail.contains("permission profile") {
            Some(tool_policy_error())
        } else if detail.contains("unrecognized") || detail.contains("unexpected argument") {
            Some(CmdError::new(
                "codex_init",
                "이 Codex CLI가 필요한 기능을 지원하지 않습니다. CLI를 업데이트하세요.",
            ))
        } else {
            None
        }
    });
    let (rejection, mut replies) = mpsc::channel(8);
    let conn = Arc::new(Conn {
        exe,
        stdin: Mutex::new(stdin),
        child: StdMutex::new(child),
        tree,
        next_id: AtomicI64::new(1),
        pending: StdMutex::new(HashMap::new()),
        thread: StdMutex::new(None),
        credits: Arc::new(Semaphore::new(MAX_FRAME)),
        rejection,
        alive: AtomicBool::new(true),
    });
    let weak = Arc::downgrade(&conn);
    tauri::async_runtime::spawn(async move {
        while let Some(reply) = replies.recv().await {
            let Some(conn) = weak.upgrade() else {
                break;
            };
            if conn
                .send(&reply, Instant::now() + STOP_TIMEOUT)
                .await
                .is_err()
            {
                conn.stop();
                break;
            }
        }
    });
    let frame_limit = if cwd.is_some() { MAX_FRAME } else { MAX_TEXT };
    tauri::async_runtime::spawn(read_loop(app.clone(), conn.clone(), stdout, frame_limit));
    let init = async {
        conn.request("initialize",json!({"clientInfo":{"name":"archimaker","title":"ArchiMaker","version":env!("CARGO_PKG_VERSION")},
            "capabilities":{"experimentalApi":true}
        })).await?;
        conn.send(&json!({"method":"initialized","params":{}}),Instant::now()+REQUEST_TIMEOUT).await
    }.await;
    if let Err(e) = init {
        conn.stop();
        let hint = timeout(STOP_TIMEOUT, startup_diagnostic)
            .await
            .ok()
            .and_then(Result::ok)
            .flatten();
        return Err(hint.unwrap_or(e));
    }
    Ok(conn)
}

#[derive(Default)]
pub struct CodexState {
    control: Mutex<Option<Arc<Conn>>>,
    runs: StdMutex<RunBook>,
}

#[derive(Default)]
struct RunBook {
    active: HashMap<String, watch::Sender<bool>>,
    early: VecDeque<String>,
}
impl RunBook {
    fn begin(&mut self, id: &str) -> CmdResult<watch::Receiver<bool>> {
        if self.active.contains_key(id) {
            return Err(CmdError::new(
                "duplicate_request",
                "이미 실행 중인 요청입니다.",
            ));
        }
        if let Some(pos) = self.early.iter().position(|v| v == id) {
            self.early.remove(pos);
            return Err(cancelled_error());
        }
        let (sender, receiver) = watch::channel(false);
        self.active.insert(id.to_owned(), sender);
        Ok(receiver)
    }
    fn cancel(&mut self, id: String) {
        if let Some(active) = self.active.get(&id) {
            active.send_replace(true);
        } else if !self.early.contains(&id) {
            if self.early.len() == CANCELLED_CAP {
                self.early.pop_front();
            }
            self.early.push_back(id);
        }
    }
}

async fn control(app: &AppHandle, state: &CodexState, exe: PathBuf) -> CmdResult<Arc<Conn>> {
    let mut guard = timeout(REQUEST_TIMEOUT, state.control.lock())
        .await
        .map_err(|_| CmdError::new("timeout", "Codex 초기화 대기 시간이 초과되었습니다."))?;
    if let Some(c) = guard.as_ref() {
        if c.exe == exe && c.alive.load(Ordering::SeqCst) {
            return Ok(c.clone());
        }
        c.stop();
    }
    let c = start(app, exe, None).await?;
    *guard = Some(c.clone());
    Ok(c)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CodexStatus {
    installed: bool,
    path: Option<String>,
    account: Value,
    image_generation: bool,
    image_generation_state: &'static str,
    status_error: Option<&'static str>,
    rate_limits: Value,
}

fn public_rate_limits(response: Value) -> CmdResult<Value> {
    let limits = response
        .get("rateLimits")
        .and_then(Value::as_object)
        .ok_or_else(protocol_error)?;
    let mut snapshot = serde_json::Map::new();
    for name in ["primary", "secondary"] {
        let window = match limits.get(name) {
            None | Some(Value::Null) => Value::Null,
            Some(w) => {
                let used = w["usedPercent"].as_i64().ok_or_else(protocol_error)?;
                json!({"usedPercent":used,"resetsAt":w["resetsAt"].as_i64(),"windowDurationMins":w["windowDurationMins"].as_i64()})
            }
        };
        snapshot.insert(name.to_owned(), window);
    }
    Ok(json!({"rateLimits":snapshot}))
}

#[tauri::command]
pub async fn codex_status(
    app: AppHandle,
    state: State<'_, CodexState>,
    custom_path: Option<String>,
) -> CmdResult<CodexStatus> {
    let Some(path) = cli::find("codex", custom_path.as_deref())? else {
        return Ok(CodexStatus {
            installed: false,
            path: None,
            account: Value::Null,
            image_generation: false,
            image_generation_state: "unknown",
            status_error: None,
            rate_limits: Value::Null,
        });
    };
    let conn = control(&app, &state, path.clone()).await?;
    let (account, caps) = tokio::join!(
        conn.request("account/read", json!({})),
        conn.request("modelProvider/capabilities/read", json!({}))
    );
    let account = account?;
    let account = account.get("account").ok_or_else(protocol_error)?;
    let support = caps.ok().and_then(|v| v["imageGeneration"].as_bool());
    let limits = if account.is_null() {
        Ok(Value::Null)
    } else {
        conn.request("account/rateLimits/read", json!({}))
            .await
            .and_then(public_rate_limits)
    };
    let status_error = match (support, limits.is_err()) {
        (None, true) => Some("이미지 지원 여부와 사용량을 확인하지 못했습니다."),
        (None, false) => Some("이미지 지원 여부를 확인하지 못했습니다."),
        (_, true) => Some("구독 사용량을 확인하지 못했습니다."),
        _ => None,
    };
    let account = if account.is_null() {
        Value::Null
    } else {
        json!({"type":account["type"],"email":account["email"],"planType":account["planType"]})
    };
    Ok(CodexStatus {
        installed: true,
        path: Some(path.display().to_string()),
        account,
        image_generation: support == Some(true),
        image_generation_state: match support {
            Some(true) => "supported",
            Some(false) => "unsupported",
            None => "unknown",
        },
        status_error,
        rate_limits: limits.unwrap_or(Value::Null),
    })
}

fn auth_url(raw: &str) -> CmdResult<tauri::Url> {
    let invalid = || {
        CmdError::new(
            "codex_login",
            "신뢰할 수 있는 OpenAI 로그인 주소를 받지 못했습니다.",
        )
    };
    let url = tauri::Url::parse(raw).map_err(|_| invalid())?;
    if url.scheme() != "https"
        || !matches!(url.host_str(), Some("auth.openai.com" | "auth0.openai.com"))
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
    {
        return Err(invalid());
    }
    Ok(url)
}

#[tauri::command]
pub async fn codex_login(
    app: AppHandle,
    state: State<'_, CodexState>,
    custom_path: Option<String>,
) -> CmdResult<()> {
    use tauri_plugin_opener::OpenerExt;
    let conn = control(&app, &state, executable(custom_path.as_deref())?).await?;
    let res = conn
        .request("account/login/start", json!({"type":"chatgpt"}))
        .await?;
    let url = auth_url(res["authUrl"].as_str().ok_or_else(protocol_error)?)?;
    app.opener()
        .open_url(url.as_str(), None::<&str>)
        .map_err(|_| CmdError::new("codex_login", "브라우저를 열지 못했습니다."))
}

#[tauri::command]
pub async fn codex_models(
    app: AppHandle,
    state: State<'_, CodexState>,
    custom_path: Option<String>,
) -> CmdResult<Value> {
    let conn = control(&app, &state, executable(custom_path.as_deref())?).await?;
    let mut cursor = Value::Null;
    let mut seen = HashSet::new();
    let mut models = vec![];
    let mut budget = JsonBudget(4 * MAX_TEXT);
    let deadline = Instant::now() + REQUEST_TIMEOUT;
    loop {
        let mut res = conn
            .request_before("model/list", json!({"cursor":cursor,"limit":100}), deadline)
            .await?;
        let page = res
            .get_mut("data")
            .and_then(Value::as_array_mut)
            .ok_or_else(protocol_error)?;
        serde_json::to_writer(&mut budget, &page).map_err(|_| oversized())?;
        if page.len() + models.len() > 2048 {
            return Err(oversized());
        }
        models.append(page);
        match res.get("nextCursor") {
            None | Some(Value::Null) => break,
            Some(Value::String(s))
                if !s.is_empty()
                    && s.len() <= 1024
                    && seen.len() < 100
                    && seen.insert(s.clone()) =>
            {
                cursor = json!(s)
            }
            _ => return Err(protocol_error()),
        }
    }
    Ok(Value::Array(models))
}

use crate::input_store::{InputImage, InputStore};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunRequest {
    request_id: String,
    prompt: String,
    #[serde(default)]
    images: Vec<InputImage>,
    #[serde(default)]
    input_handle: Option<String>,
    model: Option<String>,
    effort: Option<String>,
    developer_instructions: Option<String>,
    output_schema: Option<Value>,
    custom_path: Option<String>,
    #[serde(default)]
    want_image: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OutImage {
    mime_type: String,
    data: String,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunResult {
    images: Vec<OutImage>,
    text: String,
    revised_prompts: Vec<String>,
    model: String,
}

fn validate_id(id: &str) -> CmdResult<()> {
    if id.is_empty()
        || id.len() > 64
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    {
        return Err(CmdError::new("bad_request", "잘못된 요청 ID입니다."));
    }
    Ok(())
}

async fn prepare_input(work: &Path, req: &mut RunRequest) -> CmdResult<Vec<Value>> {
    limits::validate_images(req.images.iter().map(|i| i.data.as_ref()))?;
    if let Some(schema) = &req.output_schema {
        serde_json::to_writer(JsonBudget(MAX_TEXT), schema).map_err(|_| oversized())?;
    }
    if req.model.as_deref().is_some_and(|m| m.len() > 256)
        || req.effort.as_deref().is_some_and(|e| e.len() > 64)
    {
        return Err(oversized());
    }
    if req.prompt.len() > MAX_TEXT
        || req
            .developer_instructions
            .as_deref()
            .is_some_and(|s| s.len() > MAX_TEXT)
    {
        return Err(oversized());
    }
    let mut input = vec![json!({"type":"text","text":std::mem::take(&mut req.prompt)})];
    for (i, img) in req.images.drain(..).enumerate() {
        let (bytes, mime) = limits::decode_image(&img.data)?;
        if mime != img.mime_type {
            return Err(CmdError::new(
                "bad_request",
                "입력 이미지 형식이 일치하지 않습니다.",
            ));
        }
        let ext = match mime {
            "image/png" => "png",
            "image/jpeg" => "jpg",
            "image/webp" => "webp",
            _ => {
                return Err(CmdError::new(
                    "bad_request",
                    "지원하지 않는 이미지 형식입니다.",
                ))
            }
        };
        let path = work.join(format!("input-{i}.{ext}"));
        scratch::write_input(&path, &bytes)
            .await
            .map_err(|_| CmdError::new("io", "입력 이미지를 임시 폴더에 기록하지 못했습니다."))?;
        input.push(json!({"type":"localImage","path":path}));
    }
    Ok(input)
}

fn thread_parameters(
    work: &Path,
    profile: &str,
    model: Option<&str>,
    instructions: Option<&str>,
) -> Value {
    // A named read-only profile can restrict reads to this workspace. A bare
    // "read-only" sandbox still allows reads across the whole user profile.
    let mut params = json!({"cwd":work,"ephemeral":true,"permissions":profile,"approvalPolicy":"never",
        "config":{"default_permissions":profile,(format!("permissions.{profile}.filesystem")):{(work.to_string_lossy().as_ref()):"read"},
            (format!("permissions.{profile}.network.enabled")):false},
        "runtimeWorkspaceRoots":[work],"environments":[],"selectedCapabilityRoots":[],"modelProvider":"openai"});
    if let Some(model) = model.map(str::trim).filter(|s| !s.is_empty()) {
        params["model"] = json!(model);
    }
    if let Some(instructions) = instructions {
        params["developerInstructions"] = json!(instructions);
    }
    params
}

fn check_profile(thread: &Value, profile: &str) -> CmdResult<()> {
    if thread["modelProvider"] != "openai"
        || thread["approvalPolicy"] != "never"
        || thread["activePermissionProfile"]["id"] != profile
        || !thread["activePermissionProfile"]["extends"].is_null()
        || thread["sandbox"]["type"] != "readOnly"
        || thread["sandbox"]["networkAccess"] != false
    {
        return Err(CmdError::new("codex_policy","이 Codex CLI에서 입력 폴더 보호와 구독 공급자를 확인할 수 없습니다. CLI를 업데이트하세요."));
    }
    Ok(())
}

fn authenticated(account: &Value) -> CmdResult<()> {
    if account["account"]["type"] == "chatgpt" {
        Ok(())
    } else {
        Err(CmdError::new(
            "codex_auth",
            "이 연결에는 ChatGPT 구독 로그인이 필요합니다.",
        ))
    }
}

fn required_id(v: &Value) -> CmdResult<&str> {
    v.as_str()
        .filter(|s| !s.trim().is_empty() && s.len() <= 256)
        .ok_or_else(protocol_error)
}

#[derive(Default)]
struct TurnOutput {
    result: RunResult,
    image_bytes: usize,
    revised_bytes: usize,
    failure: Option<Value>,
    error_info: Option<Value>,
}

impl TurnOutput {
    fn event(&mut self, mut msg: Value) -> CmdResult<Option<String>> {
        let method = msg["method"].as_str().unwrap_or("");
        match method {
            "item/completed" => {
                let item = msg
                    .pointer_mut("/params/item")
                    .filter(|v| v.is_object())
                    .ok_or_else(protocol_error)?;
                match item["type"].as_str() {
                    Some("imageGeneration") => {
                        if let Value::String(data) = item["result"].take() {
                            if !data.is_empty() {
                                if self.result.images.len() >= limits::MAX_IMAGES {
                                    return Err(oversized());
                                }
                                let (bytes, mime) = limits::decode_image(&data)?;
                                self.image_bytes = self
                                    .image_bytes
                                    .checked_add(bytes.len())
                                    .ok_or_else(oversized)?;
                                if self.image_bytes > limits::MAX_TOTAL_BYTES {
                                    return Err(oversized());
                                }
                                self.result.images.push(OutImage {
                                    mime_type: mime.to_owned(),
                                    data,
                                });
                            }
                        }
                        if let Value::String(revised) = item["revisedPrompt"].take() {
                            self.revised_bytes = self
                                .revised_bytes
                                .checked_add(revised.len())
                                .ok_or_else(oversized)?;
                            if self.revised_bytes > MAX_TEXT
                                || self.result.revised_prompts.len() >= limits::MAX_IMAGES
                            {
                                return Err(oversized());
                            }
                            self.result.revised_prompts.push(revised);
                        }
                        if !item["failure"].is_null() {
                            self.failure = Some(item["failure"].take());
                        }
                    }
                    Some("agentMessage") => {
                        if let Value::String(text) = item["text"].take() {
                            if text.len() > MAX_TEXT {
                                return Err(oversized());
                            }
                            self.result.text = text;
                        }
                    }
                    _ => {}
                }
            }
            "error" => {
                let params = msg
                    .get_mut("params")
                    .filter(|v| v.is_object())
                    .ok_or_else(protocol_error)?;
                if params["willRetry"] != true && !params["error"]["codexErrorInfo"].is_null() {
                    self.error_info = Some(params["error"]["codexErrorInfo"].take());
                }
            }
            "turn/completed" => {
                let turn = msg
                    .pointer_mut("/params/turn")
                    .filter(|v| v.is_object())
                    .ok_or_else(protocol_error)?;
                if !turn["error"]["codexErrorInfo"].is_null() {
                    self.error_info = Some(turn["error"]["codexErrorInfo"].take());
                }
                return match turn["status"].as_str() {
                    Some(status @ ("completed" | "interrupted" | "failed")) => {
                        Ok(Some(status.to_owned()))
                    }
                    _ => Err(protocol_error()),
                };
            }
            _ => {}
        }
        Ok(None)
    }

    fn finish(self, status: &str, want_image: bool) -> CmdResult<RunResult> {
        if status == "interrupted" {
            return Err(cancelled_error());
        }
        if let Some(f) = self.failure {
            if f["type"] == "usageLimitExceeded" {
                return Err(CmdError::new(
                    "usage_limit",
                    "ChatGPT 구독의 이미지 생성 한도를 초과했습니다.",
                )
                .with_reset(f["resetsAt"].as_i64()));
            }
            if self.result.images.is_empty() {
                return Err(CmdError::new(
                    "turn_failed",
                    "Codex 이미지 생성에 실패했습니다.",
                ));
            }
        }
        if status != "completed" {
            let e = match self.error_info.as_ref().and_then(Value::as_str) {
                Some("usageLimitExceeded" | "sessionBudgetExceeded") => {
                    CmdError::new("usage_limit", "ChatGPT 구독 사용 한도를 초과했습니다.")
                }
                Some("unauthorized") => CmdError::new("codex_auth", "ChatGPT 로그인이 필요합니다."),
                Some("rateLimitExceeded") => CmdError::new(
                    "rate_limited",
                    "요청이 너무 많습니다. 잠시 후 다시 시도하세요.",
                ),
                Some("serverOverloaded") => CmdError::new(
                    "provider_unavailable",
                    "OpenAI 서버가 혼잡합니다. 잠시 후 다시 시도하세요.",
                ),
                _ => CmdError::new("turn_failed", "Codex 작업이 실패했습니다."),
            };
            return Err(e);
        }
        if want_image && self.result.images.is_empty() {
            return Err(CmdError::new("no_image", "이미지가 생성되지 않았습니다."));
        }
        Ok(self.result)
    }
}

async fn collect_turn(
    rx: &mut mpsc::Receiver<Event>,
    out: &mut TurnOutput,
    turn_id: &str,
) -> CmdResult<String> {
    while let Some((msg, _credit)) = rx.recv().await {
        let id = msg["params"]["turnId"]
            .as_str()
            .or_else(|| msg["params"]["turn"]["id"].as_str());
        if id.is_some_and(|id| id != turn_id) {
            continue;
        }
        if let Some(status) = out.event(msg)? {
            return Ok(status);
        }
    }
    Err(disconnected())
}

async fn turn(
    conn: &Conn,
    thread: &Value,
    tid: &str,
    input: Vec<Value>,
    req: &mut RunRequest,
    cancel: &mut watch::Receiver<bool>,
    profile: &str,
) -> CmdResult<RunResult> {
    check_profile(thread, profile)?;
    let inventory = conn
        .request(
            "mcpServerStatus/list",
            json!({
                "threadId":tid,"detail":"toolsAndAuthOnly","limit":101
            }),
        )
        .await
        .map_err(|_| tool_policy_error())?;
    if !inventory["nextCursor"].is_null()
        || !inventory["data"]
            .as_array()
            .is_some_and(|servers| servers.iter().all(|s| s["runtimeStatus"] == "disabled"))
    {
        return Err(tool_policy_error());
    }
    let model = thread["model"]
        .as_str()
        .ok_or_else(protocol_error)?
        .to_owned();
    authenticated(&conn.request("account/read", json!({})).await?)?;
    if *cancel.borrow() {
        return Err(cancelled_error());
    }
    let (tx, mut rx) = mpsc::channel(16);
    *conn.thread.lock().unwrap() = Some((tid.to_owned(), tx));
    let mut params = json!({"threadId":tid,"input":input});
    if let Some(effort) = req.effort.take() {
        params["effort"] = json!(effort);
    }
    if let Some(schema) = req.output_schema.take() {
        params["outputSchema"] = schema;
    }
    let started = tokio::select! {
        reply = conn.request("turn/start", params) => reply?,
        _ = cancel.changed() => {
            // No turn id is known yet. The peer might already have accepted
            // the work, so end this run's isolated process immediately.
            conn.stop();
            return Err(cancelled_error());
        }
    };
    let turn_id = required_id(&started["turn"]["id"])?;
    let mut out = TurnOutput::default();
    out.result.model = model;
    let stop_reason = tokio::select! {
        status=collect_turn(&mut rx,&mut out,turn_id)=>return out.finish(&status?,req.want_image),
        _=cancel.changed()=>cancelled_error(),
        _=tokio::time::sleep(TURN_TIMEOUT)=>CmdError::new("timeout","생성 시간이 초과되었습니다."),
    };
    let deadline = Instant::now() + STOP_TIMEOUT;
    // A successful interrupt acknowledgement is not a terminal notification.
    // The owning job is stopped if confirmation doesn't arrive in time.
    if conn
        .request_before(
            "turn/interrupt",
            json!({"threadId":tid,"turnId":turn_id}),
            deadline,
        )
        .await
        .is_ok()
    {
        let _ = timeout_at(deadline, collect_turn(&mut rx, &mut out, turn_id)).await;
    }
    Err(stop_reason)
}

// Even malformed turn/start replies can represent a live paid turn, so all
// paths through this scope release the private provider process tree.
struct RunServer(Arc<Conn>);
impl Drop for RunServer {
    fn drop(&mut self) {
        self.0.stop();
    }
}

async fn run_in_dir(
    app: &AppHandle,
    exe: PathBuf,
    work: &Path,
    mut req: RunRequest,
    mut cancel: watch::Receiver<bool>,
) -> CmdResult<RunResult> {
    let input = prepare_input(work, &mut req).await?;
    if *cancel.borrow() {
        return Err(cancelled_error());
    }
    let conn = RunServer(start(app, exe, Some(work)).await?);
    if *cancel.borrow() {
        return Err(cancelled_error());
    }
    // A fresh id prevents user-defined permissions with the same name from
    // merging unexpected filesystem grants into the restricted profile.
    let profile = format!("{PROFILE}-{}", uuid::Uuid::new_v4().simple());
    let params = thread_parameters(
        work,
        &profile,
        req.model.as_deref(),
        req.developer_instructions.as_deref(),
    );
    let thread = conn.0.request("thread/start", params).await?;
    let tid = required_id(&thread["thread"]["id"])?;
    let result = turn(
        &conn.0,
        &thread,
        tid,
        input,
        &mut req,
        &mut cancel,
        &profile,
    )
    .await;
    conn.0.thread.lock().unwrap().take();
    // A failed unsubscribe is also covered by the private process lifetime.
    let _ = conn
        .0
        .request_before(
            "thread/unsubscribe",
            json!({"threadId":tid}),
            Instant::now() + STOP_TIMEOUT,
        )
        .await;
    result
}

struct RunRegistration<'a> {
    book: &'a StdMutex<RunBook>,
    id: String,
}
impl Drop for RunRegistration<'_> {
    fn drop(&mut self) {
        self.book.lock().unwrap().active.remove(&self.id);
    }
}

#[tauri::command]
pub async fn codex_run(
    app: AppHandle,
    inputs: State<'_, InputStore>,
    state: State<'_, CodexState>,
    req: RunRequest,
) -> CmdResult<RunResult> {
    validate_id(&req.request_id)?;
    let cancel = state.runs.lock().unwrap().begin(&req.request_id)?;
    let _registration = RunRegistration {
        book: &state.runs,
        id: req.request_id.clone(),
    };
    let _permit = limits::permit()?;
    let mut req = req;
    inputs.resolve(req.input_handle.as_deref(), &mut req.images)?;
    let exe = executable(req.custom_path.as_deref())?;
    let work = scratch::run_dir(&app, scratch::CODEX_ROOT, &req.request_id)?;
    let result = run_in_dir(&app, exe, &work, req, cancel).await;
    scratch::remove(work, "codex").await;
    result
}

#[tauri::command]
pub fn codex_cancel(state: State<'_, CodexState>, request_id: String) -> CmdResult<()> {
    validate_id(&request_id)?;
    state.runs.lock().unwrap().cancel(request_id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine;

    #[tokio::test]
    async fn mcp_inventory_keeps_only_valid_server_names() {
        let input = b"Name  Command  Args  Env\nlocal_1  helper.exe  sample argument\n\nName  Url  Auth\nremote.two  https://example.invalid  sample\n";
        assert_eq!(
            mcp_names(BufReader::with_capacity(3, &input[..]))
                .await
                .unwrap(),
            ["local_1", "remote.two"]
        );
        assert!(mcp_names(&b"No MCP servers configured yet.\n"[..])
            .await
            .unwrap()
            .is_empty());
        assert!(mcp_names(&b"Name  Command\nmalformed/key other\n"[..])
            .await
            .is_err());
        assert!(RUN_CONFIG_ARGS.contains(&"features.plugins=false"));
        assert!(RUN_CONFIG_ARGS.contains(&"features.apps=false"));
    }

    #[test]
    fn cancellation_before_and_after_registration_is_atomic() {
        let mut book = RunBook::default();
        book.cancel("early".into());
        assert!(book.begin("early").is_err());
        let rx = book.begin("active").unwrap();
        assert!(book.begin("active").is_err());
        book.cancel("active".into());
        assert!(*rx.borrow());
        for i in 0..2 * CANCELLED_CAP {
            book.cancel(format!("early-{i}"));
        }
        assert_eq!(book.early.len(), CANCELLED_CAP);
    }

    #[test]
    fn login_url_is_limited_to_official_https_origin() {
        assert!(auth_url("https://auth.openai.com/oauth/authorize?state=example").is_ok());
        for raw in [
            "http://auth.openai.com",
            "https://auth.openai.com.example.org",
            "https://example.org@auth.openai.com",
            "file:///C:/",
            "https://auth.openai.com:444",
            "https://openai.com",
        ] {
            assert!(auth_url(raw).is_err());
        }
    }

    #[test]
    fn rate_windows_validate_shape_and_drop_unused_account_metadata() {
        let raw = json!({"accountId":"sample","rateLimits":{"primary":{"usedPercent":14,"resetsAt":45},"private":"sample"}});
        let result = public_rate_limits(raw).unwrap();
        assert_eq!(result["rateLimits"]["primary"]["usedPercent"], 14);
        assert!(result.get("accountId").is_none());
        assert!(result["rateLimits"].get("private").is_none());
        assert!(
            public_rate_limits(json!({"rateLimits":{"primary":{"usedPercent":"bad"}}})).is_err()
        );
    }

    #[test]
    fn omitted_and_blank_models_use_account_default() {
        for model in [None, Some(""), Some(" ")] {
            let params = thread_parameters(Path::new("work"), PROFILE, model, None);
            assert!(params.get("model").is_none());
            assert_eq!(params["permissions"], PROFILE);
        }
        assert_eq!(
            thread_parameters(Path::new("work"), PROFILE, Some("chosen"), None)["model"],
            "chosen"
        );
    }

    #[test]
    fn only_verified_subscription_profiles_can_start_a_turn() {
        let mut thread = json!({"modelProvider":"openai","approvalPolicy":"never","activePermissionProfile":{"id":PROFILE},
            "sandbox":{"type":"readOnly","networkAccess":false}});
        assert!(check_profile(&thread, PROFILE).is_ok());
        thread["sandbox"]["networkAccess"] = json!(true);
        assert!(check_profile(&thread, PROFILE).is_err());
        thread["activePermissionProfile"] = Value::Null;
        assert!(check_profile(&thread, PROFILE).is_err());
        assert!(authenticated(&json!({"account":{"type":"chatgpt"}})).is_ok());
        assert!(authenticated(&json!({"account":{"type":"apiKey"}})).is_err());
    }

    #[tokio::test]
    async fn non_utf8_and_non_json_lines_are_skipped_not_fatal() {
        let mut buf: &[u8] = b"\xff\n{\"msg\":\"x\xff\"}\n{\"id\":2}";
        assert!(next_message(&mut buf, 20)
            .await
            .unwrap()
            .unwrap()
            .0
            .is_none());
        assert_eq!(
            next_message(&mut buf, 20)
                .await
                .unwrap()
                .unwrap()
                .0
                .unwrap()["msg"],
            "x\u{fffd}"
        );
        assert_eq!(
            next_message(&mut buf, 20)
                .await
                .unwrap()
                .unwrap()
                .0
                .unwrap()["id"],
            2
        );
        assert!(next_message(&mut buf, 20).await.unwrap().is_none());
    }
    #[tokio::test]
    async fn frames_are_bounded_before_newline() {
        let mut buf = BufReader::with_capacity(3, &b"12345\n"[..]);
        assert!(next_message(&mut buf, 4).await.is_err());
    }

    #[test]
    fn missing_or_unknown_terminal_status_is_an_error() {
        let mut out = TurnOutput::default();
        for status in [Value::Null, json!("inProgress"), json!("???")] {
            assert!(out
                .event(json!({"method":"turn/completed","params":{"turn":{"status":status}}}))
                .is_err());
        }
        assert!(required_id(&json!(" ")).is_err());
    }

    #[test]
    fn completed_turn_keeps_images_and_final_message() {
        let data = base64::engine::general_purpose::STANDARD.encode(b"\x89PNG\r\n\x1a\nimage");
        let mut out = TurnOutput::default();
        for (ty, text) in [
            ("agentMessage", "working"),
            ("imageGeneration", ""),
            ("agentMessage", "finished"),
        ] {
            out.event(json!({"method":"item/completed","params":{"item":{"type":ty,"text":text,"result":data,"revisedPrompt":"render"}}})).unwrap();
        }
        let result = out.finish("completed", true).unwrap();
        assert_eq!(result.text, "finished");
        assert_eq!(result.images[0].data, data);
        assert_eq!(result.images[0].mime_type, "image/png");
        assert_eq!(result.revised_prompts, ["render"]);
    }

    #[test]
    fn limits_and_provider_failures_are_classified_without_raw_messages() {
        for (info, code) in [
            ("usageLimitExceeded", "usage_limit"),
            ("unauthorized", "codex_auth"),
            ("rateLimitExceeded", "rate_limited"),
            ("other", "turn_failed"),
        ] {
            let mut o = TurnOutput::default();
            let status=o.event(json!({"method":"turn/completed","params":{"turn":{"status":"failed","error":{"codexErrorInfo":info,"message":"secret.example"}}}})).unwrap().unwrap();
            let err = serde_json::to_value(o.finish(&status, false).err().unwrap()).unwrap();
            assert_eq!(err["code"], code);
            assert!(!err["message"].as_str().unwrap().contains("secret.example"));
        }
        let mut o = TurnOutput::default();
        o.event(json!({"method":"item/completed","params":{"item":{"type":"imageGeneration","failure":{"type":"usageLimitExceeded","resetsAt":123}}}})).unwrap();
        let err = serde_json::to_value(o.finish("completed", true).err().unwrap()).unwrap();
        assert_eq!(err["resetsAt"], 123);
    }

    #[test]
    fn invalid_image_bytes_are_rejected() {
        let mut o = TurnOutput::default();
        assert!(o.event(json!({"method":"item/completed","params":{"item":{"type":"imageGeneration","result":"YmFk"}}})).is_err());
    }
}
