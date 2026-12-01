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

## 📦 发版（GitHub Actions 自动构建）

> 仓库为 **public**，标准 GitHub-hosted runner（macos-latest / windows-latest / ubuntu-latest）
> 在 public 仓库**免费且不限量**，不消耗账户额度。推 `v*` tag 即自动构建并发布 Release。

### 发布新版本（主流程）

```bash
# 1. 升版本：三处同步改
#    src-tauri/tauri.conf.json / package.json / src-tauri/Cargo.toml

# 2. 自检
node --check src/renderer.js && node --check src/js/api.js
npm test            # cargo test --lib，8 个单测

# 3. 提交并推送 tag（tag 名必须带 v，如 v2.0.2）
git add . && git commit -m "fix: ..."
git push origin main
git tag v2.0.2 && git push origin v2.0.2

# 4. CI 自动跑：macOS universal + Windows portable + 汇总发布
gh run watch <run-id> --exit-status

# 5. 验证
gh release view v2.0.2 --json assets -q '.assets[].name'
```

也可在 Actions 页手动 `Run workflow`（`workflow_dispatch`），tag 名会动态取自 `tauri.conf.json` 的 version。

> 网络提示：本机 `https_proxy` 失效报 `502` 时，给 `git push` / `gh` 命令前置
> `env -u https_proxy -u HTTPS_PROXY -u http_proxy -u HTTP_PROXY` 直连即可，不改全局配置。

### CI 会做的三件事

1. `build-mac`：`tauri build --target universal-apple-darwin --bundles app,dmg` + 打包 `.app.zip`
2. `build-win`：`tauri build --no-bundle` → 定位真实产物并改名为 `Folder.Diff.<ver>.portable.exe`
3. `release`：汇总两个 artifact，`gh release create/upload`（已存在则 `--clobber` 覆盖资产）

### 备用：本地构建（离线 / CI 不可用时）

`scripts/` 下保留了与 CI 等价的本地脚本，产物统一进 `dist/`（已被 `.gitignore` 忽略）：

| 命令 | 执行机器 | 产物 |
|------|---------|------|
| `npm run build:local:mac` | macOS | `Folder.Diff_<ver>_universal.dmg`、`.app.zip` |
| `npm run build:local:win` | **Windows 机器** | `Folder.Diff.<ver>.portable.exe` |
| `npm run release:local` | 三资产汇总后任一 | 上传/创建 GitHub Release |

`release:local` 会严格校验三个精确文件名齐全，缺一个直接拒绝且不会联网。
本地构建的约束：universal 需 `aarch64-apple-darwin` + `x86_64-apple-darwin` 两个 target
（脚本自动 `rustup target add` 补齐）；**Windows exe 无法在 macOS 上产出**，必须在 Windows
机器上构建；macOS 打 dmg 时 `hdiutil` 需挂载卷，沙箱环境会报「操作不被允许」，用普通终端执行。

### 产物清单

| 平台 | 文件名 | 架构 |
|------|--------|------|
| macOS | `Folder.Diff_<ver>_universal.dmg` | universal（x64 + arm64 合一） |
| macOS | `Folder.Diff_<ver>_universal.app.zip` | universal，解压即用 |
| Windows | `Folder.Diff.<ver>.portable.exe` | x64，单文件便携 |

### 注意事项

- 当前未配置 Apple 开发者证书 / Windows 代码签名证书，构建产物为**未签名**版本
- macOS 首次打开可能需要「系统设置 → 隐私与安全性 → 仍要打开」确认
- Windows 便携 exe 依赖系统 WebView2 运行时（Win11 内置；Win10 缺失时 Tauri 会引导安装）
- **public 仓库**：源码与完整 git 历史公开；标准 runner 免费，但 larger runners 仍收费（本工作流未使用）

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
├── scripts/                  # 本地构建与发布（CI 不可用时的备用路径）
│   ├── build-mac.sh          # macOS universal dmg + app.zip
│   ├── build-win.ps1         # Windows portable exe
│   └── release.sh            # 汇总 dist/ 三资产并上传 Release
├── .github/workflows/release.yml  # CI 自动构建（public 仓库，标准 runner 免费）
├── dist/                     # 本地备用产物（.gitignore 忽略）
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