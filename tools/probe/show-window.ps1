# Show and foreground the client window even if it was hidden to tray.
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File .\show-window.ps1

param(
    [string]$ProcessName = 'Nmrc.Desktop'
)

Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class WinShow {
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
    public const int SW_RESTORE = 9;
    public const int SW_SHOW = 5;
}
'@

$proc = Get-Process -Name $ProcessName -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if ($null -eq $proc) {
    Write-Output 'RESULT=NO_PROCESS'
    exit 1
}

$h = $proc.MainWindowHandle
[void][WinShow]::ShowWindow($h, [WinShow]::SW_RESTORE)
[void][WinShow]::ShowWindow($h, [WinShow]::SW_SHOW)
[void][WinShow]::SetForegroundWindow($h)
Start-Sleep -Milliseconds 400

$visible = [WinShow]::IsWindowVisible($h)
Write-Output ("RESULT=OK HWND=" + $h + " VISIBLE=" + $visible)
