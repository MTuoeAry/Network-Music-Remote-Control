# Run manually in an elevated PowerShell. Use -WhatIf to preview without changes.
# Only updates this checkout's desktop executable and restarts its server child.
[CmdletBinding(SupportsShouldProcess = $true)]
param()

$ErrorActionPreference = 'Stop'
$projectRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$desktopTarget = Join-Path $projectRoot 'artifacts\desktop-win-x64\Nmrc.Desktop.exe'
$desktopStaged = Join-Path $projectRoot '.temp\desktop-recovery\Nmrc.Desktop.exe'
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
if ($desktopProcesses.Count -gt 1 -or $serverProcesses.Count -ne 1) {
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
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Run PowerShell as administrator to restart the existing SYSTEM-owned server child.'
}

New-Item -ItemType Directory -Path $backupDir -Force | Out-Null
Copy-Item -LiteralPath $desktopTarget -Destination $backupPath -Force
foreach ($desktopProcess in $desktopProcesses) {
    Stop-Process -Id $desktopProcess.Id
    if (-not $desktopProcess.WaitForExit(10000)) { throw 'Desktop did not exit; update stopped.' }
}

try {
    Copy-Item -LiteralPath $desktopStaged -Destination $desktopTarget -Force
    $expectedHash = (Get-FileHash -LiteralPath $desktopStaged -Algorithm SHA256).Hash
    if ((Get-FileHash -LiteralPath $desktopTarget -Algorithm SHA256).Hash -ne $expectedHash) {
        throw 'Desktop copy verification failed.'
    }
    Stop-Process -Id $serverProcesses[0].ProcessId
    # The existing project supervisor restarts this child, rebuilding current sources.
    $deadline = [DateTime]::UtcNow.AddSeconds(60)
    $ready = $false
    while ([DateTime]::UtcNow -lt $deadline) {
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
    Write-Host 'Update completed. New QR codes do not expire automatically.' -ForegroundColor Green
    Write-Host 'In Safari, scan a new QR code and add the connected page to the Home Screen once.'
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
