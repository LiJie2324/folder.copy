//! IPC 命令层 —— 对应 Electron 版 main.js 的 18 个 ipcMain.handle。
//!
//! 命令名从 `namespace:action` 改为 snake_case（Tauri 约定），
//! 由前端 src/js/api.js 做名字映射，渲染层代码零改动。
//! 长任务用 `spawn_blocking` 执行，避免阻塞 async 运行时。

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{mpsc, Arc};

use serde::Serialize;
use serde_json::{json, Value};
use tauri::State;
use tauri_plugin_dialog::{DialogExt, FilePath};

use super::diff::{self, CompareResult, OpResult};
use super::ignore::parse_ignore_rules;
use super::store::{self, Profile};use super::tasks::TaskState;

/// 长任务占用锁的 RAII 守卫：无论正常返回还是提前 return/panic 都会释放，
/// 等价于 JS 版 try/finally 里的 `isBusy = false; endCancellableTask()`。
struct TaskGuard<'a> {
    state: &'a TaskState,
}

impl Drop for TaskGuard<'_> {
    fn drop(&mut self) {
        self.state.end_task();
    }
}

// ---------------------------------------------------------------------------
// 通用返回结构
// ---------------------------------------------------------------------------

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SimpleOk {
    pub success: bool,
}

#[derive(Debug, Serialize)]
pub struct OpenFolderResult {
    pub ok: bool,
    pub error: Option<String>,
}

// ---------------------------------------------------------------------------
// 窗口 / 应用
// ---------------------------------------------------------------------------

/// 对应 `app:getVersion` —— footer 版本号（来自 tauri.conf.json / Cargo.toml）
#[tauri::command]
pub fn app_get_version(app: tauri::AppHandle) -> String {
    app.package_info().version.to_string()
}

/// 对应 `task:cancel` —— 取消当前正在跑的长任务
#[tauri::command]
pub fn task_cancel(state: State<'_, Arc<TaskState>>) -> Value {
    json!({ "success": true, "cancelled": state.cancel_current() })
}

/// 对应 `dialog:selectFolder`。
/// defaultPath 存在则从那里打开；否则回退平台根（Windows `C:\`、其余 `/`）。
#[tauri::command]
pub async fn select_folder(
    app: tauri::AppHandle,
    default_path: Option<String>,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dp: Option<PathBuf> = match default_path {
            Some(p) if !p.trim().is_empty() => {
                let pb = PathBuf::from(&p);
                if pb.exists() {
                    Some(pb)
                } else {
                    None
                }
            }
            _ => None,
        };
        let dp = dp.unwrap_or_else(|| {
            if cfg!(windows) {
                PathBuf::from(format!(
                    "{}\\",
                    std::env::var("SystemDrive").unwrap_or_else(|_| "C:".to_string())
                ))
            } else {
                PathBuf::from("/")
            }
        });

        let (tx, rx) = mpsc::channel::<Option<FilePath>>();
        let builder = app
            .dialog()
            .file()
            .set_title("选择文件夹")
            .set_directory(dp);
        builder.pick_folder(move |fp| {
            let _ = tx.send(fp);
        });

        let picked = rx.recv().ok().flatten();
        Ok(picked.and_then(file_path_to_string))
    })
    .await
    .map_err(|e| format!("选择文件夹失败: {}", e))?
}

fn file_path_to_string(fp: FilePath) -> Option<String> {
    match fp {
        FilePath::Path(p) => Some(p.to_string_lossy().into_owned()),
        FilePath::Url(u) => Some(u.path().to_string()),
    }
}

