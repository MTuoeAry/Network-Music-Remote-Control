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
    private LocalControl? _localControl;
    private bool _exiting;

    protected override async void OnStartup(StartupEventArgs e)
    {
        base.OnStartup(e);

        ShutdownMode = ShutdownMode.OnExplicitShutdown;
        bool restore = e.Args is ["--restore"] or ["--profile", _, "--restore"];
        if (e.Args is ["--profile", _] or ["--profile", _, "--restore"])
            ClientConfig.ProfileDirectory = System.IO.Path.GetFullPath(e.Args[1]);
        if (e.Args.Length == 2 && e.Args[0] == "--apply-update")
        {
            await Updates.UpdateInstaller.RunAsync(e.Args[1]);
            Shutdown();
            return;
        }
        if (e.Args.Length == 1 && e.Args[0] == "--exit")
        {
            bool accepted = await LocalControl.SendAsync("exit") is not null;
            Shutdown(accepted ? 0 : 2);
            return;
        }

        // 单实例保护
        string instance = ClientConfig.IsIsolatedProfile
            ? "NmrcRemoteControlTest-" + Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(ClientConfig.ProfileDirectory!)))
            : "NmrcRemoteControlSingleton";
        _mutex = new Mutex(true, instance, out bool createdNew);
        if (!createdNew)
        {
            await LocalControl.SendAsync("activate");
            Shutdown();
            return;
        }

        bool showPairing = false;
        try
        {
            _config = ClientConfig.Load();
            if (!_config.IsRegistered && (restore || string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("NMRC_REGISTRATION_TOKEN"))))
            {
                var enrollment = new EnrollmentWindow(restore);
                if (enrollment.ShowDialog() != true) { Shutdown(); return; }
                _config = ClientConfig.Load();
                if (!_config.IsRegistered) throw new InvalidOperationException("未能读取刚保存的电脑授权，请检查配置目录后重试。");
                showPairing = enrollment.EnrolledAutomatically;
            }
            var adapter = new SmtcPlayerAdapter(_config.PreferredPlayerId);
            _service = new AppService(_config, adapter, ClientConfig.ProfileDirectory);
            _service.ErrorOccurred += (_, message) =>
                Dispatcher.Invoke(() => _tray?.ShowNotification("音乐遥控器", message));
            await _service.StartAsync();
        }
        catch (Exception ex)
        {
            MessageBox.Show(
                $"启动失败：{ex.Message}",
                "音乐遥控器",
                MessageBoxButton.OK,
                MessageBoxImage.Error);
            Shutdown();
            return;
        }

        var window = new MainWindow(_config, _service, showPairing);
        _tray = new TrayIcon(window, _service, ExitAsync);
        if (_config.RecoveryNotice is not null) _tray.ShowNotification("配置恢复", _config.RecoveryNotice);

        MainWindow = window;
        window.Show();
        // 安装路径迁移后，沿用原开机启动偏好并指向当前实际程序。
        if (!ClientConfig.IsIsolatedProfile && _config.AutoStart) AutoStartManager.Apply(true);
        if (!ClientConfig.IsIsolatedProfile)
        {
            _localControl = new LocalControl();
            _localControl.Start(command => Dispatcher.InvokeAsync(() => command == "exit"
                ? ExitAsync() : ActivateAsync()).Task.Unwrap());
        }
    }

    private Task ActivateAsync()
    {
        MainWindow?.Show();
        if (MainWindow is not null) MainWindow.WindowState = WindowState.Normal;
        MainWindow?.Activate();
        return Task.CompletedTask;
    }

    public async Task ExitAsync()
    {
        if (_exiting) return;
        _exiting = true;
        if (MainWindow is Nmrc.Desktop.MainWindow window) window.CancelPendingUpdate();
        // 在第一个 await 之前移除托盘与菜单，避免异步 OnExit 提前结束而漏清理。
        _tray?.Dispose();
        _localControl?.Dispose();
        MainWindow?.Hide();
        try
        {
            if (_service is not null) await _service.DisposeAsync().AsTask().WaitAsync(TimeSpan.FromSeconds(8));
        }
        catch (Exception ex) { System.Diagnostics.Debug.WriteLine($"Shutdown: {ex.Message}"); }
        Shutdown();
    }

    protected override void OnExit(ExitEventArgs e)
    {
        _tray?.Dispose();
        _localControl?.Dispose();
        _mutex?.Dispose();
        base.OnExit(e);
    }
}
