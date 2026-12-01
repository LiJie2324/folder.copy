# 本地构建 Windows 单文件便携 exe，输出到 dist/
# 替代原 GitHub Actions 的 build-win + "Rename artifact with version" 两步。
#
# 用法（在 Windows 机器的项目根目录执行）：
#   npm run build:local:win
#   或 powershell -ExecutionPolicy Bypass -File scripts\build-win.ps1
#
# 前提：Node.js >= 20、Rust（MSVC toolchain）、MSVC Build Tools、WebView2 运行时
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')
$root = (Get-Location).Path

$ver = (Get-Content src-tauri/tauri.conf.json -Raw | ConvertFrom-Json).version
Write-Host "==> 版本 v$ver"

if (-not (Test-Path 'node_modules/.bin/tauri.cmd')) {
  Write-Host "==> 未安装前端依赖，执行 npm install ..."
  npm install
  if ($LASTEXITCODE -ne 0) { throw "npm install 失败" }
}

# --no-bundle：跳过 NSIS/WiX，直接产出裸 exe（无 SFX 自解压、无需安装）
Write-Host "==> 构建 portable exe（Rust 冷编译约 8-15 分钟）"
npx tauri build --no-bundle
if ($LASTEXITCODE -ne 0) { throw "tauri build 失败" }

# --no-bundle 下 Tauri 不套用 productName，产物名是 Cargo crate 名 folder-diff.exe。
# 按实际产物定位，绝不硬编码 "Folder Diff.exe"（CI 曾因此踩坑）。
$releaseDir = 'src-tauri/target/release'
$dstName = "Folder.Diff.$ver.portable.exe"
$cand = @(Get-ChildItem -Path $releaseDir -Filter '*.exe' -File |
          Where-Object { $_.Name -ne $dstName })
if ($cand.Count -eq 0) { throw "No built .exe found under $releaseDir" }
Write-Host '==> 候选 exe：'
$cand | ForEach-Object { Write-Host ("   {0}  ({1:N2} MB)" -f $_.Name, ($_.Length / 1MB)) }

$exe = $cand | Where-Object { $_.Name -eq 'folder-diff.exe' } | Select-Object -First 1
if (-not $exe) { $exe = $cand | Sort-Object LastWriteTime -Descending | Select-Object -First 1 }

$dist = Join-Path $root 'dist'
New-Item -ItemType Directory -Force -Path $dist | Out-Null
$dst = Join-Path $dist $dstName
Copy-Item -LiteralPath $exe.FullName -Destination $dst -Force

Write-Host "==> Windows 产物已输出到 dist/："
Get-Item -LiteralPath $dst | Select-Object Name, @{N='MB';E={[math]::Round($_.Length/1MB,2)}}, FullName | Format-List
Write-Host "==> 下一步：把 macOS 的 dmg/app.zip 拷到本机 dist/，再执行 release 上传"
