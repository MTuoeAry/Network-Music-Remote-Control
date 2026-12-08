# Restart only this checkout's SYSTEM-owned server child. Administrator consent is required.
[CmdletBinding(SupportsShouldProcess = $true)]
param()
$ErrorActionPreference = 'Stop'
$projectRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$serverEntry = Join-Path $projectRoot 'apps\server\dist\index.js'
$resultPath = Join-Path $projectRoot '.temp\server-restart-result.json'
$servers = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
    Where-Object { $_.CommandLine -and $_.CommandLine.TrimEnd('"').EndsWith($serverEntry) })
if ($servers.Count -ne 1) { throw 'Expected exactly one project server child' }
if (-not $PSCmdlet.ShouldProcess($serverEntry, 'Restart the project server child')) { return }
try {
    $principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
    if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Administrator consent required' }
    # SYSTEM-owned children otherwise produce an interactive ownership prompt.
    Stop-Process -Id $servers[0].ProcessId -Force -ErrorAction Stop
    $deadline = [DateTime]::UtcNow.AddSeconds(60)
    $ready = $false
    while ([DateTime]::UtcNow -lt $deadline) {
        Start-Sleep -Milliseconds 500
        try { Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:8787/api/desktop/update' -TimeoutSec 2 | Out-Null }
        catch {
            if ($_.Exception.Response -and [int]$_.Exception.Response.StatusCode -eq 401) { $ready = $true; break }
        }
    }
    if (-not $ready) { throw 'Updated server endpoint did not become ready; see logs/server.log' }
    @{ success = $true; message = 'Updated server ready' } | ConvertTo-Json | Set-Content -LiteralPath $resultPath -Encoding UTF8
} catch {
    @{ success = $false; message = $_.Exception.Message } | ConvertTo-Json | Set-Content -LiteralPath $resultPath -Encoding UTF8
    exit 1
}
