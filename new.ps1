$ErrorActionPreference = "Stop"
$PSNativeCommandUseErrorActionPreference = $false
Set-Location $PSScriptRoot

# Reuse the proxy already configured for npm instead of assuming a local proxy.
$proxy = (npm config get https-proxy).Trim()
if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($proxy) -or $proxy -eq "null") {
    throw "npm https-proxy is not configured. Run: npm config set https-proxy http://proxy-host:port"
}

$env:HTTP_PROXY = $proxy
$env:HTTPS_PROXY = $proxy
$env:http_proxy = $proxy
$env:https_proxy = $proxy
$env:ELECTRON_GET_USE_PROXY = "1"
$env:npm_config_proxy = $proxy
$env:npm_config_https_proxy = $proxy
$env:NODE_OPTIONS = ($env:NODE_OPTIONS -replace '(^|\s)--use-system-ca(?=\s|$)', ' ').Trim()
if ([string]::IsNullOrWhiteSpace($env:NODE_OPTIONS)) {
    Remove-Item Env:NODE_OPTIONS -ErrorAction SilentlyContinue
}

# The corporate proxy can reach GitHub release assets, while npmmirror is blocked.
Remove-Item Env:ELECTRON_MIRROR -ErrorAction SilentlyContinue

Write-Host "Installing dependencies through $proxy ..." -ForegroundColor Cyan
npm install --ignore-scripts
if ($LASTEXITCODE -ne 0) {
    throw "npm install failed with exit code $LASTEXITCODE"
}

$lockFile = Get-Content (Join-Path $PSScriptRoot "package-lock.json") -Raw | ConvertFrom-Json -AsHashtable
$electronVersion = $lockFile.packages['node_modules/electron'].version
if ([string]::IsNullOrWhiteSpace($electronVersion)) {
    throw "Unable to determine the Electron version from package-lock.json"
}

$archiveName = "electron-v$electronVersion-win32-x64.zip"
$releaseUrl = "https://github.com/electron/electron/releases/download/v$electronVersion"
$tempDir = Join-Path $env:TEMP "folder-diff-electron-$electronVersion"
$archivePath = Join-Path $tempDir $archiveName
$checksumsPath = Join-Path $tempDir "SHASUMS256.txt"
$electronModule = Join-Path $PSScriptRoot "node_modules\electron"
$electronDist = Join-Path $electronModule "dist"
$electronExe = Join-Path $electronDist "electron.exe"
$electronPathFile = Join-Path $electronModule "path.txt"

if (Test-Path $electronExe) {
    [System.IO.File]::WriteAllText($electronPathFile, "electron.exe", [System.Text.Encoding]::ASCII)
    $installedVersion = (Get-Item $electronExe).VersionInfo.ProductVersion
    if ($installedVersion -eq $electronVersion) {
        Write-Host "Electron v$installedVersion is already installed. Run: npm start" -ForegroundColor Green
        return
    }
}

function Invoke-ProxyDownload([string]$Url, [string]$OutputPath) {
    & curl.exe --location --fail --show-error --insecure `
        --proxy $proxy --retry 10 --retry-delay 2 --retry-all-errors --continue-at - `
        --output $OutputPath $Url
    if ($LASTEXITCODE -ne 0) {
        throw "Download failed with exit code $LASTEXITCODE`: $Url"
    }
}

try {
    New-Item -ItemType Directory -Path $tempDir -Force | Out-Null

    Write-Host "Downloading Electron $electronVersion ..." -ForegroundColor Cyan
    Invoke-ProxyDownload "$releaseUrl/$archiveName" $archivePath
    Invoke-ProxyDownload "$releaseUrl/SHASUMS256.txt" $checksumsPath

    $checksumPattern = '^([a-fA-F0-9]{64})\s+\*?' + [regex]::Escape($archiveName) + '$'
    $checksumLine = Select-String -Path $checksumsPath -Pattern $checksumPattern
    if (-not $checksumLine) {
        throw "Checksum for $archiveName was not found in SHASUMS256.txt"
    }

    $expectedHash = $checksumLine.Matches[0].Groups[1].Value
    $actualHash = (Get-FileHash -Path $archivePath -Algorithm SHA256).Hash
    if ($actualHash -ne $expectedHash) {
        throw "Electron archive checksum mismatch"
    }

    Remove-Item -Recurse -Force $electronDist -ErrorAction SilentlyContinue
    New-Item -ItemType Directory -Path $electronDist -Force | Out-Null
    Expand-Archive -Path $archivePath -DestinationPath $electronDist -Force
    [System.IO.File]::WriteAllText($electronPathFile, "electron.exe", [System.Text.Encoding]::ASCII)
} finally {
    Remove-Item -Recurse -Force $tempDir -ErrorAction SilentlyContinue
}

$installedVersion = (Get-Item $electronExe).VersionInfo.ProductVersion
if ($installedVersion -ne $electronVersion) {
    throw "Electron verification failed: expected $electronVersion, found $installedVersion"
}

Write-Host "Electron v$installedVersion is ready. Run: npm start" -ForegroundColor Green