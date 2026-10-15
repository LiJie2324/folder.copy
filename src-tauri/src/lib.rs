//! Folder Diff —— Tauri 2.0 后端入口。
//!
//! 从 Electron main.js（933 行）整体迁移而来：
//!   - 窗口 / 菜单 / 应用生命周期 → 本文件
//!   - 18 个 ipcMain.handle      → commands.rs
//!   - walkDir / compare / copy / delete → diff.rs
//!   - hashFile                  → hash.rs
//!   - 忽略规则解析              → ignore.rs
//!   - 数据目录与持久化          → store.rs
//!   - 可取消任务机制            → tasks.rs

use std::sync::Arc;

// WebviewUrl / WebviewWindowBuilder 仅 macOS 的 RunEvent::Reopen 分支用到
#[cfg(target_os = "macos")]
use tauri::{WebviewUrl, WebviewWindowBuilder};

use tauri::{
    menu::{MenuBuilder, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder},
    Emitter, Manager, RunEvent,
};

mod commands;
mod diff;
mod hash;
mod ignore;
mod store;
mod tasks;

pub fn run() {
    let is_mac = cfg!(target_os = "macos");

    tauri::Builder::default()
        // 单实例锁：快速多次双击 .exe / .bat 时只聚焦已有窗口，不开新进程
        // （对应 Electron 的 app.requestSingleInstanceLock，必须最先注册）
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.unminimize();
                let _ = win.show();
                let _ = win.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .manage(Arc::new(tasks::TaskState::new()))
        .invoke_handler(tauri::generate_handler![
            commands::app_get_version,
            commands::task_cancel,
            commands::select_folder,
            commands::open_folder,
            commands::diff_compare,
            commands::diff_copy,
            commands::diff_delete_extras,
            commands::ignore_get_default,
            commands::ignore_load_user,
            commands::ignore_get_path,
            commands::ignore_save_user,
            commands::ignore_load_from_folder,
            commands::profile_list,
            commands::profile_save,
            commands::profile_update,
            commands::profile_delete,
            commands::profile_set_last_used,
            commands::profile_get_path,
        ])
        .setup(move |app| {
            // 一次性迁移 Electron 版遗留数据（profiles.json / ignore-rules.txt）
            store::migrate_legacy_data(&app.handle().clone());
            build_menu(app, is_mac)?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            // Windows/Linux 上 app 参数不会被用到（Reopen 变体是 macOS-only），
            // 显式引用一次以消除 unused_variables 警告
            let _ = &app;
            match event {
                // macOS：关闭窗口后保持进程存活（与 Electron window-all-closed 行为一致）
                RunEvent::ExitRequested { code, api, .. } => {
                    if code.is_none() && cfg!(target_os = "macos") {
                        api.prevent_exit();
                    }
                }
                // macOS：点击 Dock 图标重新打开（对应 Electron 的 activate 事件）。
                // Reopen 是 macOS-only 变体，必须 cfg 门控，否则 Windows 编译失败
                #[cfg(target_os = "macos")]
                RunEvent::Reopen { .. } => {
                    if let Some(win) = app.get_webview_window("main") {
                        let _ = win.show();
                        let _ = win.set_focus();
                    } else {
                        let _ = WebviewWindowBuilder::new(
                            app,
                            "main",
                            WebviewUrl::App("index.html".into()),
                        )
                        .title("Folder Diff - 文件夹差异比对")
                        .inner_size(1100.0, 760.0)
                        .min_inner_size(900.0, 600.0)
                        .build();
                    }
                }
                _ => {}
            }
        });
}

/// 应用菜单（对应 Electron 的 Menu.setApplicationMenu）：
/// - macOS：应用菜单（关于/退出）+ 文件（重新开始）+ 编辑（撤销/剪切/粘贴等原生角色）
/// - Windows：仅文件菜单（WebView2 原生支持 Ctrl+C/V，无需编辑角色）
fn build_menu(app: &tauri::App, is_mac: bool) -> tauri::Result<()> {
    let reset = MenuItemBuilder::with_id("reset", "重新开始")
        .accelerator("CmdOrCtrl+R")
        .build(app)?;

    let mut file_sb = SubmenuBuilder::new(app, "文件")
        .item(&reset)
        .separator();
    if is_mac {
        let close = PredefinedMenuItem::close_window(app, Some("关闭窗口"))?;
        file_sb = file_sb.item(&close);
    } else {
        let quit = MenuItemBuilder::with_id("quit", "退出").build(app)?;
        file_sb = file_sb.item(&quit);
    }
    let file_menu = file_sb.build()?;

    let mut menu = MenuBuilder::new(app);
    if is_mac {
        let app_menu = SubmenuBuilder::new(app, "Folder Diff")
            .item(&PredefinedMenuItem::about(app, Some("关于 Folder Diff"), None)?)
            .separator()
            .item(&PredefinedMenuItem::quit(app, Some("退出"))?)
            .build()?;
        // undo/redo/cut/copy/paste 预定义角色仅 macOS 有效
        let edit_menu = SubmenuBuilder::new(app, "编辑")
            .undo()
            .redo()
            .separator()
            .cut()
            .copy()
            .paste()
            .build()?;
        menu = menu
            .item(&app_menu)
            .item(&file_menu)
            .item(&edit_menu);
    } else {
        menu = menu.item(&file_menu);
    }
    app.set_menu(menu.build()?)?;

    // 菜单事件（对应 Electron 菜单项的 click 回调）
    app.on_menu_event(|app, event| match event.id().as_ref() {
        "reset" => {
            let _ = app.emit("action:reset", ());
        }
        "quit" => app.exit(0),
        _ => {}
    });
    Ok(())
}
