#!/usr/bin/env bash
# 把 dist/ 下的三个产物发布到 GitHub Release（本地执行，不触发 Actions，零费用）。
# 替代原 GitHub Actions 的 release job。
#
# 用法（macOS/Linux 终端，或 Windows 的 Git Bash）：
#   bash scripts/release.sh
#
# 说明：
#   - 用 gh CLI 直接调 GitHub API，只上传二进制资产，不跑任何 runner
#   - tag 名从 src-tauri/tauri.conf.json 的 version 读取（v<version>）
#   - 本机若出现 `CONNECT tunnel failed, response 502`（代理挂了），用非污染绕行：
#       env -u https_proxy -u HTTPS_PROXY -u http_proxy -u HTTP_PROXY bash scripts/release.sh
set -euo pipefail

cd "$(dirname "$0")/.."

VER="$(node -p "JSON.parse(require('fs').readFileSync('src-tauri/tauri.conf.json','utf8')).version")"
TAG="v$VER"

shopt -s nullglob
files=(
  "dist/Folder.Diff_${VER}_universal.dmg"
  "dist/Folder.Diff_${VER}_universal.app.zip"
  "dist/Folder.Diff.${VER}.portable.exe"
)

missing=0
for f in "${files[@]}"; do
  if [ ! -f "$f" ]; then
    echo "!! 缺少产物：$f"
    missing=1
  fi
done
if [ "$missing" -ne 0 ]; then
  echo ""
  echo "请先在 macOS 跑 build-mac.sh、在 Windows 跑 build-win.ps1，"
  echo "并把产物汇总到同一台机器的 dist/ 目录后再发布。"
  exit 1
fi

echo "==> 待发布资产（tag $TAG）："
ls -lh "${files[@]}"

if gh release view "$TAG" >/dev/null 2>&1; then
  echo "==> Release $TAG 已存在，更新资产"
  gh release upload "$TAG" "${files[@]}" --clobber
else
  echo "==> 创建 Release $TAG"
  gh release create "$TAG" \
    --title "$TAG" \
    --notes-file .github/release-notes.md \
    --generate-notes \
    "${files[@]}"
fi

echo "==> 完成："
gh release view "$TAG" --json url,tagName,assets -q '.url, .tagName, (.assets[].name)'
