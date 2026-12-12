use crate::error::{CmdError, CmdResult};
use std::env;
use std::io::{ErrorKind, Read};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use tauri::Manager;

static APP_DIR: OnceLock<PathBuf> = OnceLock::new();

pub fn initialize(app: &tauri::AppHandle) -> tauri::Result<()> {
    let path = app.path().app_local_data_dir()?;
    let _ = APP_DIR.set(path);
    Ok(())
}

fn grant_path(kind: &str) -> CmdResult<(std::fs::File, PathBuf)> {
    let file = match kind {
        "codex" => "selected-codex.json",
        "agy" => "selected-agy.json",
        _ => return Err(CmdError::new("invalid_cli_path", "알 수 없는 CLI입니다.")),
    };
    let dir = APP_DIR
        .get()
        .filter(|p| p.is_absolute())
        .ok_or_else(|| CmdError::new("io", "설정 폴더를 찾을 수 없습니다."))?;
    match std::fs::create_dir(dir) {
        Ok(()) => (),
        Err(e) if e.kind() == ErrorKind::AlreadyExists => (),
        Err(_) => return Err(CmdError::new("io", "설정 폴더를 열지 못했습니다.")),
    }
    let guard = crate::local_files::open_checked(dir, true)
        .map_err(|_| CmdError::new("io", "설정 폴더를 열지 못했습니다."))?;
    Ok((guard, dir.join(file)))
}

pub fn record_selection(kind: &str, selected: &Path) -> CmdResult<()> {
    let canonical = validate(selected)?;
    let (_guard, path) = grant_path(kind)?;
    let data = serde_json::to_vec(&(selected, canonical))
        .map_err(|_| CmdError::new("io", "실행 파일 경로를 저장할 수 없습니다."))?;
    crate::files::atomic_write(&path, &data)
        .map_err(|_| CmdError::new("io", "실행 파일 경로를 저장할 수 없습니다."))
}

fn selected_path(kind: &str, custom: &Path) -> CmdResult<PathBuf> {
    let (_guard, path) = grant_path(kind)?;
    read_selection(&path, custom)
}

fn read_selection(path: &Path, custom: &Path) -> CmdResult<PathBuf> {
    let denied = || {
        CmdError::new(
            "invalid_cli_path",
            "설정의 파일 선택 창에서 이 CLI를 선택하세요.",
        )
    };
    let file = crate::local_files::open_checked(path, false).map_err(|_| denied())?;
    let mut data = Vec::new();
    file.take(256 * 1024)
        .read_to_end(&mut data)
        .map_err(|_| denied())?;
    let (picked, canonical): (PathBuf, PathBuf) =
        serde_json::from_slice(&data).map_err(|_| denied())?;
    // Compare the renderer's string before touching its path (including UNC paths).
    if custom != picked && custom != canonical {
        return Err(denied());
    }
    if validate(&picked)? != canonical {
        return Err(denied());
    }
    Ok(canonical)
}

fn executable(path: &Path) -> Option<PathBuf> {
    if !path.is_absolute() || !path.is_file() {
        return None;
    }
    let path = path.canonicalize().ok()?;
    #[cfg(windows)]
    if !path.extension()?.eq_ignore_ascii_case("exe") {
        return None;
    }
    Some(path)
}

pub fn validate(path: &Path) -> CmdResult<PathBuf> {
    executable(path).ok_or_else(|| {
        CmdError::new(
            "invalid_cli_path",
            "설치된 CLI 실행 파일의 절대 경로를 선택하세요.",
        )
    })
}

#[cfg(windows)]
fn npm_binary(prefix: &Path) -> Option<PathBuf> {
    if !prefix.is_absolute() {
        return None;
    }
    #[cfg(target_arch = "aarch64")]
    let arches = [("arm64", "aarch64"), ("x64", "x86_64")];
    #[cfg(not(target_arch = "aarch64"))]
    let arches = [("x64", "x86_64"), ("arm64", "aarch64")];
    let modules = prefix.join("node_modules");
    let package = modules.join("@openai/codex");
    let mut dependency_dirs = vec![package.join("node_modules"), modules];
    // In pnpm's virtual store the platform package is a sibling of the
    // resolved scoped package, and may not be hoisted to the global prefix.
    if let Ok(actual) = package.canonicalize() {
        if let Some(dir) = actual.ancestors().nth(2) {
            dependency_dirs.push(dir.to_owned());
        }
    }
    for (npm_arch, rust_arch) in arches {
        let target = format!("vendor/{rust_arch}-pc-windows-msvc");
        for dir in &dependency_dirs {
            let native = dir
                .join(format!("@openai/codex-win32-{npm_arch}"))
                .join(&target);
            for rel in ["bin/codex.exe", "codex/codex.exe"] {
                if let Some(path) = executable(&native.join(rel)) {
                    return Some(path);
                }
            }
        }
        if let Some(path) = executable(&package.join(target).join("codex/codex.exe")) {
            return Some(path);
        }
    }
    None
}

