using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;

using QRCoder;

using Nmrc.Desktop.Net;
using Nmrc.Desktop.Players;

namespace Nmrc.Desktop;
/// <summary>绑定列表项。</summary>
public sealed class BindingItem
{
    public required string BindingId { get; init; }
    public required string ClientName { get; init; }

    /// <summary>在线状态与绑定/活跃时间，用于区分多台手机。</summary>
    public required string BoundText { get; init; }
}

/// <summary>
/// 主窗口：展示服务状态、绑定二维码与设备管理。
/// </summary>
/// <remarks>
/// 界面严格按 doc/DESIGN.md 实现：能力检测为 false 的项不展示，
/// 状态以桌面端真实读取结果为准，不做任何乐观更新。
/// </remarks>
public partial class MainWindow : Window
{
    private readonly ClientConfig _config;
    private readonly AppService _service;
    private readonly DispatcherTimer _expiryTimer;
    private long _pairingExpiresAt;
    private string? _pairingUrl;

    public MainWindow(ClientConfig config, AppService service)
    {
        InitializeComponent();

        _config = config;
        _service = service;

        _service.SnapshotChanged += OnSnapshotChanged;
        _service.ConnectionChanged += OnConnectionChanged;
        _service.PairOfferReceived += OnPairOfferReceived;
        _service.BindingsChanged += OnBindingsChanged;
        _service.ErrorOccurred += OnErrorOccurred;

        _expiryTimer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(1) };
        _expiryTimer.Tick += OnExpiryTick;

