<#
.SYNOPSIS
    Install the pinned Node.js version used by the NMRC server into a fixed directory.

.DESCRIPTION
    The server depends on better-sqlite3, whose native module is bound to a Node ABI.
    To stop depending on a Node managed by another application, this script downloads
    the official Node.js zip, verifies its SHA-256 and extracts it to a fixed path.

    No installer, no PATH change, no administrator rights. Delete the directory to undo.

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File scripts\autostart\install-node.ps1
#>
[CmdletBinding()]
param(
    [string]$Version = '22.23.5',
    [string]$Sha256 = '4a191082e9706866830379d577d2cc8a50c776fcd9436a8d061b063ed0d9a0e3',
    [string]$InstallDir = 'H:\tools\node22'
)

$ErrorActionPreference = 'Stop'
# 关闭进度条：否则下载与解压会刷出大量进度输出
$ProgressPreference = 'SilentlyContinue'

$nodeExe = Join-Path $InstallDir 'node.exe'
if (Test-Path $nodeExe) {
    $current = & $nodeExe -v
    if ($current -eq "v$Version") {
        "ALREADY_INSTALLED $current at $InstallDir"
        return
    }
    "Found $current at $InstallDir, replacing with v$Version"
}

$fileName = "node-v$Version-win-x64.zip"
$url = "https://nodejs.org/dist/v$Version/$fileName"
$tempZip = Join-Path ([System.IO.Path]::GetTempPath()) $fileName
$tempExtract = Join-Path ([System.IO.Path]::GetTempPath()) ("node-extract-" + [Guid]::NewGuid().ToString('N'))

try {
    "Downloading $url"
    Invoke-WebRequest -Uri $url -OutFile $tempZip -UseBasicParsing

    $actual = (Get-FileHash -Path $tempZip -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actual -ne $Sha256.ToLowerInvariant()) {
        throw "SHA-256 mismatch: expected $Sha256, got $actual"
    }
    "Checksum OK"

    if (Test-Path $InstallDir) {
        Remove-Item $InstallDir -Recurse -Force
    }
    New-Item -ItemType Directory -Path $InstallDir | Out-Null

    Expand-Archive -Path $tempZip -DestinationPath $tempExtract -Force
    $inner = Get-ChildItem -Path $tempExtract -Directory | Select-Object -First 1
    if (-not $inner) {
        throw "Unexpected archive layout: no top-level directory in $fileName"
    }
    Copy-Item -Path (Join-Path $inner.FullName '*') -Destination $InstallDir -Recurse -Force

    $installed = & $nodeExe -v
    "INSTALLED $installed at $InstallDir"
} finally {
    if (Test-Path $tempZip) { Remove-Item $tempZip -Force }
    if (Test-Path $tempExtract) { Remove-Item $tempExtract -Recurse -Force }
}
