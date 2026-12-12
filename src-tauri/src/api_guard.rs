//! Persistent direct-API usage guard: daily request cap, atomic batch
//! reservation, emergency kill switch, first-activation consent and a local
//! 20-entry job log (never storing keys, prompts, images or estimated dollars).

use crate::api_providers::{ApiState, Provider};
use crate::error::{CmdError, CmdResult};
use crate::files::atomic_write;
use crate::local_files::open_checked;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, State};

pub const DEFAULT_DAILY_LIMIT: u32 = 200;
pub const MAX_DAILY_LIMIT: u32 = 10_000;
pub const MAX_RECENT_LOGS: usize = 20;
const MAX_STATE_BYTES: u64 = 256 * 1024;
const BATCH_TTL: Duration = Duration::from_secs(60);
const STATE_FILE: &str = "api_guard.json";
const UPDATE_EVENT: &str = "api-guard://updated";

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum AttemptOutcome {
    Completed,
    Failed,
    Cancelled,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiGuardLogEntry {
    pub id: String,
    pub timestamp_ms: u64,
    pub task: String,
    pub provider: String,
    pub model: String,
    pub attempts: u32,
    pub status: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiGuardStatus {
    pub day_key: String,
    pub used_today: u32,
    pub daily_limit: Option<u32>,
    pub emergency_stopped: bool,
    pub consent_accepted: bool,
    pub recent: Vec<ApiGuardLogEntry>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersistedGuard {
    #[serde(default = "default_version")]
    version: u32,
    #[serde(default)]
    day_key: String,
    #[serde(default)]
    used_today: u32,
    #[serde(default = "default_daily_limit")]
    daily_limit: Option<u32>,
    #[serde(default)]
    emergency_stopped: bool,
    #[serde(default)]
    consent_accepted: bool,
    #[serde(default)]
    recent: Vec<ApiGuardLogEntry>,
}

fn default_version() -> u32 {
    1
}

fn default_daily_limit() -> Option<u32> {
    Some(DEFAULT_DAILY_LIMIT)
}

impl PersistedGuard {
    fn fresh(day_key: String) -> Self {
        Self {
            version: 1,
            day_key,
            used_today: 0,
            daily_limit: Some(DEFAULT_DAILY_LIMIT),
            emergency_stopped: false,
            consent_accepted: false,
            recent: Vec::new(),
        }
    }

    fn sanitize(&mut self, today: &str, active_ids: &HashSet<String>) {
        self.version = 1;
        if self.day_key != today {
            self.day_key = today.to_string();
            self.used_today = 0;
        }
        if let Some(limit) = self.daily_limit {
            if limit == 0 || limit > MAX_DAILY_LIMIT {
                self.daily_limit = Some(DEFAULT_DAILY_LIMIT);
            }
        }
        self.recent.truncate(MAX_RECENT_LOGS);
        for entry in &mut self.recent {
            entry.task = sanitize_task(Some(entry.task.as_str())).to_string();
            if !matches!(entry.provider.as_str(), "openai" | "gemini") {
                entry.provider = "openai".to_string();
            }
            if !matches!(
                entry.status.as_str(),
                "running" | "completed" | "partial" | "failed" | "cancelled"
            ) {
                entry.status = "failed".to_string();
            }
            // A "running" entry that is not live in this process belonged to an
            // earlier session that exited before receiving a response.
            if entry.status == "running" && !active_ids.contains(&entry.id) {
                entry.status = "cancelled".to_string();
            }
            if entry.attempts == 0 {
                entry.attempts = 1;
            }
        }
    }

    fn snapshot(&self) -> ApiGuardStatus {
        ApiGuardStatus {
            day_key: self.day_key.clone(),
            used_today: self.used_today,
            daily_limit: self.daily_limit,
            emergency_stopped: self.emergency_stopped,
            consent_accepted: self.consent_accepted,
            recent: self.recent.clone(),
        }
    }
}

#[derive(Default)]
struct JobTally {
    dispatched: u32,
    completed: u32,
    failed: u32,
    cancelled: u32,
}

impl JobTally {
    fn in_flight(&self) -> bool {
        self.completed
            .saturating_add(self.failed)
            .saturating_add(self.cancelled)
            < self.dispatched
    }

    fn status(&self) -> &'static str {
        if self.in_flight() {
            return "running";
        }
        if self.completed > 0 && (self.failed > 0 || self.cancelled > 0) {
            "partial"
        } else if self.completed > 0 {
            "completed"
        } else if self.cancelled > 0 && self.failed == 0 {
            "cancelled"
        } else if self.failed > 0 {
            "failed"
        } else {
            "running"
        }
    }
}

struct ActiveBatch {
    remaining: u32,
    created: Instant,
}

struct GuardInner {
    root: Option<PathBuf>,
    data: PersistedGuard,
    loaded: bool,
    /// True when an existing guard file could not be opened/parsed; direct API
    /// calls fail closed until the user saves a valid setting.
    corrupted: bool,
    active_batches: HashMap<String, ActiveBatch>,
    rejected_batches: VecDeque<String>,
    job_tallies: HashMap<String, JobTally>,
}

impl GuardInner {
    fn active_job_ids(&self) -> HashSet<String> {
        self.job_tallies
            .iter()
            .filter(|(_, tally)| tally.in_flight())
            .map(|(id, _)| id.clone())
            .collect()
    }
}

#[derive(Clone)]
pub struct ApiGuardState(Arc<Mutex<GuardInner>>);

impl Default for ApiGuardState {
    fn default() -> Self {
        Self::new_with_root(None)
    }
}

impl ApiGuardState {
    fn new_with_root(root: Option<PathBuf>) -> Self {
        Self(Arc::new(Mutex::new(GuardInner {
            root,
            data: PersistedGuard::fresh(local_day_key()),
            loaded: false,
            corrupted: false,
            active_batches: HashMap::new(),
            rejected_batches: VecDeque::new(),
            job_tallies: HashMap::new(),
        })))
    }

    #[cfg(test)]
    pub(crate) fn for_test(root: PathBuf) -> Self {
        Self::new_with_root(Some(root))
    }

    pub fn initialize(&self, app: &AppHandle) {
        let root = app.path().app_local_data_dir().ok();
        let mut inner = self.0.lock().unwrap();
        if let Some(dir) = root {
            inner.root = Some(dir);
        }
        let today = local_day_key();
        reload_from_disk(&mut inner, &today);
    }

    fn sync_loaded<'a>(
        &'a self,
        app: Option<&AppHandle>,
        today: &str,
    ) -> std::sync::MutexGuard<'a, GuardInner> {
        let mut inner = self.0.lock().unwrap();
        if inner.root.is_none() {
            if let Some(app) = app {
                inner.root = app.path().app_local_data_dir().ok();
            }
        }
        // Re-read the small guard file on access so another instance's usage or
        // emergency stop is immediately respected.
        reload_from_disk(&mut inner, today);
        inner
    }

    pub fn status(&self, app: Option<&AppHandle>) -> CmdResult<ApiGuardStatus> {
        self.status_at(app, &local_day_key())
    }

    fn status_at(&self, app: Option<&AppHandle>, today: &str) -> CmdResult<ApiGuardStatus> {
        let inner = self.sync_loaded(app, today);
        if inner.corrupted {
            return Err(corrupted_error());
        }
        Ok(inner.data.snapshot())
    }

    pub fn check_emergency_stopped(&self, app: Option<&AppHandle>) -> CmdResult<()> {
        let inner = self.sync_loaded(app, &local_day_key());
        if inner.corrupted {
            return Err(corrupted_error());
        }
        if inner.data.emergency_stopped {
            return Err(emergency_stopped_error());
        }
        Ok(())
    }

    pub fn set_daily_limit(
        &self,
        app: Option<&AppHandle>,
        daily_limit: Option<u32>,
    ) -> CmdResult<ApiGuardStatus> {
        validate_daily_limit(daily_limit)?;
        let snapshot = {
            let mut inner = self.sync_loaded(app, &local_day_key());
            let mut next = inner.data.clone();
            next.daily_limit = daily_limit;
            save_data(inner.root.as_deref(), &next).map_err(|_| storage_error())?;
            inner.data = next;
            inner.corrupted = false;
            inner.active_batches.clear();
            inner.rejected_batches.clear();
            inner.data.snapshot()
        };
        emit_update(app, &snapshot);
        Ok(snapshot)
    }

    pub fn accept_consent(
        &self,
        app: Option<&AppHandle>,
        daily_limit: Option<u32>,
    ) -> CmdResult<ApiGuardStatus> {
        validate_daily_limit(daily_limit)?;
        let snapshot = {
            let mut inner = self.sync_loaded(app, &local_day_key());
            let mut next = inner.data.clone();
            next.consent_accepted = true;
            next.daily_limit = daily_limit;
            save_data(inner.root.as_deref(), &next).map_err(|_| storage_error())?;
            inner.data = next;
            inner.corrupted = false;
            inner.active_batches.clear();
            inner.rejected_batches.clear();
            inner.data.snapshot()
        };
        emit_update(app, &snapshot);
        Ok(snapshot)
    }

    pub fn set_emergency_stop(
        &self,
        app: Option<&AppHandle>,
        api_state: Option<&ApiState>,
        stopped: bool,
    ) -> CmdResult<ApiGuardStatus> {
        if stopped {
            // Emergency stop must immediately halt active and new in-process
            // requests even if disk persistence fails.
            let (snapshot, save_res) = {
                let mut inner = self.sync_loaded(app, &local_day_key());
                inner.data.emergency_stopped = true;
                inner.active_batches.clear();
                inner.rejected_batches.clear();
                let res = save_data(inner.root.as_deref(), &inner.data);
                if res.is_ok() {
                    inner.corrupted = false;
                }
                (inner.data.snapshot(), res)
            };
            if let Some(state) = api_state {
                state.cancel_all();
            }
            emit_update(app, &snapshot);
            save_res.map_err(|_| storage_error())?;
            return Ok(snapshot);
        }

        // Resuming relaxes protection: persist first before updating memory.
        let snapshot = {
            let mut inner = self.sync_loaded(app, &local_day_key());
            let mut next = inner.data.clone();
            next.emergency_stopped = false;
            save_data(inner.root.as_deref(), &next).map_err(|_| storage_error())?;
            inner.data = next;
            inner.corrupted = false;
            inner.data.snapshot()
        };
        emit_update(app, &snapshot);
        Ok(snapshot)
    }

    pub(crate) fn reserve_attempt(
        &self,
        app: Option<&AppHandle>,
        provider: Provider,
        model: &str,
        task_label: Option<&str>,
        job_id: Option<&str>,
        batch_size: Option<u32>,
    ) -> CmdResult<String> {
        self.reserve_attempt_at(
            app,
            provider,
            model,
            task_label,
            job_id,
            batch_size,
            &local_day_key(),
            now_ms(),
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn reserve_attempt_at(
        &self,
        app: Option<&AppHandle>,
        provider: Provider,
        model: &str,
        task_label: Option<&str>,
        job_id: Option<&str>,
        batch_size: Option<u32>,
        today: &str,
        timestamp_ms: u64,
    ) -> CmdResult<String> {
        let now = Instant::now();
        let batch = batch_size.unwrap_or(1).clamp(1, 4);
        let entry_id = job_id
            .filter(|id| !id.is_empty())
            .map(ToString::to_string)
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        let task = sanitize_task(task_label).to_string();
        let provider_name = provider.name().to_string();

        let snapshot = {
            let mut inner = self.sync_loaded(app, today);
            if inner.corrupted {
                return Err(corrupted_error());
            }
            if inner.data.emergency_stopped {
                return Err(emergency_stopped_error());
            }

            // Expire stale batch reservations from cancelled or dropped callers.
            inner
                .active_batches
                .retain(|_, b| now.duration_since(b.created) <= BATCH_TTL && b.remaining > 0);

            // Compute next state on a clone first so disk write errors roll back cleanly.
            let mut next = inner.data.clone();
            let mut batch_update: Option<(String, Option<ActiveBatch>)> = None;

            if let Some(limit) = next.daily_limit {
                if let Some(jid) = job_id.filter(|id| !id.is_empty()) {
                    if inner.rejected_batches.iter().any(|x| x == jid) {
                        return Err(daily_limit_error());
                    }
                    if let Some(existing) = inner.active_batches.get(jid) {
                        let rem = existing.remaining.saturating_sub(1);
                        batch_update = Some((
                            jid.to_string(),
                            (rem > 0).then_some(ActiveBatch {
                                remaining: rem,
                                created: existing.created,
                            }),
                        ));
                        next.used_today = next.used_today.saturating_add(1);
                    } else {
                        let reserved_other: u32 = inner
                            .active_batches
                            .values()
                            .map(|b| b.remaining)
                            .fold(0u32, u32::saturating_add);
                        let effective = next.used_today.saturating_add(reserved_other);
                        if effective.saturating_add(batch) > limit {
                            if batch > 1 {
                                remember_rejected(&mut inner.rejected_batches, jid.to_string());
                            }
                            return Err(daily_limit_error());
                        }
                        if batch > 1 {
                            batch_update = Some((
                                jid.to_string(),
                                Some(ActiveBatch {
                                    remaining: batch - 1,
                                    created: now,
                                }),
                            ));
                        }
                        next.used_today = next.used_today.saturating_add(1);
                    }
                } else {
                    let reserved_other: u32 = inner
                        .active_batches
                        .values()
                        .map(|b| b.remaining)
                        .fold(0u32, u32::saturating_add);
                    let effective = next.used_today.saturating_add(reserved_other);
                    if effective >= limit {
                        return Err(daily_limit_error());
                    }
                    next.used_today = next.used_today.saturating_add(1);
                }
            } else {
                next.used_today = next.used_today.saturating_add(1);
            }

            if let Some(pos) = next.recent.iter().position(|e| e.id == entry_id) {
                let mut entry = next.recent.remove(pos);
                entry.attempts = entry.attempts.saturating_add(1);
                entry.timestamp_ms = timestamp_ms;
                entry.status = "running".to_string();
                next.recent.insert(0, entry);
            } else {
                next.recent.insert(
                    0,
                    ApiGuardLogEntry {
                        id: entry_id.clone(),
                        timestamp_ms,
                        task,
                        provider: provider_name,
                        model: model.to_string(),
                        attempts: 1,
                        status: "running".to_string(),
                    },
                );
                next.recent.truncate(MAX_RECENT_LOGS);
            }

            // Persist before allowing any network request when a limit is active
            // or storage is available; fail closed if persistence fails.
            save_data(inner.root.as_deref(), &next).map_err(|_| storage_error())?;

            inner.data = next;
            if let Some((jid, next_batch)) = batch_update {
                if let Some(b) = next_batch {
                    inner.active_batches.insert(jid, b);
                } else {
                    inner.active_batches.remove(&jid);
                }
            }
            if inner.job_tallies.len() >= 128 {
                let keep: HashSet<String> =
                    inner.data.recent.iter().map(|e| e.id.clone()).collect();
                inner.job_tallies.retain(|k, _| keep.contains(k));
            }
            let tally = inner.job_tallies.entry(entry_id.clone()).or_default();
            tally.dispatched = tally.dispatched.saturating_add(1);

            inner.data.snapshot()
        };

        emit_update(app, &snapshot);
        Ok(entry_id)
    }

    pub(crate) fn finish_attempt(
        &self,
        app: Option<&AppHandle>,
        entry_id: &str,
        outcome: AttemptOutcome,
    ) {
        let snapshot = {
            let mut inner = self.sync_loaded(app, &local_day_key());
            let status = {
                let tally = inner.job_tallies.entry(entry_id.to_string()).or_default();
                match outcome {
                    AttemptOutcome::Completed => {
                        tally.completed = tally.completed.saturating_add(1)
                    }
                    AttemptOutcome::Failed => tally.failed = tally.failed.saturating_add(1),
                    AttemptOutcome::Cancelled => {
                        tally.cancelled = tally.cancelled.saturating_add(1)
                    }
                }
                tally.status().to_string()
            };
            if let Some(entry) = inner.data.recent.iter_mut().find(|e| e.id == entry_id) {
                entry.status = status;
                let _ = save_data(inner.root.as_deref(), &inner.data);
            }
            inner.data.snapshot()
        };
        emit_update(app, &snapshot);
    }
}

pub fn sanitize_task(label: Option<&str>) -> &'static str {
    match label {
        Some("generate") => "generate",
        Some("inpaint") => "inpaint",
        Some("control") => "control",
        Some("transform") => "transform",
        Some("entourage") => "entourage",
        Some("describe") => "describe",
        Some("layers") => "layers",
        Some("scene3d") => "scene3d",
        Some("upscale") => "upscale",
        Some("enhance") => "enhance",
        Some("text") => "text",
        Some("image") => "image",
        _ => "api",
    }
}

fn validate_daily_limit(daily_limit: Option<u32>) -> CmdResult<()> {
    if let Some(limit) = daily_limit {
        if limit == 0 || limit > MAX_DAILY_LIMIT {
            return Err(CmdError::new(
                "bad_request",
                "일일 요청 한도는 1~10,000회 사이이거나 제한 없음이어야 합니다.",
            ));
        }
    }
    Ok(())
}

fn emergency_stopped_error() -> CmdError {
    CmdError::new(
        "api_emergency_stopped",
        "직접 API 요청이 긴급 중지되어 있습니다. 설정의 API 사용 보호에서 해제한 뒤 다시 시도하세요.",
    )
}

fn daily_limit_error() -> CmdError {
    CmdError::new(
        "daily_limit_reached",
        "오늘 설정한 일일 API 요청 한도에 도달했습니다. 설정의 API 사용 보호에서 한도를 조정하세요.",
    )
}

fn corrupted_error() -> CmdError {
    CmdError::new(
        "api_guard_corrupted",
        "API 사용 보호 상태 파일을 읽을 수 없어 직접 API 요청을 일시 차단했습니다. 설정에서 한도나 긴급 중지를 다시 저장하면 복구됩니다.",
    )
}

fn storage_error() -> CmdError {
    CmdError::new(
        "io",
        "API 사용 보호 설정을 저장하지 못했습니다. 디스크 공간과 앱 저장소 권한을 확인하세요.",
    )
}

fn remember_rejected(list: &mut VecDeque<String>, id: String) {
    if !list.contains(&id) {
        if list.len() >= 128 {
            list.pop_front();
        }
        list.push_back(id);
    }
}

fn state_path(root: &Path) -> PathBuf {
    root.join(STATE_FILE)
}

fn ensure_dir(root: &Path) -> io::Result<()> {
    match fs::create_dir_all(root) {
        Ok(()) => {}
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
        Err(e) => return Err(e),
    }
    let _dir = open_checked(root, true)?;
    Ok(())
}

fn reload_from_disk(inner: &mut GuardInner, today: &str) {
    let was_loaded = inner.loaded;
    inner.loaded = true;
    let Some(root) = inner.root.as_deref() else {
        if !was_loaded {
            inner.data = PersistedGuard::fresh(today.to_string());
        } else if inner.data.day_key != today {
            inner.data.day_key = today.to_string();
            inner.data.used_today = 0;
            inner.active_batches.clear();
            inner.rejected_batches.clear();
        }
        return;
    };
    let path = state_path(root);
    let file = match open_checked(&path, false) {
        Ok(file) => file,
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            inner.corrupted = false;
            if !was_loaded {
                inner.data = PersistedGuard::fresh(today.to_string());
            } else if inner.data.day_key != today {
                inner.data.day_key = today.to_string();
                inner.data.used_today = 0;
                inner.active_batches.clear();
                inner.rejected_batches.clear();
            }
            return;
        }
        Err(_) => {
            inner.corrupted = true;
            return;
        }
    };
    let mut raw = Vec::new();
    if file
        .take(MAX_STATE_BYTES + 1)
        .read_to_end(&mut raw)
        .is_err()
        || raw.is_empty()
        || raw.len() as u64 > MAX_STATE_BYTES
    {
        inner.corrupted = true;
        return;
    }
    match serde_json::from_slice::<PersistedGuard>(&raw) {
        Ok(mut parsed) => {
            let active_ids = inner.active_job_ids();
            let rolled_over = parsed.day_key != today;
            let had_stale_running = parsed
                .recent
                .iter()
                .any(|e| e.status == "running" && !active_ids.contains(&e.id));
            // Keep an in-process emergency stop latched even if an earlier disk
            // write had failed before another process updated the file.
            if was_loaded && inner.data.emergency_stopped && inner.corrupted {
                parsed.emergency_stopped = true;
            }
            parsed.sanitize(today, &active_ids);
            inner.corrupted = false;
            inner.data = parsed;
            if rolled_over {
                inner.active_batches.clear();
                inner.rejected_batches.clear();
            }
            if rolled_over || had_stale_running {
                let _ = save_data(Some(root), &inner.data);
            }
        }
        Err(_) => {
            inner.corrupted = true;
        }
    }
}

