using System;
using System.Windows;
using System.Windows.Forms;

namespace Nmrc.Desktop;

/// <summary>
/// 系统托盘图标与菜单。
/// </summary>
/// <remarks>
/// 关闭窗口时最小化到托盘，后台继续运行；
/// 托盘菜单提供「显示主窗口」与「退出」。
/// 使用 WinForms NotifyIcon（WPF 无内置托盘控件）。
/// </remarks>
public sealed class TrayIcon : IDisposable
{
    private readonly NotifyIcon _notifyIcon;
    private readonly Window _window;
    private bool _disposed;

    public TrayIcon(Window window)
    {
        _window = window;

        var menu = new ContextMenuStrip();
        var showItem = new ToolStripMenuItem("显示主窗口");
        showItem.Click += (_, _) => ShowWindow();
        var exitItem = new ToolStripMenuItem("退出");
        exitItem.Click += (_, _) => ExitApplication();

        menu.Items.Add(showItem);
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add(exitItem);

        _notifyIcon = new NotifyIcon
        {
            Text = "音乐遥控器",
            Visible = true,
            ContextMenuStrip = menu,
            Icon = LoadIcon(),
        };

        _notifyIcon.DoubleClick += (_, _) => ShowWindow();

        // 关闭窗口时最小化到托盘而非退出
        _window.Closing += OnWindowClosing;
    }

    /// <summary>加载托盘图标。资源缺失时回退到系统默认图标。</summary>
    private static System.Drawing.Icon LoadIcon()
    {
        try
        {
            string? exePath = Environment.ProcessPath;
            if (!string.IsNullOrWhiteSpace(exePath))
            {
                var icon = System.Drawing.Icon.ExtractAssociatedIcon(exePath);
                if (icon is not null) return icon;
            }
        }
        catch
        {
            // 回退到系统图标
        }

        return System.Drawing.SystemIcons.Application;
    }

    private void OnWindowClosing(object? sender, System.ComponentModel.CancelEventArgs e)
    {
        // 关闭窗口 → 隐藏到托盘
        e.Cancel = true;
        _window.Hide();
    }

    private void ShowWindow()
    {
        _window.Show();
        _window.WindowState = WindowState.Normal;
        _window.Activate();
    }

    private void ExitApplication()
    {
        _window.Closing -= OnWindowClosing;
        System.Windows.Application.Current.Shutdown();
    }

    /// <summary>显示气泡通知。</summary>
    public void ShowNotification(string title, string message)
    {
        try
        {
            _notifyIcon.BalloonTipTitle = title;
            _notifyIcon.BalloonTipText = message;
            _notifyIcon.ShowBalloonTip(3000);
        }
        catch
        {
            // 通知失败不影响主流程
        }
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;

        _window.Closing -= OnWindowClosing;
        _notifyIcon.Visible = false;
        _notifyIcon.Dispose();
    }
}
