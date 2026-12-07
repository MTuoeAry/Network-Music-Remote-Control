# Click a button by name inside a browser window via UI Automation.
# Used to trigger the SMTC control page during stage 0 verification.
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File .\uia-click.ps1 -ProcessName msedge -ButtonName 播放

param(
    [Parameter(Mandatory = $true)]
    [string]$ProcessName,

    [Parameter(Mandatory = $true)]
    [string]$ButtonName
)

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

$procs = Get-Process -Name $ProcessName -ErrorAction SilentlyContinue |
    Where-Object { $_.MainWindowHandle -ne 0 }

if ($procs.Count -eq 0) {
    Write-Output "RESULT=NO_WINDOW"
    exit 1
}

foreach ($proc in $procs) {
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($proc.MainWindowHandle)
    if ($null -eq $root) { continue }

    $cond = New-Object System.Windows.Automation.PropertyCondition(
        [System.Windows.Automation.AutomationElement]::NameProperty, $ButtonName)
    $btn = $root.FindFirst(
        [System.Windows.Automation.TreeScope]::Descendants, $cond)

    if ($null -ne $btn) {
        $pattern = $null
        if ($btn.TryGetCurrentPattern(
                [System.Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) {
            $pattern.Invoke()
            Write-Output "RESULT=INVOKED WINDOW=[$($proc.MainWindowTitle)] BUTTON=$ButtonName"
            exit 0
        } else {
            Write-Output "RESULT=NO_INVOKE_PATTERN WINDOW=[$($proc.MainWindowTitle)]"
            exit 1
        }
    }
}

Write-Output "RESULT=BUTTON_NOT_FOUND NAME=$ButtonName"
exit 1
