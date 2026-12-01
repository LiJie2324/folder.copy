## 下载

- `Folder.Diff.<版本>.portable.exe` (Windows，约 6 MB) — **便携版单文件**，双击即可运行，无需安装
- `Folder.Diff_<版本>_universal.dmg` (macOS，约 5 MB) — 磁盘镜像（universal：同时支持 Intel 与 Apple Silicon）
- `Folder.Diff_<版本>_universal.app.zip` (macOS，约 5 MB) — 解压即用的 .app 压缩包

> 体积对比：Electron 版安装包约 128 MB，Tauri 2 版缩到 5–6 MB（瘦身约 95%），因为不再内嵌 Chromium 与 Node.js。

## Windows：双击 exe 直接运行

v2.0.0 起采用 Tauri 2.0 构建，Windows 便携版是**真正的单文件 exe**（不再是 electron-builder 的 SFX 自解压格式），双击后数据文件直接落在 exe 所在目录，不再需要「启动器.bat」，也不存在数据被写到 %TEMP% 的问题。

- 数据文件（`ignore-rules.txt`、`profiles.json`）写在 exe 同目录；目录不可写时自动回退到系统应用数据目录
- 依赖系统 WebView2 运行时（Windows 11 已内置；Windows 10 如缺失会提示安装）

## 高级用法

命令行参数指定数据目录（用你下载的 exe 实际文件名）：

```
Folder.Diff.<版本>.portable.exe --userdata-dir=D:\MyData
```

或设置环境变量 `FOLDER_DIFF_DATA_DIR`。

## macOS 注意

当前未配置 Apple 开发者证书，首次打开需要「系统设置 → 隐私与安全性 → 仍要打开」确认一次。

## 从 v1.x 升级

首次启动会自动把旧版（Electron 版）的用户数据（`profiles.json`、`ignore-rules.txt`）迁移到新位置，不会覆盖已有数据。
