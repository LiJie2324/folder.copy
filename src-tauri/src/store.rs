//! 数据目录解析 + 忽略规则/profile 持久化。
//!
//! 移植自 main.js 的 resolveDataDir / isInsideTmpDir / getDataDirFromArgv /
//! readProfileData / writeProfileData 及相关 IPC 的实现细节。
//!
//! 注意：Tauri 的 Windows 产物是**真正的裸 exe**（不是 electron-builder 的
//! 7z SFX 自解压），所以不存在"双击后 cwd 变 %TEMP%"的陷阱。
//! 但保留 Temp 检测与多级回退，用于兼容从只读位置启动等边缘场景。

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use chrono::{SecondsFormat, Utc};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

pub const IGNORE_FILE_NAME: &str = ".folderdiffignore";
pub const USER_IGNORE_FILE: &str = "ignore-rules.txt";
pub const PROFILE_FILE: &str = "profiles.json";
pub const PROFILE_VERSION: i64 = 1;

/// 应用内置默认忽略规则（编译期嵌入，便携版裸 exe 也能读到）
pub const DEFAULT_RULES: &str =
    include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/../.folderdiffignore.default"));

// ---------------------------------------------------------------------------
// 数据目录
// ---------------------------------------------------------------------------

/// 检测路径是否在系统临时目录下（保留 Electron 版语义）
pub fn is_inside_tmp_dir(p: &Path) -> bool {
    let tmp = std::env::temp_dir();
    let abs = p.canonicalize().unwrap_or_else(|_| p.to_path_buf());
    let abs_tmp = tmp.canonicalize().unwrap_or(tmp);
    // 加上末尾分隔符再前缀比较，避免 "C:\Temp" 误吞 "C:\Temp2"
    let abs_tmp = abs_tmp.as_os_str().to_string_lossy().into_owned();
    let sep = std::path::MAIN_SEPARATOR;
    let abs_tmp = if abs_tmp.ends_with(sep) {
        abs_tmp
    } else {
        format!("{}{}", abs_tmp, sep)
    };
    let a = abs.as_os_str().to_string_lossy().into_owned();
    if cfg!(windows) {
        a.to_lowercase().starts_with(&abs_tmp.to_lowercase())
    } else {
        a.starts_with(&abs_tmp)
    }
}

/// 目录存在且可写（对应 JS 的 accessSync(dir, W_OK)，不隐式创建目录）
fn is_writable_dir(p: &Path) -> bool {
    if !p.is_dir() {
        return false;
    }
    let probe = p.join(".fd_write_probe");
    match fs::File::create(&probe) {
        Ok(_) => {
            let _ = fs::remove_file(&probe);
            true
        }
        Err(_) => false,
    }
}

/// 从命令行参数里提取 --userdata-dir=<path>（保留引号剥离逻辑）
pub fn get_data_dir_from_argv() -> Option<PathBuf> {
    for raw in std::env::args().skip(1) {
        if let Some(v) = raw.strip_prefix("--userdata-dir=") {
            let v = v.trim_matches(|c| c == '"' || c == '\'');
            if !v.is_empty() {
                return Some(PathBuf::from(v));
            }
        }
    }
    None
}

/// 解析数据目录 —— 所有持久化文件的统一根目录。
///
/// 优先级（与 Electron 版一致）：
///   1. 环境变量 FOLDER_DIFF_DATA_DIR
///   2. 命令行 --userdata-dir=<path>
///   3. process.cwd()
///   4. 可执行文件所在目录
///   5. app_data_dir（系统 userData）
fn resolve_data_dir(app: &AppHandle) -> PathBuf {
    let env_dir = std::env::var("FOLDER_DIFF_DATA_DIR")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from);
    let argv_dir = get_data_dir_from_argv();
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(Path::to_path_buf));

    let candidates: Vec<PathBuf> = [
        env_dir,
        argv_dir,
        std::env::current_dir().ok(),
        exe_dir,
        app.path().app_data_dir().ok(),
    ]
    .into_iter()
    .flatten()
    .collect();

    for dir in candidates {
        if is_inside_tmp_dir(&dir) {
            continue; // 避开 Temp 陷阱
        }
        if is_writable_dir(&dir) {
            return dir;
        }
    }
    // 最后兜底：系统 app 数据目录（绝对可写）
    app.path().app_data_dir().unwrap_or_else(|_| std::env::temp_dir())
}

/// Electron 版遗留的 userData 目录（应用名 "folder-diff"）。
/// Electron 默认：macOS `~/Library/Application Support/<name>`、
/// Windows `%APPDATA%\<name>`、Linux `~/.config/<name>`。
fn legacy_electron_user_data_dir() -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    let base = std::env::var("HOME")
        .ok()
        .map(|h| PathBuf::from(h).join("Library/Application Support"));
    #[cfg(all(unix, not(target_os = "macos")))]
    let base = std::env::var("HOME").ok().map(|h| PathBuf::from(h).join(".config"));
    #[cfg(windows)]
    let base = std::env::var("APPDATA").ok().map(PathBuf::from);
    #[cfg(not(any(unix, windows)))]
    let base: Option<PathBuf> = None;
    base.map(|b| b.join("folder-diff"))
}

