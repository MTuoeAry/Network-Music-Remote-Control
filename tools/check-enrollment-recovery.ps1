# Exercise --restore on the actual desktop build, without using the installed profile.
param([Parameter(Mandatory = $true)][string]$Exe)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

$repo = Split-Path $PSScriptRoot -Parent
$profileDir = Join-Path $repo ('.temp\recovery-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $profileDir | Out-Null
$config = Join-Path $profileDir 'config.json'
@{ServerUrl='ws://127.0.0.1:1/ws'; DeviceName='Recovery check'; AutoStart=$false; DeviceId=$null; DeviceToken=$null} |
    ConvertTo-Json | Set-Content -Path $config -Encoding ascii
$before = (Get-FileHash $config).Hash
$client = Start-Process -FilePath (Resolve-Path $Exe).Path -ArgumentList '--profile',('"' + $profileDir + '"'),'--restore' -PassThru
try {
    $condition = New-Object System.Windows.Automation.PropertyCondition(
        [System.Windows.Automation.AutomationElement]::AutomationIdProperty, 'ImportButton')
    $deadline = [DateTime]::UtcNow.AddSeconds(15)
    do {
        if ($client.HasExited) { throw 'Recovery exited before file selection' }
        $client.Refresh()
        if ($client.MainWindowHandle -ne 0) {
            $window = [System.Windows.Automation.AutomationElement]::FromHandle($client.MainWindowHandle)
            $button = $window.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $condition)
            if ($button -and $button.Current.IsEnabled -and !$button.Current.IsOffscreen) { break }
        }
        Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $deadline)
    if (!$button -or !$button.Current.IsEnabled -or $button.Current.IsOffscreen) { throw 'Recovery is not directly accessible' }
    if (!$client.CloseMainWindow() -or !$client.WaitForExit(5000)) { throw 'Recovery did not cancel cleanly' }
    if ((Test-Path "$profileDir\enrollment.pending.json") -or (Get-FileHash $config).Hash -ne $before) {
        throw 'Recovery tried to enroll or changed the identity before file selection'
    }
    Write-Output 'PASS: recovery starts with an accessible import button; cancel leaves no enrollment and preserves the profile'
} finally {
    if (!$client.HasExited) { $client.Kill() }
}
