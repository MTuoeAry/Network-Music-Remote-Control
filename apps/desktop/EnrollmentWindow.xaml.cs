using System;
using System.IO;
using System.Net.Http;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using Microsoft.Win32;
using Nmrc.Desktop.Net;

namespace Nmrc.Desktop;

public partial class EnrollmentWindow : Window
{
    private readonly CancellationTokenSource _lifetime = new();
    private bool _connecting;

    public bool EnrolledAutomatically { get; private set; }

    public EnrollmentWindow(bool restore)
    {
        InitializeComponent();
        if (restore)
        {
            // Give an existing owner a deterministic path before any new identity is issued.
            Title = "Orange Remote · 恢复授权";
            Heading.Text = "恢复这台电脑的授权";
            Instructions.Text = "请选择这台电脑原来的 .device.json 文件。恢复后可以继续使用原手机授权。";
            ConnectionProgress.Visibility = Visibility.Collapsed;
            ImportError.Text = "此窗口不会自动申请新身份。若要新建，请关闭窗口后正常打开 Orange Remote。";
            RecoveryOptions.IsExpanded = true;
            ImportButton.Style = (Style)FindResource("ButtonPrimary");
            Loaded += (_, _) => ImportButton.Focus();
        }
        else Loaded += async (_, _) => await ConnectAsync();
        if (ClientConfig.IsIsolatedProfile) Title += "（测试）";
        Closed += (_, _) => _lifetime.Cancel();
    }

    private async void OnRetry(object sender, RoutedEventArgs e) => await ConnectAsync();

    private async Task ConnectAsync()
    {
        if (_connecting) return;
        _connecting = true;
        RetryButton.Visibility = Visibility.Collapsed;
        RecoveryOptions.IsEnabled = false;
        ConnectionProgress.Visibility = Visibility.Visible;
        ImportError.Text = "正在连接…";
        try
        {
            await DeviceEnrollmentClient.EnrollAsync(ClientConfig.Load(), _lifetime.Token);
            if (!_lifetime.IsCancellationRequested)
            {
                EnrolledAutomatically = true;
                DialogResult = true;
            }
        }
        catch (OperationCanceledException)
        {
            if (!_lifetime.IsCancellationRequested) ImportError.Text = "连接超时，请检查网络后重试。";
        }
        catch (HttpRequestException) { ImportError.Text = "暂时无法连接，请检查网络后重试。"; }
        catch (System.Text.Json.JsonException) { ImportError.Text = "云端返回内容异常，请稍后重试。"; }
        catch (Exception ex) when (ex is InvalidOperationException or InvalidDataException or IOException or UnauthorizedAccessException)
        { ImportError.Text = ex is InvalidOperationException or InvalidDataException ? ex.Message : "首次连接记录暂时无法保存，请检查配置目录的权限与空间后重试。"; }
        finally
        {
            _connecting = false;
            if (!_lifetime.IsCancellationRequested)
            {
                ConnectionProgress.Visibility = Visibility.Collapsed;
                RetryButton.Visibility = Visibility.Visible;
                RecoveryOptions.IsEnabled = true;
            }
        }
    }

    private void OnImport(object sender, RoutedEventArgs e)
    {
        var picker = new OpenFileDialog
        {
            Title = "选择设备授权文件",
            Filter = "Orange Remote 设备授权 (*.json)|*.json",
            CheckFileExists = true,
            Multiselect = false,
        };
        if (picker.ShowDialog(this) != true) return;
        try
        {
            ClientConfig.ImportEnrollment(picker.FileName);
            DialogResult = true;
        }
        catch (Exception ex) when (ex is InvalidDataException or IOException or UnauthorizedAccessException or ArgumentException)
        {
            ImportError.Text = ex is InvalidDataException ? ex.Message
                : "无法导入授权文件。请检查文件和配置目录是否可读写，然后重试。";
        }
    }
}
