using System;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;

using Nmrc.Desktop.Players;

// 启用 WinForms 后 System.Windows.Forms.Application 与 System.Windows.Application 冲突，
// 显式别名为 WPF 版本
using WpfApplication = System.Windows.Application;

namespace Nmrc.Desktop;

/// <summary>
/// 应用入口。
/// </summary>
/// <remarks>
/// 关闭窗口时最小化到系统托盘，后台继续运行（需求要求客户端可后台运行）。
/// 使用 Mutex 确保单实例，避免多个客户端抢占同一设备连接。
/// </remarks>
public partial class App : WpfApplication
{
    private static Mutex? _mutex;
    private ClientConfig? _config;
    private AppService? _service;
    private TrayIcon? _tray;

    protected override async void OnStartup(StartupEventArgs e)
    {
        base.OnStartup(e);

        // 单实例保护
        _mutex = new Mutex(true, "NmrcRemoteControlSingleton", out bool createdNew);
        if (!createdNew)
        {
            MessageBox.Show("音乐遥控器已在运行。", "提示", MessageBoxButton.OK, MessageBoxImage.Information);
            Shutdown();
            return;
        }

        _config = ClientConfig.Load();
        var adapter = new SmtcPlayerAdapter();
        _service = new AppService(_config, adapter);

        _service.ErrorOccurred += (_, message) =>
            Dispatcher.Invoke(() => _tray?.ShowNotification("音乐遥控器", message));

        try
        {
            await _service.StartAsync();
        }
        catch (Exception ex)
        {
            MessageBox.Show(
                $"启动失败：{ex.Message}\n\n请检查网络连接与服务器地址配置。",
                "音乐遥控器",
                MessageBoxButton.OK,
                MessageBoxImage.Error);
            Shutdown();
            return;
        }

        var window = new MainWindow(_config, _service);
        _tray = new TrayIcon(window, _service);

        MainWindow = window;
        window.Show();
    }

    protected override async void OnExit(ExitEventArgs e)
    {
        if (_service is not null)
        {
            await _service.DisposeAsync();
        }
        _tray?.Dispose();
        _mutex?.Dispose();
        base.OnExit(e);
    }
}
