using System;
using Microsoft.Win32;

namespace Nmrc.Desktop;

/// <summary>
/// 开机自启管理。
/// </summary>
/// <remarks>
/// 写入当前用户的 Run 注册表项，无需管理员权限，符合最小权限原则。
/// </remarks>
public static class AutoStartManager
{
    private const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
    private const string ValueName = "NmrcRemoteControl";

    /// <summary>启用或禁用开机自启。</summary>
    public static void Apply(bool enabled)
    {
        try
        {
            using var key = Registry.CurrentUser.OpenSubKey(RunKey, writable: true);
            if (key is null) return;

            if (enabled)
            {
                string? exePath = Environment.ProcessPath;
                if (string.IsNullOrWhiteSpace(exePath)) return;
                // 路径含空格时加引号
                key.SetValue(ValueName, $"\"{exePath}\"");
            }
            else
            {
                key.DeleteValue(ValueName, throwOnMissingValue: false);
            }
        }
        catch
        {
            // 注册表写入失败不应影响主流程
        }
    }

    /// <summary>当前是否已启用开机自启。</summary>
    public static bool IsEnabled()
    {
        try
        {
            using var key = Registry.CurrentUser.OpenSubKey(RunKey, writable: false);
            return key?.GetValue(ValueName) is not null;
        }
        catch
        {
            return false;
        }
    }
}
