# Bring the NMRC client window to the foreground (for screenshots / verification).
# Pure ASCII comments: Windows PowerShell 5.1 mis-parses non-ASCII script files.

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class WinFocus {
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
    [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
}
'@

$p = Get-Process -Name 'Nmrc.Desktop' -ErrorAction SilentlyContinue |
    Where-Object { $_.MainWindowHandle -ne 0 } |
    Select-Object -First 1

if (-not $p) {
    Write-Output 'RESULT=NO_WINDOW'
    exit 1
}

# SW_RESTORE = 9
[WinFocus]::ShowWindow($p.MainWindowHandle, 9) | Out-Null
[WinFocus]::BringWindowToTop($p.MainWindowHandle) | Out-Null
[WinFocus]::SetForegroundWindow($p.MainWindowHandle) | Out-Null

Start-Sleep -Seconds 2
Write-Output "RESULT=OK TITLE=[$($p.MainWindowTitle)] HWND=$($p.MainWindowHandle)"
