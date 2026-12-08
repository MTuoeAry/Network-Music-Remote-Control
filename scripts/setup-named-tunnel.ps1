# Configure a Cloudflare Named Tunnel (stable entry point).
#
# Prerequisites:
#   1. Domain registered and verified;
#   2. Domain added to Cloudflare, nameservers switched and zone Active;
#   3. `cloudflared tunnel login` completed in a browser for that zone.
#
# Usage:
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\setup-named-tunnel.ps1 `
#     -Hostname music.orangestar.asia -TunnelName nmrc-orangestar -LocalPort 8787
#
# This script only creates a tunnel, writes config.yml and adds a DNS record.
# It does NOT install a Windows service and does NOT start the tunnel,
# so no system-level change happens without explicit confirmation.

param(
    [string]$Hostname = 'music.orangestar.asia',
    [string]$TunnelName = 'nmrc-orangestar',
    [int]$LocalPort = 8787
)

$ErrorActionPreference = 'Stop'

function Find-Cloudflared {
    $cmd = Get-Command cloudflared -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }

    $candidates = @(
        'C:\Program Files (x86)\cloudflared\cloudflared.exe',
        'C:\Program Files\cloudflared\cloudflared.exe',
        (Join-Path $env:LOCALAPPDATA 'cloudflared\cloudflared.exe')
    )
    foreach ($path in $candidates) {
        if (Test-Path $path) { return $path }
    }
    return $null
}

$cf = Find-Cloudflared
if (-not $cf) {
    Write-Output 'RESULT=NO_CLOUDFLARED'
    Write-Output 'cloudflared not found. Install it first.'
    exit 1
}

$configDir = Join-Path $env:USERPROFILE '.cloudflared'
$certPath = Join-Path $configDir 'cert.pem'
if (-not (Test-Path $certPath)) {
    Write-Output 'RESULT=NOT_LOGGED_IN'
    Write-Output ('Run this first: "' + $cf + '" tunnel login')
    Write-Output 'Pick the zone in the browser, then run this script again.'
    exit 2
}

Write-Output ('Using cloudflared: ' + $cf)

$tunnelId = $null
$listJson = & $cf tunnel list --output json 2>$null
if (($LASTEXITCODE -eq 0) -and $listJson) {
    try {
        $tunnels = $listJson | ConvertFrom-Json
        $existing = $tunnels | Where-Object { $_.name -eq $TunnelName } | Select-Object -First 1
        if ($existing) { $tunnelId = $existing.id }
    } catch {
        # Fall through to the create branch when the JSON shape changes.
    }
}

if (-not $tunnelId) {
    Write-Output ('Creating tunnel: ' + $TunnelName)
    $createOutput = (& $cf tunnel create $TunnelName 2>&1 | Out-String)
    $match = [regex]::Match($createOutput, '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}')
    if (-not $match.Success) {
        Write-Output 'RESULT=CREATE_FAILED'
        Write-Output $createOutput
        exit 3
    }
    $tunnelId = $match.Value
} else {
    Write-Output ('Reusing tunnel: ' + $TunnelName + ' (' + $tunnelId + ')')
}

$credentials = Join-Path $configDir ($tunnelId + '.json')
if (-not (Test-Path $credentials)) {
    Write-Output 'RESULT=MISSING_CREDENTIALS'
    Write-Output ('Missing credentials file: ' + $credentials)
    exit 4
}

$configPath = Join-Path $configDir 'config.yml'
if (Test-Path $configPath) {
    $backup = $configPath + '.bak-' + (Get-Date -Format 'yyyyMMddHHmmss')
    Copy-Item $configPath $backup
    Write-Output ('Backed up existing config: ' + $backup)
}

$configLines = @(
    ('tunnel: ' + $tunnelId),
    ('credentials-file: ' + $credentials),
    '',
    'ingress:',
    ('  - hostname: ' + $Hostname),
    ('    service: http://127.0.0.1:' + $LocalPort),
    '  - service: http_status:404',
    ''
)
Set-Content -Path $configPath -Value $configLines -Encoding ASCII
Write-Output ('Wrote config: ' + $configPath)

Write-Output ('Routing DNS: ' + $Hostname + ' -> ' + $TunnelName)
& $cf tunnel route dns $TunnelName $Hostname

Write-Output ''
Write-Output '========== done, next steps =========='
Write-Output ('1) Run tunnel: "' + $cf + '" tunnel run ' + $TunnelName)
Write-Output ('2) Start server with stable URL: npm run start:server -- --public-url https://' + $Hostname)
Write-Output ('3) Verify: curl https://' + $Hostname + '/api/health')
Write-Output ''
Write-Output 'Optional autostart (requires admin, installs a Windows service):'
Write-Output ('  "' + $cf + '" service install')
Write-Output ''
Write-Output 'RESULT=OK'