/// 对应 `shell:openFolder` —— 打开前先做存在性 + isDirectory 检查
#[tauri::command]
pub fn open_folder(folder_path: Option<String>) -> OpenFolderResult {
    let p = match folder_path {
        Some(s) if !s.trim().is_empty() => s,
        _ => {
            return OpenFolderResult {
                ok: false,
                error: Some("尚未选择文件夹".to_string()),
            }
        }
    };
    let path = PathBuf::from(&p);
    match std::fs::metadata(&path) {
        Err(_) => OpenFolderResult {
            ok: false,
            error: Some(format!("文件夹不存在或无法访问：{}", p)),
        },
        Ok(md) if !md.is_dir() => OpenFolderResult {
            ok: false,
            error: Some(format!("路径不是文件夹：{}", p)),
        },
        Ok(_) => {
            let spawned = if cfg!(target_os = "windows") {
                Command::new("explorer").arg(&path).spawn()
            } else if cfg!(target_os = "macos") {
                Command::new("open").arg(&path).spawn()
            } else {
                Command::new("xdg-open").arg(&path).spawn()
            };
            match spawned {
                Ok(_) => OpenFolderResult { ok: true, error: None },
                Err(e) => OpenFolderResult {
                    ok: false,
                    error: Some(e.to_string()),
                },
            }
        }
    }
}

// ---------------------------------------------------------------------------
// 长任务：比对 / 拷贝 / 删除
// ---------------------------------------------------------------------------

/// 对应 `diff:compare`
#[tauri::command]
pub async fn diff_compare(
    app: tauri::AppHandle,
    state: State<'_, Arc<TaskState>>,
    dir1: String,
    dir2: String,
    ignore_rules_text: Option<String>,
) -> Result<CompareResult, String> {
    let flag = state.begin_task()?;
    let task_state = Arc::clone(&state);
    let app2 = app.clone();
    let rules = parse_ignore_rules(ignore_rules_text.as_deref().unwrap_or(""));

    tauri::async_runtime::spawn_blocking(move || {
        let _guard = TaskGuard { state: &task_state };
        if dir1.is_empty() || dir2.is_empty() {
            return Err("请先选择两个文件夹".to_string());
        }
        if dir1 == dir2 {
            return Err("两个文件夹不能相同".to_string());
        }
        diff::run_compare(
            &app2,
            flag.id(),
            Path::new(&dir1),
            Path::new(&dir2),
            &rules,
            &flag,
        )
    })
    .await
    .map_err(|e| format!("任务执行失败: {}", e))?
}

/// 对应 `diff:copy`
#[tauri::command]
pub async fn diff_copy(
    app: tauri::AppHandle,
    state: State<'_, Arc<TaskState>>,
    diffs: Vec<diff::DiffItemIn>,
) -> Result<OpResult, String> {
    let flag = state.begin_task()?;
    let task_state = Arc::clone(&state);
    let app2 = app.clone();

    tauri::async_runtime::spawn_blocking(move || {
        let _guard = TaskGuard { state: &task_state };
        if diffs.is_empty() {
            return Ok(OpResult {
                success_count: 0,
                fail_count: 0,
                results: Vec::new(),
            });
        }
        diff::run_copy(&app2, flag.id(), &diffs, &flag)
    })
    .await
    .map_err(|e| format!("任务执行失败: {}", e))?
}

/// 对应 `diff:deleteExtras`
#[tauri::command]
pub async fn diff_delete_extras(
    app: tauri::AppHandle,
    state: State<'_, Arc<TaskState>>,
    extras: Vec<diff::ExtraItemIn>,
) -> Result<OpResult, String> {
    let flag = state.begin_task()?;
    let task_state = Arc::clone(&state);
    let app2 = app.clone();

    tauri::async_runtime::spawn_blocking(move || {
        let _guard = TaskGuard { state: &task_state };
        if extras.is_empty() {
            return Ok(OpResult {
                success_count: 0,
                fail_count: 0,
                results: Vec::new(),
            });
        }
        diff::run_delete_extras(&app2, flag.id(), &extras, &flag)
    })
    .await
    .map_err(|e| format!("任务执行失败: {}", e))?
}

// ---------------------------------------------------------------------------
// 忽略规则
// ---------------------------------------------------------------------------

/// 对应 `ignore:getDefault`
#[tauri::command]
pub fn ignore_get_default() -> String {
    store::DEFAULT_RULES.to_string()
}