/// 一次性迁移：把 Electron 版遗留的数据文件搬到新数据目录。
/// 仅当新位置**没有**对应文件时才复制，绝不覆盖用户新数据。
/// 迁移的文件：profiles.json（文件夹关系）、ignore-rules.txt（自定义忽略规则）。
pub fn migrate_legacy_data(app: &AppHandle) {
    let new_dir = resolve_data_dir(app);
    if fs::create_dir_all(&new_dir).is_err() {
        return;
    }
    let mut legacy_dirs: Vec<PathBuf> = Vec::new();
    if let Some(d) = legacy_electron_user_data_dir() {
        legacy_dirs.push(d);
    }

    for file in [PROFILE_FILE, USER_IGNORE_FILE] {
        let target = new_dir.join(file);
        if target.exists() {
            continue; // 新数据已存在，不覆盖
        }
        for src_dir in &legacy_dirs {
            let src = src_dir.join(file);
            if src.is_file() {
                let _ = fs::copy(&src, &target);
                break;
            }
        }
    }
}

// ---------------------------------------------------------------------------
// 忽略规则持久化
// ---------------------------------------------------------------------------

pub fn get_user_ignore_path(app: &AppHandle) -> PathBuf {
    resolve_data_dir(app).join(USER_IGNORE_FILE)
}

pub fn load_user_ignore(app: &AppHandle) -> Result<Option<String>, String> {
    let p = get_user_ignore_path(app);
    match fs::read_to_string(&p) {
        Ok(s) => Ok(Some(s)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("读取用户忽略规则失败: {}", e)),
    }
}

pub fn save_user_ignore(app: &AppHandle, content: &str) -> Result<String, String> {
    let p = get_user_ignore_path(app);
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("保存用户忽略规则失败: {}", e))?;
    }
    fs::write(&p, content).map_err(|e| format!("保存用户忽略规则失败: {}", e))?;
    Ok(p.to_string_lossy().into_owned())
}

pub fn load_ignore_from_folder(folder_path: &str) -> Result<Option<String>, String> {
    if folder_path.is_empty() {
        return Err("文件夹路径为空".to_string());
    }
    let ignore_file = Path::new(folder_path).join(IGNORE_FILE_NAME);
    match fs::metadata(&ignore_file) {
        Ok(md) if md.is_file() => fs::read_to_string(&ignore_file)
            .map(Some)
            .map_err(|e| format!("读取忽略规则失败: {}", e)),
        Ok(_) => Ok(None),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("读取忽略规则失败: {}", e)),
    }
}

// ---------------------------------------------------------------------------
// profile（文件夹关系）持久化
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Profile {
    pub id: String,
    pub name: String,
    pub dir1: Option<String>,
    pub dir2: Option<String>,
    pub created_at: String,
    pub last_used_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ProfileData {
    pub version: i64,
    pub profiles: Vec<Profile>,
    pub last_used_profile_id: Option<String>,
}

pub fn now_iso() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

/// 生成 profile id（格式与 JS 版兼容：p_<base36 时间戳>_<随机段>）
pub fn gen_profile_id() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let seq = SEQ.fetch_add(1, Ordering::SeqCst);
    format!(
        "p_{}_{}_{:x}",
        to_base36(ts),
        to_base36(seq),
        std::process::id()
    )
}

fn to_base36(mut n: u64) -> String {
    const DIGITS: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    if n == 0 {
        return "0".to_string();
    }
    let mut buf = Vec::new();
    while n > 0 {
        buf.push(DIGITS[(n % 36) as usize]);
        n /= 36;
    }
    buf.reverse();
    String::from_utf8(buf).unwrap_or_default()
}

pub fn get_profile_path(app: &AppHandle) -> PathBuf {
    resolve_data_dir(app).join(PROFILE_FILE)
}

/// 读取 profile 数据（不存在或损坏则备份后返回空数据，与 JS 版一致）
pub fn read_profile_data(app: &AppHandle) -> ProfileData {
    let p = get_profile_path(app);
    match fs::read_to_string(&p) {
        Ok(raw) => match serde_json::from_str::<ProfileData>(&raw) {
            Ok(data) => data,
            Err(_) => {
                // 损坏不阻塞用户：备份原文件后回退到空
                let backup = format!(
                    "{}.bak.{}",
                    p.display(),
                    SystemTime::now()
                        .duration_since(UNIX_EPOCH)
                        .map(|d| d.as_millis())
                        .unwrap_or(0)
                );
                let _ = fs::copy(&p, &backup);
                ProfileData::default()
            }
        },
        Err(_) => ProfileData {
            version: PROFILE_VERSION,
            ..Default::default()
        },
    }
}

pub fn write_profile_data(app: &AppHandle, data: &ProfileData) -> Result<(), String> {
    let p = get_profile_path(app);
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let mut out = data.clone();
    if out.version == 0 {
        out.version = PROFILE_VERSION;
    }
    let json = serde_json::to_string_pretty(&out).map_err(|e| e.to_string())?;
    fs::write(&p, json).map_err(|e| e.to_string())
}
