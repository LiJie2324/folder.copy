# Folder Diff · 文件夹差异比对与同步工具

一个基于 **Tauri 2.0（Rust + 系统 WebView）** 的跨平台桌面应用（Windows / macOS），用于比对两个文件夹的差异，并把源文件夹中独有的或内容不同的文件拷贝到目标文件夹，保持原目录结构不变；同时支持删除目标文件夹中源不存在的多余文件，实现镜像同步。安装包体积约 2–6MB（v1.x Electron 版约 100–130MB）。

## ✨ 功能特性

- 🔍 **智能比对**：基于文件名 + 相对路径 + SHA-256 内容哈希三重比对（Rust 实现流式哈希）
- 🚫 **忽略规则**：类 `.gitignore` 语法，可自定义忽略文件/文件夹，不参与比对也不拷贝
- 📁 **目录结构保持**：自动在目标文件夹创建对应的子目录
- 📊 **实时进度**：扫描、比对、拷贝、删除全流程可视化
- 🎯 **差异分类**：清晰区分"缺失""内容不同""多余（仅目标存在）"三类差异
- 📋 **正向拷贝**：缺失/内容不同的文件从源拷贝到目标，逐文件标记成功/失败
- 🗑 **镜像删除**：目标中源不存在的多余文件可一键移入系统回收站（可恢复）
- 🔄 **源/目标互换**：一键交换源文件夹与目标文件夹，方便反向同步
- ✅ **结果追踪**：每个文件独立标记拷贝/删除的成功或失败状态
- 🌍 **跨平台**：同一份代码，打包 Windows（便携单文件 exe）和 macOS（universal dmg/zip）
- 🎨 **现代 UI**：浅色清爽界面，原生中文支持

## 🚀 快速开始

### 环境要求
- Node.js >= 20（Tauri CLI）
- Rust >= 1.77（`rustup` 安装）
- macOS 需 Xcode Command Line Tools；Windows 需 MSVC Build Tools 与 WebView2（Win11 内置）

### 安装依赖
```bash
npm install
```

### 开发模式运行
```bash
npm run dev        # = tauri dev
```

### 运行单元测试
```bash
npm test           # 忽略规则引擎 + profile JSON 兼容性测试
```

### 打包发布

**macOS**（.app + .dmg）：
```bash
npm run build:mac
```

**Windows**（`--no-bundle` 产出单文件便携 exe，双击即用）：
```bash
npm run build:win
```

产物位置：`src-tauri/target/release/bundle/`（安装包）与 `src-tauri/target/release/`（裸 exe）。

## 🤖 自动化构建（GitHub Actions）

项目已配置 GitHub Actions 工作流（`.github/workflows/release.yml`），在推送版本 tag 时自动构建 Windows + macOS 安装包并发布到 GitHub Release。

### 触发方式

| 触发方式 | 行为 | 产物位置 |
|---------|------|---------|
| 推送 `v*` 标签（如 `v1.0.0`） | 自动构建 + **自动发布** Release | GitHub Releases 页面 |
| Actions 页面手动触发 `workflow_dispatch` | 仅构建 | Actions run 页 Artifacts 区域 |

### 发布新版本

```bash
# 1. 提交所有改动
git add .
git commit -m "release: v1.0.1"

# 2. 创建并推送 tag（必须以 v 开头）
git tag v1.0.1
git push origin main
git push origin v1.0.1
```

推送 tag 后 GitHub Actions 会自动：
1. **并行**在 `macos-latest` runner 上构建 macOS universal（.app + dmg + zip）
2. **并行**在 `windows-latest` runner 上构建 Windows 便携单文件 exe（`--no-bundle`）
3. **汇总**到 Release 页面，自动生成 release notes

### 产物清单

| 平台 | 格式 | 架构 |
|------|------|------|
| macOS | `.dmg` + `.app.zip` | universal（x64 + arm64 合一） |
| Windows | `.portable.exe`（单文件便携版） | x64 |

### 自定义触发

如果想手动构建但不发布（如验证 CI 是否正常）：
1. 进入 GitHub 仓库的 **Actions** 页面
2. 选择左侧 **Release Build** workflow
3. 点击 **Run workflow** → **Run workflow**
4. 等待构建完成后在 run 页面底部 **Artifacts** 区下载

### 注意事项

- 当前未配置 Apple 开发者证书 / Windows 代码签名证书，构建产物为**未签名**版本
- macOS 首次打开可能需要「系统设置 → 隐私与安全性 → 仍要打开」确认
- Windows 便携 exe 依赖系统 WebView2 运行时（Win11 内置；Win10 缺失时 Tauri 会引导安装）
- 如需启用签名，在 workflow 中添加对应 secrets 即可（如 `APPLE_CERTIFICATE_P12` 等）

## 📖 使用说明

1. 启动应用，点击 **"选择"** 按钮分别选择源文件夹和目标文件夹
2. （可选）点击两个文件夹之间的 **"⇅"** 按钮，一键互换源/目标文件夹（互换后会清空已比对的差异结果，需重新比对）
3. （可选）展开 **"忽略规则"** 面板，编辑要忽略的文件/文件夹，支持预设按钮快速添加 `.git/`、`node_modules/` 等
4. 点击 **"开始比对"**，应用会递归扫描两个文件夹，应用忽略规则后计算哈希值
5. 比对完成后，差异文件列表展示在下方，标注"缺失"（黄）、"内容不同"（红）、"多余"（蓝，仅目标存在），同时显示跳过的项数
6. 点击 **"拷贝差异文件"** 把缺失/内容不同的文件从源文件夹拷贝到目标文件夹
7. （可选）点击 **"删除多余文件"** 把目标文件夹中源不存在的文件移入系统回收站
8. 汇总面板展示成功/失败数量，可一键在文件管理器中打开目标文件夹

