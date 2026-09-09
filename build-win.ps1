param(
    [ValidateSet("all", "portable")]
    [string]$Target = "all",
    [switch]$AllowInsecureTls
)
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

$proxy = (npm config get https-proxy).Trim()
if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($proxy) -or $proxy -eq "null") {
    throw "npm https-proxy is not configured. Run: npm config set https-proxy http://proxy-host:port"
}

$env:HTTP_PROXY = $proxy
$env:HTTPS_PROXY = $proxy
$env:http_proxy = $proxy
$env:https_proxy = $proxy
$env:npm_config_proxy = $proxy
$env:npm_config_https_proxy = $proxy
$env:NODE_USE_SYSTEM_CA = "1"
if ($AllowInsecureTls) {
    $env:NODE_TLS_REJECT_UNAUTHORIZED = "0"
}
$electronBuilder = Join-Path $PSScriptRoot "node_modules\.bin\electron-builder.cmd"
if (-not (Test-Path $electronBuilder)) {
    throw "electron-builder is not installed. Run: npm install"
}

$caFile = $null
if ([string]::IsNullOrWhiteSpace($env:NODE_EXTRA_CA_CERTS)) {
    $caCertificate = Get-ChildItem Cert:\CurrentUser\Root -ErrorAction SilentlyContinue |
        Where-Object { $_.Subject -match "VW-CA-TLS-Interception-Root" } |
        Select-Object -First 1
    if ($caCertificate) {
        $caFile = Join-Path $env:TEMP "folder-diff-vw-proxy-ca.pem"
        $base64 = [Convert]::ToBase64String($caCertificate.RawData)
        $pem = "-----BEGIN CERTIFICATE-----`r`n"
        for ($offset = 0; $offset -lt $base64.Length; $offset += 64) {
            $length = [Math]::Min(64, $base64.Length - $offset)
            $pem += $base64.Substring($offset, $length) + "`r`n"
        }
        $pem += "-----END CERTIFICATE-----`r`n"
        [System.IO.File]::WriteAllText($caFile, $pem, [System.Text.Encoding]::ASCII)
        $env:NODE_EXTRA_CA_CERTS = $caFile
    }
}

try {
    if ($Target -eq "portable") {
        & $electronBuilder --win portable
    } else {
        & $electronBuilder --win
    }
    if ($LASTEXITCODE -ne 0) {
        exit $LASTEXITCODE
    }
} finally {
    if ($caFile) {
        Remove-Item $caFile -Force -ErrorAction SilentlyContinue
    }
}
