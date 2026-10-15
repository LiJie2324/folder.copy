//! 核心业务：目录遍历、差异比对、文件拷贝、回收站删除。
//!
//! 逐行为移植自 main.js（walkDir / diff:compare / diff:copy / diff:deleteExtras），
//! 保持 IPC 返回结构与进度事件字段与 Electron 版完全一致。

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};

use super::hash::hash_file;
use super::ignore::{is_path_ignored, IgnoreRule};
use super::tasks::TaskFlag;

// ---------------------------------------------------------------------------
// 进度事件
// ---------------------------------------------------------------------------

/// 发送进度事件（对应 sendProgress）。
/// 渲染层用 taskId 做"归属判定"：切 tab 后作废旧任务的进度。
pub fn send_progress(app: &AppHandle, task_id: Option<u64>, stage: &str, mut payload: Value) {
    if let Some(obj) = payload.as_object_mut() {
        obj.insert("stage".into(), Value::String(stage.to_string()));
        obj.insert(
            "taskId".into(),
            task_id.map(|id| json!(id)).unwrap_or(Value::Null),
        );
    }
    let _ = app.emit("progress", payload);
}

// ---------------------------------------------------------------------------
// 目录遍历
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkippedEntry {
    pub rel_path: String,
    pub is_dir: bool,
}

#[derive(Debug, Default)]
pub struct WalkResult {
    /// 相对路径（统一用 / 分隔）→ 绝对路径
    pub files: BTreeMap<String, PathBuf>,
    pub skipped: Vec<SkippedEntry>,
}

/// 递归遍历目录（应用忽略规则），对应 walkDir。
/// 取消检查点：进入每个目录一次 + 每处理 200 个条目一次（与 JS 版相同粒度）。
pub fn walk_dir(
    root: &Path,
    rules: &[IgnoreRule],
    cancel: &TaskFlag,
    out: &mut WalkResult,
) -> Result<(), String> {
    fn walk(
        current: &Path,
        rel_base: &str,
        rules: &[IgnoreRule],
        cancel: &TaskFlag,
        out: &mut WalkResult,
        counter: &mut usize,
    ) -> Result<(), String> {
        if cancel.is_cancelled() {
            return Err("任务已取消".to_string());
        }
        let entries = fs::read_dir(current)
            .map_err(|e| format!("读取目录失败: {} - {}", current.display(), e))?;

        for entry in entries {
            *counter += 1;
            if *counter % 200 == 0 && cancel.is_cancelled() {
                return Err("任务已取消".to_string());
            }
            let entry =
                entry.map_err(|e| format!("读取目录失败: {} - {}", current.display(), e))?;
            let abs = entry.path();
            let name = entry.file_name().to_string_lossy().into_owned();
            let rel = if rel_base.is_empty() {
                name
            } else {
                format!("{}/{}", rel_base, name)
            };

            // 与 JS 的 Dirent 语义一致：不追踪符号链接
            let ft = entry
                .file_type()
                .map_err(|e| format!("读取目录失败: {} - {}", current.display(), e))?;
            let is_dir = ft.is_dir();

            if is_path_ignored(&rel, is_dir, rules) {
                out.skipped.push(SkippedEntry {
                    rel_path: rel,
                    is_dir,
                });
                continue;
            }

            if is_dir {
                walk(&abs, &rel, rules, cancel, out, counter)?;
            } else if ft.is_file() {
                out.files.insert(rel, abs);
            }
        }
        Ok(())
    }

    let mut counter = 0usize;
    walk(root, "", rules, cancel, out, &mut counter)
}