/// 对应 `ignore:loadUser`
#[tauri::command]
pub fn ignore_load_user(app: tauri::AppHandle) -> Result<Option<String>, String> {
    store::load_user_ignore(&app)
}

/// 对应 `ignore:getPath`
#[tauri::command]
pub fn ignore_get_path(app: tauri::AppHandle) -> String {
    store::get_user_ignore_path(&app).to_string_lossy().into_owned()
}

/// 对应 `ignore:saveUser`
#[tauri::command]
pub fn ignore_save_user(
    app: tauri::AppHandle,
    content: Option<String>,
) -> Result<Value, String> {
    let p = store::save_user_ignore(&app, content.as_deref().unwrap_or(""))?;
    Ok(json!({ "success": true, "path": p }))
}

/// 对应 `ignore:loadFromFolder`
#[tauri::command]
pub fn ignore_load_from_folder(folder_path: String) -> Result<Option<String>, String> {
    store::load_ignore_from_folder(&folder_path)
}

// ---------------------------------------------------------------------------
// profile（文件夹关系）
// ---------------------------------------------------------------------------

/// 对应 `profile:list`
#[tauri::command]
pub fn profile_list(app: tauri::AppHandle) -> Value {
    let data = store::read_profile_data(&app);
    json!({
        "profiles": data.profiles,
        "lastUsedProfileId": data.last_used_profile_id,
        "filePath": store::get_profile_path(&app).to_string_lossy()
    })
}

/// 归一化 dir1/dir2：同时为空返回 (None, None)，同时有值返回 (Some, Some)，
/// 半空则报错（与 JS 版校验一致）。
fn normalize_dirs(
    dir1: Option<String>,
    dir2: Option<String>,
) -> Result<(Option<String>, Option<String>), String> {
    let has1 = dir1.as_deref().map(|s| !s.trim().is_empty()).unwrap_or(false);
    let has2 = dir2.as_deref().map(|s| !s.trim().is_empty()).unwrap_or(false);
    if has1 != has2 {
        return Err("源和目标文件夹必须同时指定或同时为空".to_string());
    }
    Ok((
        if has1 { dir1 } else { None },
        if has2 { dir2 } else { None },
    ))
}

fn base_name(p: &str) -> String {
    Path::new(p)
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| p.to_string())
}

/// 对应 `profile:save` —— 新建关系（允许 dir1/dir2 为空 = "空槽"）
#[tauri::command]
pub fn profile_save(
    app: tauri::AppHandle,
    name: Option<String>,
    dir1: Option<String>,
    dir2: Option<String>,
) -> Result<Value, String> {
    let (d1, d2) = normalize_dirs(dir1, dir2)?;
    let mut data = store::read_profile_data(&app);
    let now = store::now_iso();

    let default_name = match (&d1, &d2) {
        (Some(a), Some(b)) => format!("{} → {}", base_name(a), base_name(b)),
        _ => format!("新建关系 {}", data.profiles.len() + 1),
    };
    let final_name = name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or(default_name);

    let profile = Profile {
        id: store::gen_profile_id(),
        name: final_name,
        dir1: d1,
        dir2: d2,
        created_at: now.clone(),
        last_used_at: now,
    };
    data.profiles.push(profile.clone());
    data.last_used_profile_id = Some(profile.id.clone());
    store::write_profile_data(&app, &data)?;

    Ok(json!({
        "success": true,
        "profile": profile,
        "filePath": store::get_profile_path(&app).to_string_lossy()
    }))
}

