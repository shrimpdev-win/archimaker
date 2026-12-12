//! Each run owns an exclusively created UUID directory under its provider's cache.
//! Parent directory handles protect input writes and delayed cleanup on Windows.
//! Old inputs left by an interrupted process are swept at startup and hourly.

use crate::error::{CmdError, CmdResult};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};
use tauri::{AppHandle, Manager};

pub const CODEX_ROOT: &str = "codex-work";
pub const AGY_ROOT: &str = "agy-work";

const RETRY_DELAYS: [Duration; 3] = [
    Duration::from_secs(1),
    Duration::from_secs(5),
    Duration::from_secs(30),
];

// Another ArchiMaker instance (e.g. the evaluation build) can share the app
// cache dir and be mid-run, so the sweep only takes dirs far older than any
// run can last (provider runs time out after 10 minutes).
const STALE_AFTER: Duration = Duration::from_secs(6 * 60 * 60);

pub struct RunDir {
    path: PathBuf,
    parents: [std::fs::File; 2],
    leaf: std::fs::File,
}

impl std::ops::Deref for RunDir {
    type Target = Path;
    fn deref(&self) -> &Path {
        &self.path
    }
}

impl AsRef<Path> for RunDir {
    fn as_ref(&self) -> &Path {
        &self.path
    }
}

pub async fn write_input(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use tokio::io::AsyncWriteExt;
    let mut file = tokio::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .await?;
    file.write_all(bytes).await?;
    file.flush().await
}

fn directory(path: &Path, exclusive: bool) -> std::io::Result<std::fs::File> {
    let builder = std::fs::DirBuilder::new();
    #[cfg(unix)]
    let mut builder = builder;
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    match builder.create(path) {
        Ok(()) => (),
        Err(e) if !exclusive && e.kind() == ErrorKind::AlreadyExists => (),
        Err(e) => return Err(e),
    }
    crate::local_files::open_checked(path, true)
}

fn create_run(cache: &Path, root: &str) -> std::io::Result<RunDir> {
    let cache_guard = directory(cache, false)?;
    let root = cache.join(root);
    let root_guard = directory(&root, false)?;
    let path = root.join(uuid::Uuid::new_v4().to_string());
    let leaf = directory(&path, true)?;
    Ok(RunDir {
        path,
        parents: [cache_guard, root_guard],
        leaf,
    })
}

pub fn run_dir(app: &AppHandle, root: &str, _request_id: &str) -> CmdResult<RunDir> {
    let cache = app
        .path()
        .app_cache_dir()
        .map_err(|_| CmdError::new("io", "앱 캐시 폴더를 찾을 수 없습니다."))?;
    create_run(&cache, root).map_err(|_| {
        CmdError::new(
            "io",
            "안전한 작업 폴더를 만들 수 없습니다. 디스크 공간과 권한을 확인하세요.",
        )
    })
}

pub async fn remove(run: RunDir, tag: &'static str) {
    let RunDir {
        path,
        parents,
        leaf,
    } = run;
    drop(leaf);
    if remove_once(&path).await {
        return;
    }
    tauri::async_runtime::spawn(async move {
        let _keep_parents = parents;
        for delay in RETRY_DELAYS {
            tokio::time::sleep(delay).await;
            if remove_once(&path).await {
                return;
            }
        }
        eprintln!("[{tag}] scratch cleanup deferred");
    });
}