// ---------------------------------------------------------------------------
// 数据结构（serde 命名与 Electron 版 IPC 返回保持一致）
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffItem {
    pub rel_path: String,
    pub abs_source: String,
    pub abs_target: String,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtraItem {
    pub rel_path: String,
    pub abs_target: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompareResult {
    pub diffs: Vec<DiffItem>,
    pub extras: Vec<ExtraItem>,
    pub total1: usize,
    pub total2: usize,
    pub diff_count: usize,
    pub extra_count: usize,
    pub skipped_count: usize,
    pub rule_count: usize,
}

/// 渲染层传回的 diff 项（拷贝时用）
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffItemIn {
    pub rel_path: String,
    pub abs_source: String,
    pub abs_target: String,
    // 前端会带上 reason（缺失/内容不同），Rust 端只透传路径，不需要读它
    #[serde(default)]
    #[allow(dead_code)]
    pub reason: String,
}

/// 渲染层传回的 extra 项（删除时用）
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtraItemIn {
    pub rel_path: String,
    pub abs_target: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileOpResult {
    pub rel_path: String,
    pub status: String, // "success" | "failed"
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpResult {
    pub success_count: u32,
    pub fail_count: u32,
    pub results: Vec<FileOpResult>,
}

// ---------------------------------------------------------------------------
// 比对
// ---------------------------------------------------------------------------

#[allow(clippy::too_many_arguments)]
pub fn run_compare(
    app: &AppHandle,
    task_id: u64,
    dir1: &Path,
    dir2: &Path,
    rules: &[IgnoreRule],
    cancel: &TaskFlag,
) -> Result<CompareResult, String> {
    // 1) 扫描（应用忽略规则）
    send_progress(
        app,
        Some(task_id),
        "scan",
        json!({ "phase": "start", "message": "正在扫描文件夹 1..." }),
    );
    let mut walk1 = WalkResult::default();
    walk_dir(dir1, rules, cancel, &mut walk1)?;
    cancel_check(cancel)?;
    send_progress(
        app,
        Some(task_id),
        "scan",
        json!({
            "phase": "progress",
            "message": format!(
                "文件夹 1 扫描完成，共 {} 个文件（忽略 {} 项）",
                walk1.files.len(), walk1.skipped.len()
            ),
            "count": walk1.files.len()
        }),
    );

    send_progress(
        app,
        Some(task_id),
        "scan",
        json!({ "phase": "progress", "message": "正在扫描文件夹 2..." }),
    );
    let mut walk2 = WalkResult::default();
    walk_dir(dir2, rules, cancel, &mut walk2)?;
    cancel_check(cancel)?;
    send_progress(
        app,
        Some(task_id),
        "scan",
        json!({
            "phase": "progress",
            "message": format!(
                "文件夹 2 扫描完成，共 {} 个文件（忽略 {} 项）",
                walk2.files.len(), walk2.skipped.len()
            ),
            "count": walk2.files.len()
        }),
    );

    // 2) 比对差异：folder2 中不存在或哈希不同的文件
    let mut diffs: Vec<DiffItem> = Vec::new();
    let total = walk1.files.len();
    let mut processed = 0usize;

    for (rel, abs1) in &walk1.files {
        if cancel.is_cancelled() {
            return Err("任务已取消".to_string());
        }
        processed += 1;
        let abs2 = dir2.join(rel.replace('/', std::path::MAIN_SEPARATOR_STR));
        let mut is_diff = false;
        let mut reason = String::new();

        if !walk2.files.contains_key(rel) {
            is_diff = true;
            reason = "缺失".to_string();
        } else {
            // 顺序哈希（JS 版用 Promise.all 并行）；
            // Rust 单线程哈希已远快于 Node，且避免并发读同一块盘的争抢
            match hash_file(abs1, Some(cancel)) {
                Ok(h1) => match hash_file(&abs2, Some(cancel)) {
                    Ok(h2) => {
                        if h1 != h2 {
                            is_diff = true;
                            reason = "内容不同".to_string();
                        }
                    }
                    Err(e) => {
                        if e == "任务已取消" {
                            return Err(e);
                        }
                        // 哈希失败（如权限），按无法读取处理（与 JS 一致）
                        is_diff = true;
                        reason = "无法读取".to_string();
                    }
                },
                Err(e) => {
                    if e == "任务已取消" {
                        return Err(e);
                    }
                    is_diff = true;
                    reason = "无法读取".to_string();
                }
            }
        }

        if is_diff {
            diffs.push(DiffItem {
                rel_path: rel.clone(),
                abs_source: abs1.to_string_lossy().into_owned(),
                abs_target: abs2.to_string_lossy().into_owned(),
                reason,
            });
        }

        // 每 50 个文件汇报一次进度，避免 IPC 风暴（与 JS 一致）
        if processed % 50 == 0 || processed == total {
            send_progress(
                app,
                Some(task_id),
                "compare",
                json!({
                    "phase": "progress",
                    "processed": processed,
                    "total": total,
                    "diffCount": diffs.len()
                }),
            );
        }
    }

    // 3) 检测多余文件：目标中有但源中没有的
    let mut extras: Vec<ExtraItem> = Vec::new();
    for (rel, abs2) in &walk2.files {
        if cancel.is_cancelled() {
            return Err("任务已取消".to_string());
        }
        if !walk1.files.contains_key(rel) {
            extras.push(ExtraItem {
                rel_path: rel.clone(),
                abs_target: abs2.to_string_lossy().into_owned(),
            });
        }
    }

    cancel_check(cancel)?;
    send_progress(
        app,
        Some(task_id),
        "compare",
        json!({
            "phase": "done",
            "message": format!(
                "比对完成：{} 个差异文件（源→目标），{} 个多余文件（仅目标存在）",
                diffs.len(), extras.len()
            ),
            "diffCount": diffs.len(),
            "extraCount": extras.len()
        }),
    );

    // 合并两边跳过项去重（与 JS 的 Set 语义一致）
    let mut skipped_set = std::collections::BTreeSet::new();
    for s in &walk1.skipped {
        skipped_set.insert(s.rel_path.clone());
    }
    for s in &walk2.skipped {
        skipped_set.insert(s.rel_path.clone());
    }

    Ok(CompareResult {
        diff_count: diffs.len(),
        extra_count: extras.len(),
        total1: walk1.files.len(),
        total2: walk2.files.len(),
        skipped_count: skipped_set.len(),
        rule_count: rules.len(),
        diffs,
        extras,
    })
}

fn cancel_check(cancel: &TaskFlag) -> Result<(), String> {
    if cancel.is_cancelled() {
        return Err("任务已取消".to_string());
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// 拷贝差异文件
// ---------------------------------------------------------------------------

pub fn run_copy(
    app: &AppHandle,
    task_id: u64,
    diffs: &[DiffItemIn],
    cancel: &TaskFlag,
) -> Result<OpResult, String> {
    let mut results: Vec<FileOpResult> = Vec::with_capacity(diffs.len());
    let mut success_count = 0u32;
    let mut fail_count = 0u32;
    let total = diffs.len();

    for (i, diff) in diffs.iter().enumerate() {
        if cancel.is_cancelled() {
            return Err("任务已取消".to_string());
        }
        let abs_source = PathBuf::from(&diff.abs_source);
        let abs_target = PathBuf::from(&diff.abs_target);
        let target_dir = abs_target
            .parent()
            .map(|p| p.to_path_buf())
            .unwrap_or_else(|| PathBuf::from("."));

        let outcome = fs::create_dir_all(&target_dir)
            .and_then(|_| fs::copy(&abs_source, &abs_target));
        let (status, error) = match outcome {
            Ok(_) => {
                success_count += 1;
                ("success".to_string(), None)
            }
            Err(e) => {
                fail_count += 1;
                ("failed".to_string(), Some(e.to_string()))
            }
        };

        results.push(FileOpResult {
            rel_path: diff.rel_path.clone(),
            status,
            error,
        });

        send_progress(
            app,
            Some(task_id),
            "copy",
            json!({
                "phase": "progress",
                "processed": i + 1,
                "total": total,
                "successCount": success_count,
                "failCount": fail_count,
                "currentFile": diff.rel_path
            }),
        );
    }

    cancel_check(cancel)?;
    send_progress(
        app,
        Some(task_id),
        "copy",
        json!({
            "phase": "done",
            "message": format!("拷贝完成：成功 {}，失败 {}", success_count, fail_count),
            "successCount": success_count,
            "failCount": fail_count
        }),
    );

    Ok(OpResult {
        success_count,
        fail_count,
        results,
    })
}

// ---------------------------------------------------------------------------
// 删除多余文件（移入系统回收站，可恢复）
// ---------------------------------------------------------------------------

pub fn run_delete_extras(
    app: &AppHandle,
    task_id: u64,
    extras: &[ExtraItemIn],
    cancel: &TaskFlag,
) -> Result<OpResult, String> {
    let mut results: Vec<FileOpResult> = Vec::with_capacity(extras.len());
    let mut success_count = 0u32;
    let mut fail_count = 0u32;
    let total = extras.len();

    for (i, extra) in extras.iter().enumerate() {
        if cancel.is_cancelled() {
            return Err("任务已取消".to_string());
        }
        let abs_target = PathBuf::from(&extra.abs_target);
        // 移入系统回收站（macOS 废纸篓 / Windows 回收站），可恢复
        let outcome = trash::delete(&abs_target);
        let (status, error) = match outcome {
            Ok(_) => {
                success_count += 1;
                ("success".to_string(), None)
            }
            Err(e) => {
                fail_count += 1;
                ("failed".to_string(), Some(e.to_string()))
            }
        };

        results.push(FileOpResult {
            rel_path: extra.rel_path.clone(),
            status,
            error,
        });

        send_progress(
            app,
            Some(task_id),
            "delete",
            json!({
                "phase": "progress",
                "processed": i + 1,
                "total": total,
                "successCount": success_count,
                "failCount": fail_count,
                "currentFile": extra.rel_path
            }),
        );
    }

    cancel_check(cancel)?;
    send_progress(
        app,
        Some(task_id),
        "delete",
        json!({
            "phase": "done",
            "message": format!("删除完成：成功 {}，失败 {}", success_count, fail_count),
            "successCount": success_count,
            "failCount": fail_count
        }),
    );

    Ok(OpResult {
        success_count,
        fail_count,
        results,
    })
}