/// 对应 `profile:update` —— 把现有关系的 dir1/dir2/name 写回
#[tauri::command]
pub fn profile_update(
    app: tauri::AppHandle,
    id: Option<String>,
    name: Option<String>,
    dir1: Option<String>,
    dir2: Option<String>,
) -> Result<Value, String> {
    let id = id.filter(|s| !s.is_empty()).ok_or("缺少 profile id")?;
    let (d1, d2) = normalize_dirs(dir1, dir2)?;
    let mut data = store::read_profile_data(&app);
    let profile_snapshot = {
        let profile = data
            .profiles
            .iter_mut()
            .find(|p| p.id == id)
            .ok_or("未找到该关系")?;

        profile.dir1 = d1;
        profile.dir2 = d2;
        // name 留空 → 维持原名；非空 → 用新名
        if let Some(n) = name.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            profile.name = n.to_string();
        }
        profile.last_used_at = store::now_iso();
        profile.clone()
    };
    data.last_used_profile_id = Some(id);
    store::write_profile_data(&app, &data)?;

    Ok(json!({
        "success": true,
        "profile": profile_snapshot,
        "filePath": store::get_profile_path(&app).to_string_lossy()
    }))
}

/// 对应 `profile:delete`
#[tauri::command]
pub fn profile_delete(app: tauri::AppHandle, id: Option<String>) -> Result<Value, String> {
    let id = id.filter(|s| !s.is_empty()).ok_or("缺少 profile id")?;
    let mut data = store::read_profile_data(&app);
    let before = data.profiles.len();
    data.profiles.retain(|p| p.id != id);
    if data.profiles.len() == before {
        return Err("未找到该关系".to_string());
    }
    if data.last_used_profile_id.as_deref() == Some(id.as_str()) {
        data.last_used_profile_id = None;
    }
    store::write_profile_data(&app, &data)?;
    Ok(json!({
        "success": true,
        "filePath": store::get_profile_path(&app).to_string_lossy()
    }))
}

/// 对应 `profile:setLastUsed`
#[tauri::command]
pub fn profile_set_last_used(
    app: tauri::AppHandle,
    id: Option<String>,
) -> Result<SimpleOk, String> {
    let mut data = store::read_profile_data(&app);
    if let Some(id) = id.as_deref().filter(|s| !s.is_empty()) {
        let profile = data
            .profiles
            .iter_mut()
            .find(|p| p.id == id)
            .ok_or("关系不存在")?;
        profile.last_used_at = store::now_iso();
        data.last_used_profile_id = Some(id.to_string());
    } else {
        data.last_used_profile_id = None;
    }
    store::write_profile_data(&app, &data)?;
    Ok(SimpleOk { success: true })
}

/// 对应 `profile:getPath`
#[tauri::command]
pub fn profile_get_path(app: tauri::AppHandle) -> String {
    store::get_profile_path(&app).to_string_lossy().into_owned()
}

// ---------------------------------------------------------------------------
// profile 数据访问的测试（校验 serde 命名与旧 profiles.json 兼容）
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::ProfileData;

    #[test]
    fn profile_json_roundtrip_matches_electron_format() {
        let raw = r#"{
            "version": 1,
            "profiles": [{
                "id": "p_abc_def",
                "name": "A → B",
                "dir1": "/tmp/a",
                "dir2": "/tmp/b",
                "createdAt": "2026-10-15T08:00:00.000Z",
                "lastUsedAt": "2026-10-15T08:00:00.000Z"
            }],
            "lastUsedProfileId": "p_abc_def"
        }"#;
        let data: ProfileData = serde_json::from_str(raw).expect("解析旧格式失败");
        assert_eq!(data.profiles.len(), 1);
        assert_eq!(data.profiles[0].dir1.as_deref(), Some("/tmp/a"));
        assert_eq!(data.last_used_profile_id.as_deref(), Some("p_abc_def"));
        // 再序列化回 JSON，key 名必须是 camelCase
        let out = serde_json::to_string(&data).unwrap();
        assert!(out.contains("lastUsedProfileId"));
        assert!(out.contains("createdAt"));
        assert!(out.contains("dir1"));
    }

    #[test]
    fn normalize_dirs_rejects_half_empty() {
        assert!(normalize_dirs(Some("/a".into()), None).is_err());
        assert!(normalize_dirs(None, Some("/b".into())).is_err());
        assert!(normalize_dirs(None, None).is_ok());
        assert!(normalize_dirs(Some("/a".into()), Some("/b".into())).is_ok());
        assert!(normalize_dirs(Some("  ".into()), Some("/b".into())).is_err());
    }
}
