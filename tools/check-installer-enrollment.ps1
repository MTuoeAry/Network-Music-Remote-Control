# PowerShell 7 on Windows. Build a test-only installer around the versioned release EXE.
# Never run the public installer here: its uninstall registration and shortcuts are shared.
param([string]$Compiler = $env:ISCC_PATH)
#Requires -Version 7
$ErrorActionPreference = 'Stop'
if (!$Compiler) { $Compiler = 'ISCC.exe' }
$repo = Split-Path $PSScriptRoot -Parent
$release = Join-Path $repo 'artifacts\desktop-release'
$meta = Get-Content (Join-Path $release 'latest.json') -Raw | ConvertFrom-Json
if ($meta.version -notmatch '^\d+\.\d+\.\d+$') { throw 'Invalid release version' }
$publish = Join-Path $release $meta.version
$payload = Join-Path $publish 'Nmrc.Desktop.exe'
if ((Get-FileHash $payload).Hash -ne $meta.sha256) { throw 'Unexpected release EXE' }
if ($env:NMRC_REGISTRATION_TOKEN) { throw 'Run without the legacy registration token' }

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
$id = [guid]::NewGuid().ToString('N')
$jobDir = (New-Item -ItemType Directory -Path (Join-Path $repo ".temp\installer-$id")).FullName
Write-Output "Isolated test directory: $jobDir"
$scriptPath = Join-Path $jobDir 'Check.iss'
$source = Get-Content (Join-Path $repo 'installer\OrangeRemote.iss') -Raw -Encoding utf8
# Preserve Tasks and the two Run conditions. Redirect all installation effects to
# the new directory. In silent mode exercise the actions normally run on Finish.
function Replace-InstallerLine([string]$pattern, [string]$value) {
    $regex = [regex]::new("(?m)^$pattern\r?$")
    if ($regex.Matches($script:source).Count -ne 1) { throw "Recheck installer isolation: $pattern" }
    $script:source = $regex.Replace($script:source, { param($m) $value })
}
Replace-InstallerLine 'AppId=.*' "AppId=Test$id"
Replace-InstallerLine 'AppMutex=.*' "AppMutex=TestApp$id"
Replace-InstallerLine 'SetupMutex=.*' "SetupMutex=TestSetup$id"
Replace-InstallerLine 'OutputBaseFilename=.*' 'OutputBaseFilename=OrangeRemote-IsolatedTest'
Replace-InstallerLine 'Compression=.*' 'Compression=zip/1'
Replace-InstallerLine 'DefaultDirName=.*' ("DefaultDirName=$jobDir\install" + [Environment]::NewLine + 'CreateUninstallRegKey=no')
Replace-InstallerLine 'SetupIconFile=.*' "SetupIconFile=$repo\apps\desktop\Assets\OrangeRemote.ico"
Replace-InstallerLine 'LicenseFile=.*' "LicenseFile=$repo\LICENSE"
$source = $source.Replace('{autoprograms}', '{app}\programs').Replace('{autodesktop}', '{app}\desktop')
$source = $source.Replace('Flags: nowait postinstall skipifsilent', 'Flags: nowait')
$source = $source.Replace('Parameters: "--restore"', 'Parameters: "--profile ""{app}\profile"" --restore"')
$source = $source.Replace('exe"; Description:', 'exe"; Parameters: "--profile ""{app}\profile"""; Description:')
$actions = ($source -split '(?m)^\[Run\]\s*')[1] -split '(?m)^\[' | Select-Object -First 1
$lines = @($actions -split '\r?\n' | Where-Object { $_.Trim() })
if ($lines.Count -ne 2 -or ($lines | Where-Object { !$_.StartsWith('Filename: "{app}\Nmrc.Desktop.exe"; Parameters: "--profile ""{app}\profile""') }) -or
    $source -match '\{auto|\{localappdata\}|\[(Registry|UninstallRun)\]') { throw 'Unexpected installer actions' }
Set-Content $scriptPath $source -Encoding utf8BOM
& $Compiler '/Q' "/DReleaseVersion=$($meta.version)" "/DPublishDir=$publish" "/DInstallerOutput=$jobDir" $scriptPath
if ($LASTEXITCODE -ne 0) { throw 'Isolated installer compilation failed' }
$setup = Join-Path $jobDir 'OrangeRemote-IsolatedTest.exe'

function Invoke-TestSetup([string]$program, [string[]]$options) {
    $process = Start-Process -FilePath $program -ArgumentList (@('/VERYSILENT','/SUPPRESSMSGBOXES','/NORESTART') + $options) -WindowStyle Hidden -PassThru
    try {
        if (!$process.WaitForExit(90000) -or $process.ExitCode -ne 0) { throw "Setup failed: $program ($($process.ExitCode))" }
    } finally { $process.Dispose() }
}

