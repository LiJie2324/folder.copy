# ============================================================
# 一次性配置：npm --ignore-scripts + curl 手动下 Electron
# ============================================================

$projectDir = "C:\WorkSpace\Github\folder.copy"
$projectNpmrc = Join-Path $projectDir ".npmrc"
$backupNpmrc = "$projectNpmrc.bak"
$proxy = "http://10.42.70.236:8080"

# ---------- 1. 关闭残留进程 ----------
Write-Host "`u{1F527} 关闭残留进程..." -ForegroundColor Yellow
Get-Process node, npm -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Seconds 3

# ---------- 2. 测试代理 ----------
Write-Host "`u{1F50D} 测试代理..." -ForegroundColor Yellow
try {
    $headers = & curl.exe -s -o $null -w "%{http_code}" --proxy $proxy --insecure --max-time 15 -I https://github.com
    if ($headers -match "200") {
        Write-Host "`u{2705} curl 通过代理可达 GitHub" -ForegroundColor Green
    } else {
        Write-Host "`u{274C} 代理返回: $headers" -ForegroundColor Red
        return
    }
} catch {
    Write-Host "`u{274C} 代理不可达：$_" -ForegroundColor Red
    return
}

# ---------- 3. 项目级 .npmrc ----------
if (Test-Path $projectNpmrc) {
    Copy-Item $projectNpmrc $backupNpmrc -Force
    Write-Host "`u{1F4E6} 已备份原 .npmrc" -ForegroundColor Cyan
}
"registry=https://registry.npmjs.org" | Out-File -FilePath $projectNpmrc -Encoding utf8 -Force
Write-Host "`u{2705} 临时 .npmrc" -ForegroundColor Green

try {
    Set-Location $projectDir
    Remove-Item -Recurse -Force node_modules -ErrorAction SilentlyContinue
    Remove-Item -Force package-lock.json -ErrorAction SilentlyContinue

    # ---------- 4. npm install --ignore-scripts ----------
    Write-Host "`u{1F4E6} 安装依赖（跳过 postinstall）..." -ForegroundColor Cyan
    npm install --ignore-scripts

    # ---------- 5. 读取 Electron 版本 ----------
    $pkg = Get-Content package.json -Raw | ConvertFrom-Json
    $electronVersion = ($pkg.devDependencies.electron -replace '^[\^~]', '')
    Write-Host "`u{1F50D} Electron 版本: $electronVersion" -ForegroundColor Cyan

    # ---------- 6. 用 curl 手动下载 ----------
    $zipUrl = "https://github.com/electron/electron/releases/download/v$electronVersion/electron-v$electronVersion-win32-x64.zip"
    $zipPath = "$env:TEMP\electron-$electronVersion.zip"
    Write-Host "`u{1F4E5} 下载: $zipUrl" -ForegroundColor Cyan
    curl.exe -L --proxy $proxy --insecure -o $zipPath $zipUrl

    if (-not (Test-Path $zipPath) -or (Get-Item $zipPath).Length -lt 1MB) {
        Write-Host "`u{274C} 下载失败或文件异常" -ForegroundColor Red
        return
    }
    $sizeMB = [math]::Round((Get-Item $zipPath).Length / 1MB, 1)
    Write-Host "`u{2705} 下载完成 ($sizeMB MB)" -ForegroundColor Green

    # ---------- 7. 解压到 node_modules/electron/dist/ ----------
    $dest = "node_modules\electron\dist"
    if (Test-Path $dest) { Remove-Item -Recurse -Force $dest }
    New-Item -ItemType Directory -Path $dest -Force | Out-Null

    $tempExtract = "$env:TEMP\electron-extract-$electronVersion"
    if (Test-Path $tempExtract) { Remove-Item -Recurse -Force $tempExtract }
    New-Item -ItemType Directory -Path $tempExtract -Force | Out-Null
    Expand-Archive $zipPath -DestinationPath $tempExtract -Force

    # 把解压后的内部目录里的内容平铺到 dist
    Get-ChildItem $tempExtract | ForEach-Object {
        Move-Item $_.FullName $dest -Force
    }
    Remove-Item -Recurse -Force $tempExtract
    Remove-Item $zipPath

    Write-Host "`u{2705} Electron 二进制已就位" -ForegroundColor Green

    # ---------- 8. 验证 ----------
    $version = & "$dest\electron.exe" --version 2>&1
    Write-Host "`u{1F389} Electron 版本: $version" -ForegroundColor Green
    Write-Host ""
    Write-Host "`u{2705} 全部就绪！执行 npm start 启动应用" -ForegroundColor Green
} finally {
    # ---------- 9. 清理 .npmrc ----------
    if (Test-Path $backupNpmrc) {
        Move-Item $backupNpmrc $projectNpmrc -Force
        Write-Host "`u{1F504} 已恢复原 .npmrc" -ForegroundColor Cyan
    } elseif (Test-Path $projectNpmrc) {
        Remove-Item $projectNpmrc -Force
        Write-Host "`u{1F5D1} 已删除临时 .npmrc" -ForegroundColor Cyan
    }
}
