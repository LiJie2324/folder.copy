## 下载

- `Folder.Diff.*.exe` (Windows) — 便携版，双击即可运行
- `Folder.Diff-*.dmg` / `Folder.Diff-*.zip` (macOS) — 磁盘镜像 / 压缩包

## Windows 用户：请使用「启动器.bat」启动

electron-builder portable 的 `.exe` 是 SFX 自解压格式，双击启动后数据目录会被改写到 `%TEMP%`，导致编辑的规则 / 关系文件丢失，下次启动后修改消失。

**正确做法**：从仓库下载 `启动器.bat`（与 `.exe` 同目录），双击它启动——数据文件会落在 `.exe` 所在目录。

- 仓库根目录：`启动器.bat`（[点击下载](https://github.com/LiJie2324/folder.copy/raw/main/%E5%90%AF%E5%8A%A8%E5%99%A8.bat)）
- 启动器会自动定位同目录的 `.exe`，并传 `--userdata-dir=<当前目录>` 参数
- 所有数据文件（`ignore-rules.txt`、`profiles.json`）都写到启动器所在目录

## 高级用法

命令行参数指定数据目录：

```
Folder.Diff.exe --userdata-dir="D:\my-data"
```

或环境变量：

```
set FOLDER_DIFF_DATA_DIR=D:\my-data
Folder.Diff.exe
```