function Wait-ClientControl([string]$path, [string]$controlId) {
    $condition = [System.Windows.Automation.PropertyCondition]::new(
        [System.Windows.Automation.AutomationElement]::AutomationIdProperty, $controlId)
    $deadline = [DateTime]::UtcNow.AddSeconds(25)
    do {
        Start-Sleep -Milliseconds 200
        $client = Get-Process -Name Nmrc.Desktop -ErrorAction SilentlyContinue | Where-Object Path -eq $path
        if (!$client) { continue }
        $handle = $client.MainWindowHandle
        if ($handle -eq [IntPtr]::Zero) { $client.Dispose(); continue }
        try {
            $window = [System.Windows.Automation.AutomationElement]::FromHandle($handle)
            $item = $window.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $condition)
            if ($item -and $item.Current.IsEnabled -and !$item.Current.IsOffscreen -and
                ($controlId -ne 'PairingCodeText' -or $item.Current.Name -match '^[A-Z2-9]{18}$')) { return $client }
        } catch [System.Windows.Automation.ElementNotAvailableException] {
            # The enrollment dialog closes before the main window becomes available.
        }
        $client.Dispose()
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "Missing $controlId on installed client"
}

$listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
$listener.Start()
$port = $listener.LocalEndpoint.Port
$listener.Stop()
$worker = Start-Process -FilePath (Get-Command node.exe).Source -WindowStyle Hidden -PassThru -WorkingDirectory (Join-Path $repo 'apps\cloud') -ArgumentList @(
    '..\..\node_modules\wrangler\bin\wrangler.js','dev','--local','--ip','127.0.0.1','--port',$port,'--persist-to',('"'+$jobDir+'\worker"')
) -RedirectStandardOutput "$jobDir\worker.log" -RedirectStandardError "$jobDir\worker.err"
try {
    $ready = $false
    for ($i=0; $i -lt 60 -and !$worker.HasExited; $i++) {
        Start-Sleep -Milliseconds 400
        try {
            $health = Invoke-RestMethod "http://127.0.0.1:$port/api/health" -TimeoutSec 2 -NoProxy
            if ($health.ok -and $health.cloudVersion -eq 1) { $ready = $true; break }
        } catch { continue }
    }
    if (!$ready) { throw 'Local Worker unavailable' }
    foreach ($mode in 'restore','new') {
        $target = Join-Path $jobDir "$mode installation"
        $exe = Join-Path $target 'Nmrc.Desktop.exe'
        $profileDir = (New-Item -ItemType Directory -Path "$target\profile").FullName
        $config = Join-Path $profileDir 'config.json'
        @{ ServerUrl="ws://127.0.0.1:$port/ws"; DeviceName='Installer check'; AutoStart=$false; DeviceId=$null; DeviceToken=$null } |
            ConvertTo-Json | Set-Content $config -Encoding ascii
        $before = (Get-FileHash $config).Hash
        $options = @("/DIR=""$target""", "/LOG=""$jobDir\$mode.log""")
        if ($mode -eq 'restore') { $options += '/TASKS="restore"' }
        try {
            Invoke-TestSetup $setup $options
            if ((Get-FileHash $exe).Hash -ne $meta.sha256) { throw 'Installed payload mismatch' }
            if (!(Test-Path "$target\programs\Orange Remote.lnk")) { throw 'Missing programs shortcut' }
            if ($mode -eq 'restore') {
                $client = Wait-ClientControl $exe 'ImportButton'
                try {
                    if (!$client.CloseMainWindow() -or !$client.WaitForExit(5000)) { throw 'Recovery failed to cancel' }
                } finally { $client.Dispose() }
                if ((Get-FileHash $config).Hash -ne $before) { throw 'Restore changed identity' }
                Write-Output 'PASS: restore task opens file selection entry and cancels without enrolling'
            } else {
                (Wait-ClientControl $exe 'PairingCodeText').Dispose()
                if ((Get-FileHash $config).Hash -eq $before -or (Get-FileHash "$config.bak").Hash -ne (Get-FileHash $config).Hash) {
                    throw 'First enrollment did not persist a matching backup'
                }
                Write-Output 'PASS: default tasks enroll on loopback and display a pairing code'
            }
            if (Test-Path "$profileDir\enrollment.pending.json") { throw 'Unexpected pending identity' }
        } finally {
            Get-Process -Name Nmrc.Desktop -ErrorAction SilentlyContinue | Where-Object Path -eq $exe | ForEach-Object {
                $_.Kill()
                $_.WaitForExit()
                $_.Dispose()
            }
        }
        $saved = (Get-FileHash $config).Hash
        # Allow newly launched image mappings to settle after process exit.
        # Silent uninstall can return 0 with a leftover EXE, so check files too.
        Start-Sleep -Seconds 6
        Invoke-TestSetup "$target\unins000.exe" @("/LOG=""$jobDir\$mode-uninstall.log""")
        if ((Test-Path $exe) -or (Test-Path "$target\programs\Orange Remote.lnk") -or
            (Get-FileHash $config).Hash -ne $saved) { throw "Unexpected uninstall result, see $mode-uninstall.log" }
        Write-Output "PASS: $mode installed release bytes and uninstalled without changing the test profile"
    }
} finally {
    if (!$worker.HasExited) { $worker.Kill($true); $worker.WaitForExit() }
}