#[cfg(windows)]
fn child_folders(root: &Path) -> impl Iterator<Item = PathBuf> {
    let mut dirs: Vec<_> = std::fs::read_dir(root)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
        .map(|entry| entry.path())
        .collect();
    dirs.sort_by_cached_key(|dir| {
        std::cmp::Reverse(std::fs::metadata(dir).and_then(|meta| meta.modified()).ok())
    });
    dirs.into_iter()
}

pub fn find(kind: &str, custom: Option<&str>) -> CmdResult<Option<PathBuf>> {
    let override_var = match kind {
        "codex" => "ARCHIMAKER_CODEX",
        "agy" => "ARCHIMAKER_AGY",
        _ => return Err(CmdError::new("bad_request", "알 수 없는 CLI입니다.")),
    };
    if let Some(path) = custom.filter(|s| !s.trim().is_empty()) {
        return selected_path(kind, Path::new(path)).map(Some);
    }
    if let Some(path) = env::var_os(override_var).filter(|s| !s.is_empty()) {
        return validate(Path::new(&path)).map(Some);
    }
    let name = if cfg!(windows) {
        format!("{kind}.exe")
    } else {
        kind.to_owned()
    };
    let mut dirs: Vec<PathBuf> = env::var_os("PATH")
        .map(|p| env::split_paths(&p).filter(|d| d.is_absolute()).collect())
        .unwrap_or_default();
    #[cfg(windows)]
    {
        for (var, suffix) in [
            ("LOCALAPPDATA", "agy/bin"),
            ("APPDATA", "npm"),
            ("LOCALAPPDATA", "pnpm"),
            ("PNPM_HOME", ""),
            ("PNPM_HOME", "bin"),
            ("VOLTA_HOME", "bin"),
            ("LOCALAPPDATA", "Volta/bin"),
            ("SCOOP", "shims"),
            ("USERPROFILE", "scoop/shims"),
            ("NVM_SYMLINK", ""),
            ("npm_config_prefix", ""),
            ("LOCALAPPDATA", "Yarn/Data/global"),
            ("USERPROFILE", ".config/yarn/global"),
            ("USERPROFILE", ".yarn/bin"),
        ] {
            if let Some(path) = env::var_os(var) {
                dirs.push(PathBuf::from(path).join(suffix));
            }
        }
    }
    for dir in &dirs {
        if let Some(path) = executable(&dir.join(&name)) {
            return Ok(Some(path));
        }
        #[cfg(windows)]
        if kind == "codex" {
            if let Some(path) = npm_binary(dir) {
                return Ok(Some(path));
            }
        }
    }
    #[cfg(windows)]
    if kind == "codex" {
        let mut version_roots = Vec::new();
        if let Some(local) = env::var_os("LOCALAPPDATA") {
            let local = PathBuf::from(local);
            if let Some(path) = child_folders(&local.join("OpenAI/Codex/bin"))
                .find_map(|d| executable(&d.join(&name)))
            {
                return Ok(Some(path));
            }
            version_roots.push(local.join("pnpm/global/v11"));
            version_roots.push(local.join("pnpm/global"));
        }
        if let Some(pnpm) = env::var_os("PNPM_HOME") {
            let root = PathBuf::from(pnpm).join("global");
            version_roots.push(root.join("v11"));
            version_roots.push(root);
        }
        if let Some(nvm) = env::var_os("NVM_HOME") {
            version_roots.push(PathBuf::from(nvm));
        }
        for root in version_roots {
            if let Some(path) = child_folders(&root).find_map(|dir| npm_binary(&dir)) {
                return Ok(Some(path));
            }
        }
    }
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn custom_executables_must_match_the_native_dialog_selection() {
        let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir(&dir).unwrap();
        let exe = std::env::current_exe().unwrap();
        let canonical = validate(&exe).unwrap();
        let grant = dir.join("selection.json");
        std::fs::write(&grant, serde_json::to_vec(&(&exe, &canonical)).unwrap()).unwrap();
        assert_eq!(read_selection(&grant, &exe).unwrap(), canonical);
        assert!(read_selection(&grant, Path::new(r"\\unselected-host\share\codex.exe")).is_err());
        std::fs::remove_file(grant).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }
    #[test]
    fn rejects_relative_and_missing_custom_executables() {
        assert!(find("agy", Some("agy.cmd")).is_err());
        assert!(find("other", None).is_err());
        assert!(find("codex", Some("missing.exe")).is_err());
    }
}
