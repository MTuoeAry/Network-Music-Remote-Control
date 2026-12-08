# Click a named button inside the NMRC client window via UI Automation.
# Pure ASCII comments: Windows PowerShell 5.1 mis-parses non-ASCII script files.
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File .\click-client.ps1 -ButtonName "设备管理"

param(
    [Parameter(Mandatory = $true)]
    [string]$ButtonName
)

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

$proc = Get-Process -Name 'Nmrc.Desktop' -ErrorAction SilentlyContinue |
    Where-Object { $_.MainWindowHandle -ne 0 } |
    Select-Object -First 1

if (-not $proc) {
    Write-Output 'RESULT=NO_WINDOW'
    exit 1
}

$root = [System.Windows.Automation.AutomationElement]::FromHandle($proc.MainWindowHandle)
if ($null -eq $root) {
    Write-Output 'RESULT=ROOT_NULL'
    exit 1
}

# Match by Name, and also try RadioButton / Button control types
$nameCond = New-Object System.Windows.Automation.PropertyCondition(
    [System.Windows.Automation.AutomationElement]::NameProperty, $ButtonName)

$target = $root.FindFirst(
    [System.Windows.Automation.TreeScope]::Descendants, $nameCond)

if ($null -eq $target) {
    Write-Output "RESULT=NOT_FOUND NAME=$ButtonName"
    exit 1
}

# SelectionItemPattern works for nav radio buttons; InvokePattern for regular buttons
$pattern = $null
if ($target.TryGetCurrentPattern(
        [System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$pattern)) {
    $pattern.Select()
    Write-Output "RESULT=SELECTED NAME=$ButtonName"
    exit 0
}

if ($target.TryGetCurrentPattern(
        [System.Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) {
    $pattern.Invoke()
    Write-Output "RESULT=INVOKED NAME=$ButtonName"
    exit 0
}

# TogglePattern for check boxes: only switch it on, never silently switch it off
if ($target.TryGetCurrentPattern(
        [System.Windows.Automation.TogglePattern]::Pattern, [ref]$pattern)) {
    $state = $pattern.Current.ToggleState
    if ($state -eq [System.Windows.Automation.ToggleState]::Off) {
        $pattern.Toggle()
        Write-Output "RESULT=TOGGLED_ON NAME=$ButtonName"
    } else {
        Write-Output "RESULT=ALREADY_ON NAME=$ButtonName"
    }
    exit 0
}

Write-Output "RESULT=NO_PATTERN NAME=$ButtonName"
exit 1
