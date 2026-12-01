#!/usr/bin/env bash
# 本地构建 macOS universal 产物（.dmg + .app.zip），统一输出到 dist/
# 替代原 GitHub Actions 的 build-mac + "Zip .app bundle" 两步。
#
# 用法（在项目根目录，普通终端里执行）：
#   npm run build:local:mac      或      bash scripts/build-mac.sh
#
# 注意：dmg 打包阶段 hdiutil 需要挂载卷。若在 WorkBuddy 等沙箱环境内代为执行，
#       需关闭沙箱；用户自己在 macOS 终端执行则无此限制。
set -euo pipefail

cd "$(dirname "$0")/.."
ROOT="$PWD"

VER="$(node -p "JSON.parse(require('fs').readFileSync('src-tauri/tauri.conf.json','utf8')).version")"
echo "==> 版本 v$VER"

# universal 产物需要两个架构的 Rust target；缺哪个补哪个（不会改动全局配置）
for t in aarch64-apple-darwin x86_64-apple-darwin; do
  if ! rustup target list --installed | grep -qx "$t"; then
    echo "==> 缺少 Rust target $t，安装中..."
    rustup target add "$t"
  fi
done

# 未配置 Apple 开发者证书，跳过签名与公证（与 CI 一致）
export CSC_IDENTITY_AUTO_DISCOVERY=false

echo "==> 构建 universal .app + dmg（Rust 冷编译约 8-15 分钟）"
npx tauri build --target universal-apple-darwin --bundles app,dmg

BUNDLE="$ROOT/src-tauri/target/universal-apple-darwin/release/bundle"
DIST="$ROOT/dist"
mkdir -p "$DIST"

# 用 glob 而非 find -quit（BSD find 不支持 -quit），定位 Tauri 原始产物
shopt -s nullglob
DMGS=("$BUNDLE"/dmg/*.dmg)
APPS=("$BUNDLE"/macos/*.app)
if [ ${#DMGS[@]} -eq 0 ]; then echo "!! 未找到 dmg：$BUNDLE/dmg"; exit 1; fi
if [ ${#APPS[@]} -eq 0 ]; then echo "!! 未找到 .app：$BUNDLE/macos"; exit 1; fi
DMG="${DMGS[0]}"
APP="${APPS[0]}"

# 显式规范命名，与已发布的 Release 资产保持一致（避免空格带来的 CLI/URL 麻烦）
DMG_OUT="$DIST/Folder.Diff_${VER}_universal.dmg"
ZIP_OUT="$DIST/Folder.Diff_${VER}_universal.app.zip"
cp -f "$DMG" "$DMG_OUT"
( cd "$(dirname "$APP")" && zip -r -y -q "$ZIP_OUT" "$(basename "$APP")" )

echo "==> macOS 产物已输出到 dist/："
ls -lh "$DMG_OUT" "$ZIP_OUT"
echo "==> 下一步：在 Windows 机器上跑 build-win.ps1，再执行 release.sh 汇总上传"
