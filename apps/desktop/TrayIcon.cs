using System;
using System.Windows;
using System.Windows.Forms;
using System.Threading.Tasks;

using Nmrc.Desktop.Players;

namespace Nmrc.Desktop;

/// <summary>
/// 系统托盘图标与菜单。
/// </summary>
/// <remarks>
/// 关闭窗口时最小化到托盘，后台继续运行；
/// 托盘菜单提供当前曲目、播放控制、「显示主窗口」与「退出」。
/// 使用 WinForms NotifyIcon（WPF 无内置托盘控件）。
/// </remarks>
public sealed class TrayIcon : IDisposable
{
    private readonly NotifyIcon _notifyIcon;
    private readonly Window _window;
    private readonly AppService _service;
    private readonly ToolStripMenuItem _nowPlayingItem;
    private readonly ToolStripMenuItem _playPauseItem;
    private readonly ToolStripMenuItem _previousItem;
    private readonly ToolStripMenuItem _nextItem;
    private bool _disposed;
    private readonly Func<Task> _exit;
    private readonly ContextMenuStrip _menu;

    public TrayIcon(Window window, AppService service, Func<Task> exit)
    {
        _window = window;
        _service = service;
        _exit = exit;

        var menu = new ContextMenuStrip();
        _menu = menu;

        // 当前曲目：仅作展示，不可点击
        _nowPlayingItem = new ToolStripMenuItem("未在播放") { Enabled = false };
        menu.Items.Add(_nowPlayingItem);
        menu.Items.Add(new ToolStripSeparator());

        // 播放控制：与手机端指令走同一执行与状态复查路径
        _playPauseItem = new ToolStripMenuItem("播放 / 暂停");
        _playPauseItem.Click += (_, _) => Execute(ControlCommand.PlayPause);
        _previousItem = new ToolStripMenuItem("上一首");
        _previousItem.Click += (_, _) => Execute(ControlCommand.Previous);
        _nextItem = new ToolStripMenuItem("下一首");
        _nextItem.Click += (_, _) => Execute(ControlCommand.Next);
        menu.Items.Add(_playPauseItem);
        menu.Items.Add(_previousItem);
        menu.Items.Add(_nextItem);

        menu.Items.Add(new ToolStripSeparator());
        var showItem = new ToolStripMenuItem("显示主窗口");
        showItem.Click += (_, _) => ShowWindow();
        var exitItem = new ToolStripMenuItem("退出");
        exitItem.Click += async (_, _) => await _exit();
        menu.Items.Add(showItem);
        menu.Items.Add(exitItem);

        _notifyIcon = new NotifyIcon
        {
            Text = "Orange Remote",
            Visible = true,
            ContextMenuStrip = menu,
            Icon = LoadIcon(),
        };

        _notifyIcon.DoubleClick += (_, _) => ShowWindow();

        // 关闭窗口时最小化到托盘而非退出
        _window.Closing += OnWindowClosing;

        _service.SnapshotChanged += OnSnapshotChanged;
        UpdateMenu(_service.LatestSnapshot);
    }

    /// <summary>状态变化时更新曲目与可用性。NotifyIcon 非 WPF 控件，需切回 UI 线程。</summary>
    private void OnSnapshotChanged(object? sender, PlaybackSnapshot snapshot)
        => _window.Dispatcher.Invoke(() => UpdateMenu(snapshot));

    private void UpdateMenu(PlaybackSnapshot? snapshot)
    {
        if (snapshot?.Track is { } track && !string.IsNullOrWhiteSpace(track.Title))
        {
            string artist = string.IsNullOrWhiteSpace(track.Artist) ? "未知歌手" : track.Artist;
            _nowPlayingItem.Text = Truncate($"{track.Title} — {artist}", 48);
            _notifyIcon.Text = Truncate($"{track.Title} — {artist}", 63); // NotifyIcon.Text 上限 63
        }
        else
        {
            _nowPlayingItem.Text = "未在播放";
            _notifyIcon.Text = "Orange Remote";
        }

        bool hasSession = snapshot?.Player is not null;
        _playPauseItem.Enabled = hasSession && (snapshot?.Capabilities.PlayPause ?? false);
        _previousItem.Enabled = hasSession && (snapshot?.Capabilities.Previous ?? false);
        _nextItem.Enabled = hasSession && (snapshot?.Capabilities.Next ?? false);

        _playPauseItem.Text = snapshot?.Status == "playing" ? "暂停" : "播放";
    }

    private static string Truncate(string text, int max)
        => text.Length <= max ? text : text[..(max - 1)] + "…";

    /// <summary>执行托盘控制指令；失败时用气泡提示，不静默失败。</summary>
    private async void Execute(ControlCommand command)
    {
        try
        {
            var (ok, error) = await _service.ExecuteLocalAsync(command);
            if (!ok)
            {
                ShowNotification("操作失败", error ?? "播放器未响应");
            }
        }
        catch (Exception ex)
        {
            ShowNotification("操作失败", ex.Message);
        }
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
        _service.SnapshotChanged -= OnSnapshotChanged;
        _notifyIcon.Visible = false;
        _notifyIcon.Dispose();
        _menu.Dispose();
    }
}
