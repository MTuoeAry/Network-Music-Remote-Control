using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading.Tasks;

namespace Nmrc.Desktop.Platform;

/// <summary>用户明确点击后刷新自己的桌面外壳，处理退出客户端后仍残留的空白预览。</summary>
internal static class TaskSwitcherRepair
{
    [DllImport("user32.dll")] private static extern IntPtr GetShellWindow();
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);

    public static async Task<string> RunAsync()
    {
        GetWindowThreadProcessId(GetShellWindow(), out uint shellId);
        if (shellId == 0) throw new InvalidOperationException("没有找到当前 Windows 桌面，请稍后重试。");
        using var shellProcess = Process.GetProcessById((int)shellId);
        string explorer = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "explorer.exe");
        if (shellProcess.SessionId != Process.GetCurrentProcess().SessionId
            || !string.Equals(shellProcess.MainModule?.FileName, explorer, StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("桌面进程身份发生变化，已取消清理。");
        var folders = ReadFolders();
        shellProcess.Kill();
        await shellProcess.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(8));
        await Task.Delay(1500);
        if (GetShellWindow() == IntPtr.Zero)
        {
            Process.Start(new ProcessStartInfo(explorer) { UseShellExecute = false });
            await Task.Delay(1500);
        }
        var restored = ReadFolders();
        foreach (string path in folders)
        {
            if (restored.Contains(path) || !Directory.Exists(path)) continue;
            var start = new ProcessStartInfo(explorer) { UseShellExecute = false };
            start.ArgumentList.Add(path);
            Process.Start(start);
        }
        return "任务栏已刷新，请按 Alt+Tab 检查空白预览；原文件夹已尝试恢复。";
    }

    private static HashSet<string> ReadFolders()
    {
        var folders = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        object? shell = null;
        object? windows = null;
        try
        {
            var type = Type.GetTypeFromProgID("Shell.Application");
            if (type is null) return folders;
            shell = Activator.CreateInstance(type);
            if (shell is null) return folders;
            windows = ((dynamic)shell).Windows();
            foreach (object window in (System.Collections.IEnumerable)windows)
            {
                try
                {
                    if (!string.Equals(Path.GetFileName((string)((dynamic)window).FullName), "explorer.exe", StringComparison.OrdinalIgnoreCase)) continue;
                    if (Uri.TryCreate((string)((dynamic)window).LocationURL, UriKind.Absolute, out var uri) && uri.IsFile) folders.Add(uri.LocalPath);
                }
                finally { if (Marshal.IsComObject(window)) Marshal.ReleaseComObject(window); }
            }
        }
        catch (COMException) { /* 文件夹恢复失败不应阻止清理 */ }
        finally
        {
            if (windows is not null && Marshal.IsComObject(windows)) Marshal.ReleaseComObject(windows);
            if (shell is not null && Marshal.IsComObject(shell)) Marshal.ReleaseComObject(shell);
        }
        return folders;
    }
}