fn save_data(root: Option<&Path>, data: &PersistedGuard) -> io::Result<()> {
    let root = root.ok_or_else(|| io::Error::other("missing api guard storage root"))?;
    ensure_dir(root)?;
    let _dir = open_checked(root, true)?;
    let bytes = serde_json::to_vec(data).map_err(|_| io::ErrorKind::InvalidData)?;
    atomic_write(&state_path(root), &bytes)
}

fn emit_update(app: Option<&AppHandle>, snapshot: &ApiGuardStatus) {
    if let Some(app) = app {
        let _ = app.emit(UPDATE_EVENT, snapshot);
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

#[cfg(windows)]
pub(crate) fn local_day_key() -> String {
    #[repr(C)]
    #[derive(Default)]
    struct SystemTimeWin {
        year: u16,
        month: u16,
        day_of_week: u16,
        day: u16,
        hour: u16,
        minute: u16,
        second: u16,
        milliseconds: u16,
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetLocalTime(lp_system_time: *mut SystemTimeWin);
    }
    let mut st = SystemTimeWin::default();
    // SAFETY: GetLocalTime writes into a valid mutable SYSTEMTIME pointer.
    unsafe { GetLocalTime(&mut st) };
    format!("{:04}-{:02}-{:02}", st.year, st.month, st.day)
}

#[cfg(not(windows))]
pub(crate) fn local_day_key() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64;
    let z = secs.div_euclid(86_400) + 719_468;
    let era = z.div_euclid(146_097);
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + i64::from(m <= 2);
    format!("{year:04}-{m:02}-{d:02}")
}

#[tauri::command]
pub fn api_guard_status(
    app: AppHandle,
    state: State<'_, ApiGuardState>,
) -> CmdResult<ApiGuardStatus> {
    state.status(Some(&app))
}

#[tauri::command]
pub fn api_guard_set_daily_limit(
    app: AppHandle,
    state: State<'_, ApiGuardState>,
    daily_limit: Option<u32>,
) -> CmdResult<ApiGuardStatus> {
    state.set_daily_limit(Some(&app), daily_limit)
}

#[tauri::command]
pub fn api_guard_accept_consent(
    app: AppHandle,
    state: State<'_, ApiGuardState>,
    daily_limit: Option<u32>,
) -> CmdResult<ApiGuardStatus> {
    state.accept_consent(Some(&app), daily_limit)
}

#[tauri::command]
pub fn api_guard_set_emergency_stop(
    app: AppHandle,
    guard: State<'_, ApiGuardState>,
    api_state: State<'_, ApiState>,
    stopped: bool,
) -> CmdResult<ApiGuardStatus> {
    guard.set_emergency_stop(Some(&app), Some(&api_state), stopped)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("archimaker-guard-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn code(err: CmdError) -> String {
        serde_json::to_value(err).unwrap()["code"]
            .as_str()
            .unwrap()
            .to_string()
    }

    #[test]
    fn enforces_daily_limit_and_persists_across_restarts() {
        let dir = temp_root();
        let today = local_day_key();
        let guard = ApiGuardState::for_test(dir.clone());
        let initial = guard.status_at(None, &today).unwrap();
        assert_eq!(initial.daily_limit, Some(DEFAULT_DAILY_LIMIT));
        assert_eq!(initial.used_today, 0);
        assert!(!initial.emergency_stopped);
        assert!(!initial.consent_accepted);

        guard.accept_consent(None, Some(2)).unwrap();
        let e1 = guard
            .reserve_attempt_at(
                None,
                Provider::Gemini,
                "gemini-nano-banana-3",
                Some("generate"),
                None,
                None,
                &today,
                1000,
            )
            .unwrap();
        guard.finish_attempt(None, &e1, AttemptOutcome::Completed);
        let e2 = guard
            .reserve_attempt_at(
                None,
                Provider::OpenAi,
                "gpt-image-2.6-sunburst",
                Some("inpaint"),
                None,
                None,
                &today,
                2000,
            )
            .unwrap();
        guard.finish_attempt(None, &e2, AttemptOutcome::Cancelled);

        let err = guard
            .reserve_attempt_at(
                None,
                Provider::Gemini,
                "gemini-nano-banana-3",
                Some("generate"),
                None,
                None,
                &today,
                3000,
            )
            .unwrap_err();
        assert_eq!(code(err), "daily_limit_reached");

        // Reloading from disk keeps count, limit, consent and recent entries.
        let reloaded = ApiGuardState::for_test(dir.clone());
        let st = reloaded.status_at(None, &today).unwrap();
        assert_eq!(st.used_today, 2);
        assert_eq!(st.daily_limit, Some(2));
        assert!(st.consent_accepted);
        assert_eq!(st.recent.len(), 2);
        assert_eq!(st.recent[0].status, "cancelled");
        assert_eq!(st.recent[1].status, "completed");

        // Next local day resets used_today while keeping limit and consent.
        let next_day = reloaded.status_at(None, "2099-01-01").unwrap();
        assert_eq!(next_day.used_today, 0);
        assert_eq!(next_day.daily_limit, Some(2));
        assert!(next_day.consent_accepted);

        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn reserves_batches_atomically_and_tracks_completion_until_all_finish() {
        let dir = temp_root();
        let today = local_day_key();
        let guard = ApiGuardState::for_test(dir.clone());
        guard.set_daily_limit(None, Some(5)).unwrap();
        guard
            .reserve_attempt_at(
                None,
                Provider::Gemini,
                "m",
                Some("generate"),
                None,
                None,
                &today,
                100,
            )
            .unwrap();
        guard
            .reserve_attempt_at(
                None,
                Provider::Gemini,
                "m",
                Some("generate"),
                None,
                None,
                &today,
                200,
            )
            .unwrap();

        // Remaining is 3; a 4-image batch must reject all 4 attempts cleanly.
        for _ in 0..4 {
            let err = guard
                .reserve_attempt_at(
                    None,
                    Provider::Gemini,
                    "m",
                    Some("generate"),
                    Some("batch-4"),
                    Some(4),
                    &today,
                    300,
                )
                .unwrap_err();
            assert_eq!(code(err), "daily_limit_reached");
        }
        assert_eq!(guard.status_at(None, &today).unwrap().used_today, 2);

        // A 2-image batch fits, and a competing 2-image batch before batch-2 finishes is rejected.
        let id = guard
            .reserve_attempt_at(
                None,
                Provider::Gemini,
                "m",
                Some("generate"),
                Some("batch-2a"),
                Some(2),
                &today,
                400,
            )
            .unwrap();
        assert_eq!(id, "batch-2a");
        let competing = guard
            .reserve_attempt_at(
                None,
                Provider::Gemini,
                "m",
                Some("generate"),
                Some("batch-2b"),
                Some(2),
                &today,
                410,
            )
            .unwrap_err();
        assert_eq!(code(competing), "daily_limit_reached");

        // Second request of batch-2a claims its reserved slot; stays "running" until both settle.
        guard
            .reserve_attempt_at(
                None,
                Provider::Gemini,
                "m",
                Some("generate"),
                Some("batch-2a"),
                Some(2),
                &today,
                420,
            )
            .unwrap();
        guard.finish_attempt(None, "batch-2a", AttemptOutcome::Completed);
        assert_eq!(
            guard.status_at(None, &today).unwrap().recent[0].status,
            "running"
        );
        guard.finish_attempt(None, "batch-2a", AttemptOutcome::Failed);
        let st = guard.status_at(None, &today).unwrap();
        assert_eq!(st.used_today, 4);
        assert_eq!(st.recent[0].id, "batch-2a");
        assert_eq!(st.recent[0].attempts, 2);
        assert_eq!(st.recent[0].status, "partial");

        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn emergency_stop_persists_cancels_active_and_syncs_across_instances() {
        let dir = temp_root();
        let today = local_day_key();
        let instance_a = ApiGuardState::for_test(dir.clone());
        let instance_b = ApiGuardState::for_test(dir.clone());
        let api_state = ApiState::default();
        let active = api_state.start(Provider::OpenAi, "inflight-1").unwrap();

        instance_a.set_daily_limit(None, None).unwrap();
        let st = instance_a
            .set_emergency_stop(None, Some(&api_state), true)
            .unwrap();
        assert!(st.emergency_stopped);
        assert!(active.cancel.check().is_err());

        // Second instance immediately sees emergency stop on disk.
        let err = instance_b
            .reserve_attempt_at(
                None,
                Provider::OpenAi,
                "gpt-6.1-terra",
                Some("describe"),
                None,
                None,
                &today,
                500,
            )
            .unwrap_err();
        assert_eq!(code(err), "api_emergency_stopped");

        // Turning off emergency stop re-enables requests.
        instance_b.set_emergency_stop(None, None, false).unwrap();
        assert!(instance_a
            .reserve_attempt_at(
                None,
                Provider::OpenAi,
                "gpt-6.1-terra",
                Some("describe"),
                None,
                None,
                &today,
                600,
            )
            .is_ok());
        assert_eq!(instance_b.status_at(None, &today).unwrap().used_today, 1);

        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn fails_closed_on_corrupted_state_and_storage_errors_and_clears_stale_running() {
        let dir = temp_root();
        let today = local_day_key();
        fs::write(state_path(&dir), b"{corrupt json").unwrap();
        let guard = ApiGuardState::for_test(dir.clone());
        assert_eq!(
            code(guard.status_at(None, &today).unwrap_err()),
            "api_guard_corrupted"
        );
        assert_eq!(
            code(
                guard
                    .reserve_attempt_at(
                        None,
                        Provider::Gemini,
                        "m",
                        Some("generate"),
                        None,
                        None,
                        &today,
                        1000,
                    )
                    .unwrap_err()
            ),
            "api_guard_corrupted"
        );

        // Saving a valid setting recovers cleanly.
        guard.set_daily_limit(None, Some(100)).unwrap();
        let st = guard.status_at(None, &today).unwrap();
        assert_eq!(st.daily_limit, Some(100));

        // A "running" entry left on disk from an earlier session becomes "cancelled" on reload.
        guard
            .reserve_attempt_at(
                None,
                Provider::Gemini,
                "m",
                Some("generate"),
                Some("crashed-job"),
                None,
                &today,
                1200,
            )
            .unwrap();
        let restarted = ApiGuardState::for_test(dir.clone());
        let after = restarted.status_at(None, &today).unwrap();
        assert_eq!(after.recent[0].status, "cancelled");

        // Without a writable storage root, reserve fails closed and emergency stop still cancels.
        let unbacked = ApiGuardState::default();
        let api_state = ApiState::default();
        let active = api_state.start(Provider::Gemini, "req-unbacked").unwrap();
        assert_eq!(
            code(
                unbacked
                    .reserve_attempt_at(
                        None,
                        Provider::Gemini,
                        "m",
                        Some("generate"),
                        None,
                        None,
                        &today,
                        1300,
                    )
                    .unwrap_err()
            ),
            "io"
        );
        assert!(unbacked
            .set_emergency_stop(None, Some(&api_state), true)
            .is_err());
        assert!(active.cancel.check().is_err());

        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn validates_limits_bounds_recent_to_twenty_and_sanitizes_task_labels() {
        let dir = temp_root();
        let today = local_day_key();
        let guard = ApiGuardState::for_test(dir.clone());
        assert!(guard.set_daily_limit(None, Some(0)).is_err());
        assert!(guard
            .set_daily_limit(None, Some(MAX_DAILY_LIMIT + 1))
            .is_err());
        guard.set_daily_limit(None, None).unwrap();

        for i in 0..25u64 {
            let id = guard
                .reserve_attempt_at(
                    None,
                    Provider::Gemini,
                    "gemini-4-hydrogen",
                    Some("secret-user-prompt"),
                    None,
                    None,
                    &today,
                    1000 + i,
                )
                .unwrap();
            guard.finish_attempt(None, &id, AttemptOutcome::Completed);
        }
        let st = guard.status_at(None, &today).unwrap();
        assert_eq!(st.recent.len(), MAX_RECENT_LOGS);
        assert!(st.recent.iter().all(|e| e.task == "api"));
        let disk = fs::read_to_string(state_path(&dir)).unwrap();
        assert!(!disk.contains("secret-user-prompt"));

        fs::remove_dir_all(dir).unwrap();
    }
}