        Loaded += OnLoaded;
        Closed += OnClosed;
    }

    private void OnLoaded(object sender, RoutedEventArgs e)
    {
        DeviceNameText.Text = _config.DeviceName;
        ServerUrlBox.Text = _config.ServerUrl;
        AutoStartCheck.IsChecked = _config.AutoStart;

        RefreshDiagnostic();
        ApplySnapshot(_service.LatestSnapshot);
        ApplyConnection(_service.ConnectionState);
    }

    private void OnClosed(object? sender, EventArgs e)
    {
        _expiryTimer.Stop();
        _service.SnapshotChanged -= OnSnapshotChanged;
        _service.ConnectionChanged -= OnConnectionChanged;
        _service.PairOfferReceived -= OnPairOfferReceived;
        _service.BindingsChanged -= OnBindingsChanged;
        _service.ErrorOccurred -= OnErrorOccurred;
    }

    // -------------------------------------------------------------------------
    // 导航
    // -------------------------------------------------------------------------

    private void OnNavChecked(object sender, RoutedEventArgs e)
    {
        if (PanelStatus is null) return;

        PanelStatus.Visibility = NavStatus.IsChecked == true ? Visibility.Visible : Visibility.Collapsed;
        PanelDevices.Visibility = NavDevices.IsChecked == true ? Visibility.Visible : Visibility.Collapsed;
        PanelSettings.Visibility = NavSettings.IsChecked == true ? Visibility.Visible : Visibility.Collapsed;

        // 切到设备管理页时刷新绑定列表
        if (NavDevices.IsChecked == true)
        {
            _service.RefreshBindings();
        }
    }

    // -------------------------------------------------------------------------
    // 状态刷新
    // -------------------------------------------------------------------------

    private void OnSnapshotChanged(object? sender, PlaybackSnapshot snapshot)
        => Dispatcher.Invoke(() => ApplySnapshot(snapshot));

    private void ApplySnapshot(PlaybackSnapshot? snapshot)
    {
        if (snapshot is null)
        {
            TrackTitle.Text = "未在播放";
            TrackArtist.Text = "—";
            PlayerName.Text = "未检测到播放器";
            StatusPlayback.Text = "—";
            StatusVolume.Text = "—";
            CapabilitiesText.Text = "—";
            _ = UpdateCoverAsync(null);
            return;
        }

        if (snapshot.Track is not null && !string.IsNullOrWhiteSpace(snapshot.Track.Title))
        {
            TrackTitle.Text = snapshot.Track.Title;
            // 歌手缺失时回退到提示文本，不留空
            TrackArtist.Text = string.IsNullOrWhiteSpace(snapshot.Track.Artist)
                ? "未知歌手"
                : snapshot.Track.Artist;
        }
        else
        {
            TrackTitle.Text = "未在播放";
            TrackArtist.Text = "—";
        }

        PlayerName.Text = snapshot.Player?.Name ?? "未检测到播放器";
        StatusPlayer.Text = snapshot.Player?.Name ?? "未检测到播放器";
        StatusPlayback.Text = snapshot.Status switch
        {
            "playing" => "播放中",
            "paused" => "已暂停",
            _ => "未在播放",
        };

        // 音量始终为系统主音量，按需求明确提示
        StatusVolume.Text = snapshot.Muted
            ? $"{snapshot.Volume}%（已静音）"
            : $"{snapshot.Volume}%（Windows 系统音量）";

        CapabilitiesText.Text = BuildCapabilitiesText(snapshot.Capabilities);

        // 封面按内容 ID 去重加载，避免每次状态刷新都重读图片
        _ = UpdateCoverAsync(snapshot.Track?.CoverId);
    }

    /// <summary>已展示的封面 ID，避免重复读取。</summary>
    private string? _shownCoverId;

    /// <summary>
    /// 读取并展示真实封面。
    /// 封面不可用时回退占位图，不以假图占位。
    /// </summary>
    private async Task UpdateCoverAsync(string? coverId)
    {
        if (string.Equals(coverId, _shownCoverId, StringComparison.Ordinal)) return;
        _shownCoverId = coverId;

        if (string.IsNullOrWhiteSpace(coverId))
        {
            ShowCoverPlaceholder();
            return;
        }

        try
        {
            var cover = await _service.GetCoverAsync();
            if (cover is null)
            {
                ShowCoverPlaceholder();
                return;
            }

            var image = new BitmapImage();
            using (var stream = new MemoryStream(cover.Value.Data))
            {
                image.BeginInit();
                image.CacheOption = BitmapCacheOption.OnLoad;
                image.StreamSource = stream;
                image.EndInit();
            }
            image.Freeze();

            Dispatcher.Invoke(() =>
            {
                CoverBorder.Background = new ImageBrush(image) { Stretch = Stretch.UniformToFill };
                CoverBorder.Child = null;
            });
        }
        catch
        {
            // 封面读取失败不影响主流程，保留占位
            ShowCoverPlaceholder();
        }
    }

    /// <summary>恢复封面占位（无封面或读取失败）。</summary>
    private void ShowCoverPlaceholder()
    {
        Dispatcher.Invoke(() =>
        {
            CoverBorder.Background = (Brush)FindResource("BrushSurfaceHighlight");
            CoverBorder.Child = new TextBlock
            {
                Text = "♪",
                FontSize = 32,
                Foreground = (Brush)FindResource("BrushTextTertiary"),
                HorizontalAlignment = HorizontalAlignment.Center,
                VerticalAlignment = VerticalAlignment.Center,
            };
        });
    }

    /// <summary>生成能力说明，明确列出不支持项，避免用户困惑。</summary>
    private static string BuildCapabilitiesText(PlayerCapabilities caps)
    {
        var supported = new List<string>();
        var unsupported = new List<string>();

        void Add(bool ok, string name)
        {
            if (ok) supported.Add(name);
            else unsupported.Add(name);
        }

        Add(caps.PlayPause, "播放 / 暂停");
        Add(caps.Previous, "上一首");
        Add(caps.Next, "下一首");
        Add(caps.Metadata, "歌名与歌手");
        Add(caps.Cover, "封面");
        Add(caps.Album, "专辑信息");
        Add(caps.Seek, "播放进度");
        Add(caps.PlayMode, "播放模式");

        string text = string.Empty;
        if (supported.Count > 0) text += "可用：" + string.Join("、", supported);
        if (unsupported.Count > 0)
        {
            if (text.Length > 0) text += "\n";
            text += "不支持：" + string.Join("、", unsupported);
        }
        if (text.Length == 0) text = "当前没有可用的播放器会话";

        text += "\n音量控制作用于 Windows 系统主音量，播放器独立音量不可控。";
        return text;
    }

    private void OnConnectionChanged(object? sender, ConnectionState state)
        => Dispatcher.Invoke(() => ApplyConnection(state));

    private void ApplyConnection(ConnectionState state)
    {
        (string text, Brush dot) = state switch
        {
            ConnectionState.Connected => ("已连接", (Brush)FindResource("BrushOnline")),
            ConnectionState.Connecting => ("正在连接…", (Brush)FindResource("BrushWarning")),
            ConnectionState.Reconnecting => ("正在重连…", (Brush)FindResource("BrushWarning")),
            _ => ("未连接", (Brush)FindResource("BrushError")),
        };

        ConnText.Text = text;
        ConnDot.Fill = dot;
        StatusNetwork.Text = text;
    }

    private void OnErrorOccurred(object? sender, string message)
        => Dispatcher.Invoke(() =>
        {
            StatusNetwork.Text = message;
            RefreshDiagnostic();
        });

    // -------------------------------------------------------------------------
    // 绑定二维码
    // -------------------------------------------------------------------------

    private async void OnGenerateQrClick(object sender, RoutedEventArgs e)
    {
        GenerateQrButton.IsEnabled = false;
        try
        {
            await _service.RequestPairingAsync();
        }
        catch (Exception ex)
        {
            PairingExpiryText.Text = $"生成失败：{ex.Message}";
        }
        finally
        {
            GenerateQrButton.IsEnabled = true;
        }
    }

    private void OnPairOfferReceived(object? sender, (string Code, string Url, long ExpiresAt) offer)
        => Dispatcher.Invoke(() =>
        {
            _pairingUrl = offer.Url;
            _pairingExpiresAt = offer.ExpiresAt;
            PairingCodeText.Text = offer.Code;

            try
            {
                using var generator = new QRCodeGenerator();
                using var data = generator.CreateQrCode(offer.Url, QRCodeGenerator.ECCLevel.Q);
                using var qr = new PngByteQRCode(data);
                byte[] bytes = qr.GetGraphic(8);

                var image = new BitmapImage();
                using var stream = new MemoryStream(bytes);
                image.BeginInit();
                image.CacheOption = BitmapCacheOption.OnLoad;
                image.StreamSource = stream;
                image.EndInit();
                image.Freeze();
                QrImage.Source = image;

                CopyLinkButton.IsEnabled = true;
                _expiryTimer.Start();
                OnExpiryTick(this, EventArgs.Empty);
            }
            catch (Exception ex)
            {
                PairingExpiryText.Text = $"二维码渲染失败：{ex.Message}";
            }
        });

    private void OnExpiryTick(object? sender, EventArgs e)
    {
        if (_pairingExpiresAt == 0)
        {
            _expiryTimer.Stop();
            PairingExpiryText.Text = "不会自动过期 · 扫码绑定一次后失效 · 重新生成可换码";
            return;
        }
        long remainingMs = _pairingExpiresAt - DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        if (remainingMs <= 0)
        {
            _expiryTimer.Stop();
            PairingExpiryText.Text = "二维码已过期，请重新生成";
            QrImage.Source = null;
            CopyLinkButton.IsEnabled = false;
            return;
        }

        var remaining = TimeSpan.FromMilliseconds(remainingMs);
        PairingExpiryText.Text = $"有效期剩余 {remaining.Minutes} 分 {remaining.Seconds} 秒";
    }

    /// <summary>
    /// 复制「控制地址」而不是带一次性绑定码的链接。
    /// 绑定码扫码一次即作废，不适合当作日常入口；
    /// 控制地址则是同一个源，已绑定的手机打开即可直接控制。
    /// </summary>
    private void OnCopyLinkClick(object sender, RoutedEventArgs e)
    {
        if (string.IsNullOrWhiteSpace(_pairingUrl)) return;
        try
        {
            string controlUrl = new Uri(_pairingUrl).GetLeftPart(UriPartial.Path);
            Clipboard.SetText(controlUrl);
            PairingExpiryText.Text = "控制地址已复制，可在手机上收藏或添加到主屏幕";
        }
        catch
        {
            PairingExpiryText.Text = "复制失败，请手动输入绑定码";
        }
    }

    // -------------------------------------------------------------------------
    // 设备管理
    // -------------------------------------------------------------------------

    /// <summary>绑定状态说明：在线/离线 + 时间，便于区分多台手机。</summary>
    private static string DescribeBinding(BoundClient binding)
    {
        string bound = binding.BoundAt > 0
            ? DateTimeOffset.FromUnixTimeMilliseconds(binding.BoundAt).ToLocalTime().ToString("MM-dd HH:mm")
            : "未知";

        if (binding.Connected) return $"在线 · 绑定于 {bound}";

        if (binding.LastSeenAt is > 0)
        {
            string seen = DateTimeOffset.FromUnixTimeMilliseconds(binding.LastSeenAt.Value)
                .ToLocalTime()
                .ToString("MM-dd HH:mm");
            return $"离线 · 最后活跃 {seen}";
        }

        return $"离线 · 绑定于 {bound}";
    }

    private void OnBindingsChanged(object? sender, IReadOnlyList<BoundClient> bindings)
        => Dispatcher.Invoke(() =>
        {
            BindingsList.ItemsSource = bindings
                .Select(b => new BindingItem
                {
                    BindingId = b.BindingId,
                    ClientName = b.ClientName,
                    BoundText = DescribeBinding(b),
                })
                .ToList();

            BindingsEmptyText.Visibility = bindings.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
        });

    private async void OnRevokeClick(object sender, RoutedEventArgs e)
    {
        if (sender is not Button { Tag: string bindingId }) return;

        var result = MessageBox.Show(
            "撤销后该手机将无法再控制这台电脑，需要重新扫码绑定。确定撤销吗？",
            "撤销授权",
            MessageBoxButton.YesNo,
            MessageBoxImage.Warning);

        if (result != MessageBoxResult.Yes) return;

        // 撤销后由 AppService 负责刷新列表
        await _service.RevokeAsync(bindingId);
    }

    // -------------------------------------------------------------------------
    // 设置
    // -------------------------------------------------------------------------

    private void OnAutoStartChanged(object sender, RoutedEventArgs e)
    {
        _config.AutoStart = AutoStartCheck.IsChecked == true;
        _config.Save();
        AutoStartManager.Apply(_config.AutoStart);
    }

    private void OnSaveServerClick(object sender, RoutedEventArgs e)
    {
        string url = ServerUrlBox.Text.Trim();
        if (string.IsNullOrWhiteSpace(url))
        {
            MessageBox.Show("服务器地址不能为空", "设置", MessageBoxButton.OK, MessageBoxImage.Warning);
            return;
        }

        _config.ServerUrl = url;
        _config.Save();
        MessageBox.Show("已保存，重启客户端后生效。", "设置", MessageBoxButton.OK, MessageBoxImage.Information);
    }

    private void RefreshDiagnostic()
    {
        DiagnosticText.Text =
            $"客户端版本：0.1.0\n" +
            $"设备 ID：{_config.DeviceId ?? "未注册"}\n" +
            $"服务器：{_config.ServerUrl}\n" +
            $"系统：{Environment.OSVersion.VersionString}\n" +
            $"进程会话：{Process.GetCurrentProcess().SessionId}";
    }
}
