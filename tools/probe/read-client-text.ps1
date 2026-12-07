# Read the pairing code text from the NMRC client window via UI Automation.
# Pure ASCII comments: Windows PowerShell 5.1 mis-parses non-ASCII script files.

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

$texts = $root.FindAll(
    [System.Windows.Automation.TreeScope]::Descendants,
    (New-Object System.Windows.Automation.PropertyCondition(
        [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
        [System.Windows.Automation.ControlType]::Text)))

foreach ($t in $texts) {
    $name = $t.Current.Name
    if ($name -and $name.Length -gt 0) {
        Write-Output "TEXT=[$name]"
    }
}

Write-Output 'RESULT=OK'