async fn remove_once(path: &Path) -> bool {
    match tokio::fs::remove_dir_all(path).await {
        Ok(()) => true,
        Err(e) => e.kind() == ErrorKind::NotFound,
    }
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct SweepReport {
    pub removed: usize,
    pub failed: usize,
    pub kept: usize,
}

// Same charset as the request ids codex.rs/agy.rs accept: a single plain path
// component, never "." or "..".
fn is_request_dir_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn last_touched(meta: &std::fs::Metadata) -> Option<SystemTime> {
    let modified = meta.modified().ok();
    let created = meta.created().ok();
    modified.max(created)
}

/// Removes request dirs directly under `root` that were last touched at least
/// `stale_after` before `now`. Files, links/junctions and unexpected names are
/// kept; nothing outside `root` is followed or removed.
pub fn sweep(root: &Path, now: SystemTime, stale_after: Duration) -> SweepReport {
    let mut report = SweepReport::default();
    match std::fs::symlink_metadata(root) {
        Ok(meta) if meta.is_dir() => {}
        Err(e) if e.kind() == ErrorKind::NotFound => return report,
        Ok(_) => {
            report.failed += 1;
            return report;
        }
        Err(_) => {
            report.failed += 1;
            return report;
        }
    }
    let entries = match std::fs::read_dir(root) {
        Ok(entries) => entries,
        Err(_) => {
            report.failed += 1;
            return report;
        }
    };
    for entry in entries {
        let entry = match entry {
            Ok(entry) => entry,
            Err(_) => {
                report.failed += 1;
                continue;
            }
        };
        let name = entry.file_name();
        // `is_dir` is false for symlinks and junctions on Windows.
        let plain_dir = entry.file_type().is_ok_and(|t| t.is_dir());
        if !plain_dir || !name.to_str().is_some_and(is_request_dir_name) {
            report.kept += 1;
            continue;
        }
        let stale = entry
            .metadata()
            .ok()
            .as_ref()
            .and_then(last_touched)
            .and_then(|t| now.duration_since(t).ok())
            .is_some_and(|age| age >= stale_after);
        if !stale {
            report.kept += 1;
            continue;
        }
        let path = root.join(&name);
        match std::fs::remove_dir_all(&path) {
            Ok(()) => report.removed += 1,
            Err(_) => {
                report.failed += 1;
            }
        }
    }
    report
}

/// Sweeps both scratch roots off the main thread.
pub fn sweep_on_startup(app: &AppHandle) {
    let Ok(cache) = app.path().app_cache_dir() else {
        return;
    };
    tauri::async_runtime::spawn(async move {
        loop {
            let cache = cache.clone();
            let _ = tauri::async_runtime::spawn_blocking(move || {
                let Ok(_cache_guard) = crate::local_files::open_checked(&cache, true) else {
                    return;
                };
                for name in [CODEX_ROOT, AGY_ROOT] {
                    let root = cache.join(name);
                    if let Ok(_guard) = crate::local_files::open_checked(&root, true) {
                        let report = sweep(&root, SystemTime::now(), STALE_AFTER);
                        if report.failed > 0 {
                            eprintln!("[scratch] cleanup deferred for {} entries", report.failed);
                        }
                    }
                }
            })
            .await;
            tokio::time::sleep(Duration::from_secs(60 * 60)).await;
        }
    });
}
#[cfg(test)]
mod tests {
    use super::*;

    struct Fixture {
        base: PathBuf,
    }

    impl Fixture {
        fn new() -> Self {
            let base =
                std::env::temp_dir().join(format!("archimaker-scratch-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(base.join("root")).unwrap();
            Self { base }
        }

        fn root(&self) -> PathBuf {
            self.base.join("root")
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            // This unique directory contains only what the test created;
            // remove_dir_all does not follow the junction inside it.
            std::fs::remove_dir_all(&self.base).unwrap();
        }
    }

    #[test]
    fn sweep_removes_only_stale_request_dirs() {
        let f = Fixture::new();
        let root = f.root();
        std::fs::create_dir_all(root.join("3f2c1a9e-77b0-4c2d")).unwrap();
        std::fs::write(root.join("3f2c1a9e-77b0-4c2d/input-0.png"), b"x").unwrap();
        std::fs::create_dir_all(root.join("empty_left_over")).unwrap();
        std::fs::create_dir_all(root.join("not.a.request")).unwrap();
        std::fs::write(root.join("stray-file"), b"x").unwrap();
        let outside = f.base.join("outside");
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(outside.join("keep.txt"), b"keep").unwrap();
        #[cfg(windows)]
        {
            // A junction with a request-like name must not be followed.
            // mklink rejects forward slashes (TEMP may be set with them).
            let win = |p: PathBuf| p.display().to_string().replace('/', "\\");
            let status = std::process::Command::new("cmd")
                .arg("/C")
                .arg("mklink")
                .arg("/J")
                .arg(win(root.join("linked-request")))
                .arg(win(outside.clone()))
                .stdout(std::process::Stdio::null())
                .status()
                .unwrap();
            assert!(status.success());
        }

        // Fresh dirs may belong to a run in another instance.
        let fresh = sweep(&root, SystemTime::now(), STALE_AFTER);
        assert_eq!(fresh.removed, 0);
        assert_eq!(fresh.failed, 0);
        assert!(root.join("empty_left_over").is_dir());

        let later = SystemTime::now() + STALE_AFTER + Duration::from_secs(60);
        let stale = sweep(&root, later, STALE_AFTER);
        assert_eq!(stale.removed, 2);
        assert_eq!(stale.failed, 0);
        assert!(!root.join("3f2c1a9e-77b0-4c2d").exists());
        assert!(!root.join("empty_left_over").exists());
        assert!(root.join("not.a.request").is_dir());
        assert!(root.join("stray-file").is_file());
        assert_eq!(std::fs::read(outside.join("keep.txt")).unwrap(), b"keep");
    }

    #[test]
    fn sweep_of_a_missing_root_is_a_no_op() {
        let f = Fixture::new();
        let report = sweep(&f.base.join("missing"), SystemTime::now(), STALE_AFTER);
        assert_eq!(report, SweepReport::default());
    }

    #[tokio::test]
    async fn unique_workspaces_are_removed_independently() {
        let f = Fixture::new();
        let first = create_run(&f.base, CODEX_ROOT).unwrap();
        let second = create_run(&f.base, CODEX_ROOT).unwrap();
        assert_ne!(first.path, second.path);
        let old = first.path.clone();
        remove(first, "test").await;
        assert!(!old.exists());
        assert!(second.is_dir());
        remove(second, "test").await;
    }
}
