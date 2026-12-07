# Explore the UI Automation tree of a target window to locate controls
# (play button, song list items) during stage 0 verification.
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File .\uia-explore.ps1 -ProcessName cloudmusic -MaxNodes 400

param(
    [Parameter(Mandatory = $true)]
    [string]$ProcessName,

    [int]$MaxNodes = 400,

    [switch]$ControlsOnly
)

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

$proc = Get-Process -Name $ProcessName -ErrorAction SilentlyContinue |
    Where-Object { $_.MainWindowHandle -ne 0 } |
    Select-Object -First 1

if ($null -eq $proc) {
    Write-Output "RESULT=NO_WINDOW"
    exit 1
}

Write-Output "WINDOW_HANDLE=$($proc.MainWindowHandle)"
Write-Output "WINDOW_TITLE=$($proc.MainWindowTitle)"

$root = [System.Windows.Automation.AutomationElement]::FromHandle($proc.MainWindowHandle)
if ($null -eq $root) {
    Write-Output "RESULT=ROOT_NULL"
    exit 1
}

$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
$stack = New-Object System.Collections.Stack
$stack.Push(@{ Element = $root; Depth = 0 })

$count = 0
while ($stack.Count -gt 0 -and $count -lt $MaxNodes) {
    $node = $stack.Pop()
    $el = $node.Element
    $depth = $node.Depth
    $count++

    $ct = $el.Current.ControlType.ProgrammaticName -replace '^ControlType\.', ''
    $name = $el.Current.Name
    $aid = $el.Current.AutomationId
    $cls = $el.Current.ClassName
    $enabled = $el.Current.IsEnabled

    $isInteresting = $name -ne '' -or $aid -ne ''
    if (-not $ControlsOnly -or $isInteresting) {
        $indent = ' ' * ($depth * 2)
        Write-Output "$indent[$ct] name='$name' id='$aid' class='$cls' enabled=$enabled"
    }

    $child = $walker.GetFirstChild($el)
    while ($null -ne $child) {
        $stack.Push(@{ Element = $child; Depth = $depth + 1 })
        $child = $walker.GetNextSibling($child)
    }
}

Write-Output "NODES_VISITED=$count"
Write-Output "RESULT=OK"
