# Resize a window by title match (for mobile-viewport verification screenshots).
# Pure ASCII comments: Windows PowerShell 5.1 mis-parses non-ASCII script files.
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File .\resize-window.ps1 -Title "音乐遥控器" -Width 420 -Height 900

param(
    [Parameter(Mandatory = $true)]
    [string]$Title,

    [int]$Width = 420,
    [int]$Height = 900
)

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class WinResize {
    [DllImport("user32.dll")] public static extern bool MoveWindow(
        IntPtr hWnd, int X, int Y, int nWidth, int nHeight, bool bRepaint);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
}
'@

$proc = Get-Process -ErrorAction SilentlyContinue |
    Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle -like "*$Title*" } |
    Select-Object -First 1

if (-not $proc) {
    Write-Output "RESULT=NO_WINDOW TITLE=$Title"
    exit 1
}

# SW_RESTORE = 9
[WinResize]::ShowWindow($proc.MainWindowHandle, 9) | Out-Null
[WinResize]::MoveWindow($proc.MainWindowHandle, 40, 40, $Width, $Height, $true) | Out-Null
[WinResize]::SetForegroundWindow($proc.MainWindowHandle) | Out-Null

Start-Sleep -Seconds 1
Write-Output "RESULT=OK TITLE=[$($proc.MainWindowTitle)] SIZE=${Width}x${Height}"