## 🧠 差异判定规则

对源文件夹（dir1）中的每个文件，应用以下规则判定是否为差异：

| 情况 | 是否差异 | 原因 |
|------|---------|------|
| 目标文件夹中无此相对路径 | ✅ 是 | 缺失（将拷贝） |
| 目标文件夹有此文件但 SHA-256 不同 | ✅ 是 | 内容不同（将拷贝） |
| 目标文件夹有此文件且 SHA-256 相同 | ❌ 否 | 一致 |
| 文件/目录被忽略规则匹配 | 🚫 不参与 | 已忽略 |

反向（镜像）判定：目标文件夹（dir2）中有、但源文件夹（dir1）中不存在的文件，标记为 **"多余"**，可通过"删除多余文件"移入回收站。

## 🚫 忽略规则

### 规则语法（类 `.gitignore`）

| 写法 | 含义 | 示例 |
|------|------|------|
| `#` 开头 | 注释行 | `# 这是注释` |
| `*` | 匹配除 `/` 外的任意字符 | `*.log` 匹配 `app.log`、`logs/app.log` |
| `**` | 匹配任意字符（含 `/`） | `**/test/**` 匹配所有层级下的 test 目录 |
| `?` | 匹配除 `/` 外的一个字符 | `file?.txt` 匹配 `file1.txt`、`fileA.txt` |
| `[abc]` | 字符集 | `file[12].txt` 匹配 `file1.txt`、`file2.txt` |
| `/` 开头 | 锚定到源文件夹根目录 | `/dist` 只匹配根目录的 dist，不匹配 `src/dist` |
| `/` 结尾 | 仅匹配目录 | `node_modules/` 只忽略名为 node_modules 的目录 |

### 规则来源优先级（用户可手动选择）：

1. **内置默认** - 应用启动时加载的默认规则（覆盖 IDE 配置、.NET/Java/Python 构建产物、日志与临时文件、依赖缓存、环境变量等）
2. **源文件夹 `.folderdiffignore`** - 在源文件夹根目录创建 `.folderdiffignore` 文件，类 `.gitignore` 语法
3. **自定义** - 在 UI 中直接编辑规则，立即生效

UI 中可一键加载默认规则、从源文件夹加载、保存到源文件夹。**会话内修改立即生效**（下次比对时使用最新规则）。

### 常用规则示例

```gitignore
# 忽略所有 .log 文件
*.log

# 忽略 node_modules 目录（包括所有层级）
node_modules/

# 只忽略根目录下的 build 目录
/build

# 忽略所有 test 目录（任意层级）
**/test/

# 忽略临时文件
*.tmp
*.swp

# 忽略 IDE 配置
.vscode/
.idea/

# 忽略 macOS 系统文件
.DS_Store
._*

# 不忽略（白名单，需要被忽略规则先匹配再用 ! 取消）
# !important.log
```

### 注意事项

- `.folderdiffignore` 文件名是固定的（与 `.gitignore` 类似）
- 文件路径以源文件夹为根目录，规则匹配的是相对路径
- 大小写敏感（与系统文件系统保持一致）
- 空目录在比对中无意义，规则对它们的影响主要是避免递归扫描

## ⚠️ 其他注意事项

- **覆盖行为**：拷贝时目标文件夹中的同名文件会被**直接覆盖**，没有版本保留
- **空文件夹**：空子目录不会被识别为差异（仅文件参与比对）
- **符号链接**：为避免循环引用，应用忽略符号链接
- **大文件**：哈希计算采用流式读取，不会爆内存
- **权限问题**：如遇无权限访问的文件，会标记为"无法读取"并跳过

## 🏗 项目结构

```
folder-diff/
├── package.json              # Tauri CLI 脚本入口
├── src/                      # 前端（原生 HTML/CSS/JS，无框架）
│   ├── index.html            # 主界面（含忽略规则面板）
│   ├── renderer.js           # 渲染层逻辑
│   ├── styles.css            # 样式
│   └── js/api.js             # IPC 门面（window.api，替代 Electron preload）
├── src-tauri/                # Rust 后端
│   ├── tauri.conf.json       # Tauri 配置（窗口 / 打包 / 图标）
│   ├── capabilities/         # 权限声明
│   ├── icons/                # 应用图标（tools/make-icons.py 生成）
│   └── src/
│       ├── lib.rs            # 入口：窗口、菜单、单实例锁、生命周期
│       ├── commands.rs       # 18 个 IPC 命令（对应 Electron ipcMain.handle）
│       ├── diff.rs           # 目录遍历 / 比对 / 拷贝 / 回收站删除
│       ├── hash.rs           # 流式 SHA-256（每个读取块支持取消）
│       ├── ignore.rs         # .gitignore 风格规则引擎（含单元测试）
│       ├── store.rs          # 数据目录解析 + profiles/ignore 持久化 + v1.x 数据迁移
│       └── tasks.rs          # 可取消任务机制（切 tab 取消长任务）
├── tools/make-icons.py       # 图标生成脚本
└── README.md
```

## 🛠 技术栈

- **Tauri 2.0** - Rust 后端 + 系统 WebView（macOS WKWebView / Windows WebView2）
- **tauri-plugin-dialog / single-instance** - 原生对话框与单实例锁
- **sha2** - SHA-256 流式哈希
- **trash** - 移入系统回收站（跨平台）
- **regex** - `.gitignore` 风格规则匹配
- 零前端框架，原生 HTML/CSS/JS，与 v1.x 渲染层完全一致

## 📝 License

MIT