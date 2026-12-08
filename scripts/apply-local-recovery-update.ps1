# Run manually in an elevated PowerShell. Use -WhatIf to preview without changes.
# Only updates this checkout's desktop executable and restarts its server child.
[CmdletBinding(SupportsShouldProcess = $true)]
param(
    [switch]$DesktopOnly,
    [string]$StagedExe
)

$ErrorActionPreference = 'Stop'
$projectRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$desktopTarget = Join-Path $projectRoot 'artifacts\desktop-win-x64\Nmrc.Desktop.exe'
$desktopStaged = $StagedExe
if (-not $desktopStaged) {
    $releaseRoot = Join-Path $projectRoot 'artifacts\desktop-release'
    $latestPath = Join-Path $releaseRoot 'latest.json'
    if (Test-Path -LiteralPath $latestPath) {
        $release = Get-Content -LiteralPath $latestPath -Raw | ConvertFrom-Json
        if ($release.version -notmatch '^\d{1,4}\.\d{1,4}\.\d{1,4}$') { throw 'Invalid release version' }
        $desktopStaged = Join-Path $releaseRoot ($release.version + '\Nmrc.Desktop.exe')
    } else {
        $desktopStaged = Join-Path $projectRoot '.temp\desktop-maintenance\Nmrc.Desktop.exe'
    }
}
$serverEntry = Join-Path $projectRoot 'apps\server\dist\index.js'
$backupDir = Join-Path $projectRoot '.temp\local-update-backup'
$backupPath = Join-Path $backupDir 'Nmrc.Desktop.exe'

foreach ($required in @($desktopTarget, $desktopStaged, $serverEntry)) {
    if (-not (Test-Path -LiteralPath $required -PathType Leaf)) {
        throw "Missing update file: $required"
    }
}

$desktopProcesses = @(Get-Process -Name 'Nmrc.Desktop' -ErrorAction SilentlyContinue |
    Where-Object { $_.Path -eq $desktopTarget })
$serverPattern = '(?i)(?:^|\s)"?' + [regex]::Escape($serverEntry) + '"?\s*$'
$serverProcesses = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
    Where-Object { $_.CommandLine -and $_.CommandLine -match $serverPattern })
if ($desktopProcesses.Count -gt 1 -or (-not $DesktopOnly -and $serverProcesses.Count -ne 1)) {
    throw 'Expected at most one project desktop and exactly one project server child.'
}

Write-Host "Project: $projectRoot"
Write-Host "Desktop update: $desktopStaged -> $desktopTarget"
Write-Host "Server child PID: $($serverProcesses[0].ProcessId)"
Write-Host 'Phone bindings, client configuration, scheduled tasks and tunnel are preserved.'
if (-not $PSCmdlet.ShouldProcess($projectRoot, 'Back up and replace desktop; restart project server and desktop')) {
    return
}

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
if (-not $DesktopOnly -and -not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Run PowerShell as administrator to restart the existing SYSTEM-owned server child.'
}

New-Item -ItemType Directory -Path $backupDir -Force | Out-Null
Copy-Item -LiteralPath $desktopTarget -Destination $backupPath -Force
foreach ($desktopProcess in $desktopProcesses) {
    # Use the new client's same-user control pipe, never force-kill the desktop.
    $exitRequest = Start-Process -FilePath $desktopStaged -ArgumentList '--exit' -PassThru -WindowStyle Hidden
    if (-not $exitRequest.WaitForExit(10000) -or $exitRequest.ExitCode -ne 0) {
        throw 'Close the legacy client using its tray Exit menu, then run this update again.'
    }
    if (-not $desktopProcess.WaitForExit(15000)) { throw 'Desktop did not exit normally; update stopped.' }
}

try {
    Copy-Item -LiteralPath $desktopStaged -Destination $desktopTarget -Force
    $expectedHash = (Get-FileHash -LiteralPath $desktopStaged -Algorithm SHA256).Hash
    if ((Get-FileHash -LiteralPath $desktopTarget -Algorithm SHA256).Hash -ne $expectedHash) {
        throw 'Desktop copy verification failed.'
    }
    if (-not $DesktopOnly) { Stop-Process -Id $serverProcesses[0].ProcessId -Force }
    # The existing project supervisor restarts this child, rebuilding current sources.
    $deadline = [DateTime]::UtcNow.AddSeconds(60)
    $ready = [bool]$DesktopOnly
    while (-not $ready -and [DateTime]::UtcNow -lt $deadline) {
        Start-Sleep -Milliseconds 500
        try {
            $response = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:8787/manifest.webmanifest' -TimeoutSec 2
            if ($response.StatusCode -eq 200 -and $response.Headers['Cache-Control'] -match 'no-store') {
                $ready = $true
                break
            }
        } catch { }
    }
    if (-not $ready) { throw 'Updated server did not become ready. Check logs/server.log.' }
    Start-Process -FilePath $desktopTarget -WorkingDirectory $projectRoot -WindowStyle Hidden
    Write-Host 'Update completed. Future desktop updates are available in Settings.' -ForegroundColor Green
} catch {
    $updateError = $_
    $running = @(Get-Process -Name 'Nmrc.Desktop' -ErrorAction SilentlyContinue |
        Where-Object { $_.Path -eq $desktopTarget })
    if ($running.Count -eq 0) {
        Copy-Item -LiteralPath $backupPath -Destination $desktopTarget -Force
        Start-Process -FilePath $desktopTarget -WorkingDirectory $projectRoot -WindowStyle Hidden
    }
    throw $updateError
}
