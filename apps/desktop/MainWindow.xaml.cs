using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using System.Threading;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;

using QRCoder;

using Nmrc.Desktop.Net;
using Nmrc.Desktop.Players;
using Nmrc.Desktop.Updates;
using Nmrc.Desktop.Platform;
using Nmrc.Desktop.UI;
using System.Text.Json;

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
    private readonly DispatcherTimer _bindingRefreshTimer;
    private long _pairingExpiresAt;
    private string? _pairingUrl;
    private readonly ClientUpdater _updater;
    private DesktopRelease? _availableRelease;
    private bool _updateBusy;
    private CancellationTokenSource? _updateCancellation;
    private DateTime _updateResultWrittenAt;
    private bool _loadingSettings = true;
    private IReadOnlyList<BoundClient> _knownBindings = Array.Empty<BoundClient>();
    private bool _bindingsBusy;

    public MainWindow(ClientConfig config, AppService service)
    {
        InitializeComponent();

        _config = config;
        _service = service;
        _updater = new ClientUpdater(config);

        _service.SnapshotChanged += OnSnapshotChanged;
        _service.ConnectionChanged += OnConnectionChanged;
        _service.PairOfferReceived += OnPairOfferReceived;
        _service.BindingsChanged += OnBindingsChanged;
        _service.ErrorOccurred += OnErrorOccurred;
        _service.EntryHealthChanged += OnEntryHealthChanged;

        _expiryTimer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(1) };
        _expiryTimer.Tick += OnExpiryTick;
        _bindingRefreshTimer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(10) };
        _bindingRefreshTimer.Tick += (_, _) =>
        {
            if (NavDevices.IsChecked == true && !_bindingsBusy && _service.ConnectionState == ConnectionState.Connected)
                _service.RefreshBindings();
        };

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
        ApplyEntryHealth(_service.CurrentEntryHealth);
        _loadingSettings = false;
        _bindingRefreshTimer.Start();
    }

    private void OnClosed(object? sender, EventArgs e)
    {
        _expiryTimer.Stop();
        _bindingRefreshTimer.Stop();
        _service.SnapshotChanged -= OnSnapshotChanged;
        _service.ConnectionChanged -= OnConnectionChanged;
        _service.PairOfferReceived -= OnPairOfferReceived;
        _service.BindingsChanged -= OnBindingsChanged;
        _service.ErrorOccurred -= OnErrorOccurred;
        _service.EntryHealthChanged -= OnEntryHealthChanged;
        CancelPendingUpdate();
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
        if (NavSettings.IsChecked == true && IsLoaded) RefreshDiagnostic();
        if (NavStatus.IsChecked == true && IsLoaded) _service.RefreshEntryHealth();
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
            TrackArtist.Text = "在电脑上播放一首音乐";
            PlayerName.Text = "未检测到播放器";
            StatusPlayback.Text = "等待播放";
            PlaybackDot.Fill = StatusPlayback.Foreground = (Brush)FindResource("BrushTextTertiary");
            StatusVolume.Text = "—";
            TrackAlbumText.Visibility = Visibility.Collapsed;
            CapabilitiesText.Text = "检测到播放器后显示支持能力。";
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
            TrackArtist.Text = "在电脑上播放一首音乐";
        }

        PlayerName.Text = snapshot.Player?.Name ?? "未检测到播放器";
        StatusPlayback.Text = snapshot.Status switch
        {
            "playing" => "播放中",
            "paused" => "已暂停",
            _ => "未在播放",
        };
        PlaybackDot.Fill = StatusPlayback.Foreground = (Brush)FindResource(snapshot.Status == "playing" ? "BrushAccent" : "BrushTextSecondary");

        // 音量始终为系统主音量，按需求明确提示
        StatusVolume.Text = snapshot.Muted
            ? $"{snapshot.Volume}% · 已静音"
            : $"{snapshot.Volume}%";
        TrackAlbumText.Text = snapshot.Track?.Album ?? string.Empty;
        TrackAlbumText.Visibility = string.IsNullOrWhiteSpace(snapshot.Track?.Album) ? Visibility.Collapsed : Visibility.Visible;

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
            CoverBorder.Child = new System.Windows.Shapes.Path
            {
                Data = (Geometry)FindResource("IconMusic"),
                Width = 46, Height = 46, Stretch = Stretch.Uniform,
                Stroke = (Brush)FindResource("BrushTextTertiary"), StrokeThickness = 1.6,
                StrokeStartLineCap = PenLineCap.Round, StrokeEndLineCap = PenLineCap.Round,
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
        ConnText.ToolTip = _service.ConnectionIssue ?? (state == ConnectionState.Connected ? "已通过中转服务授权校验" : "正在等待中转服务连接与授权校验");
        ConnectionHintText.Text = _service.ConnectionIssue ?? string.Empty;
        ConnectionHintText.Visibility = string.IsNullOrWhiteSpace(_service.ConnectionIssue) ? Visibility.Collapsed : Visibility.Visible;
        RefreshDiagnostic();
    }

    private void OnErrorOccurred(object? sender, string message)
        => Dispatcher.Invoke(() =>
        {
            ConnectionHintText.Text = message;
            ConnectionHintText.Visibility = Visibility.Visible;
            RefreshDiagnostic();
        });

    // -------------------------------------------------------------------------
    // 手机入口健康
    // -------------------------------------------------------------------------

    private void OnEntryHealthChanged(object? sender, EntryHealth health)
        => Dispatcher.Invoke(() => ApplyEntryHealth(health));

    /// <summary>
    /// 展示「手机入口」是否可达。
    /// 桌面端连本机，隧道断了这里仍显示已连接；这一行是用户判断
    /// 「是手机/二维码的问题，还是电脑网络的问题」的唯一依据。
    /// </summary>
    private void ApplyEntryHealth(EntryHealth health)
    {
        if (EntryHealthText is null) return;

        EntryHealthText.Text = health.Describe();
        EntryHealthText.Foreground = health.State switch
        {
            EntryHealthState.Healthy => (Brush)FindResource("BrushOnline"),
            EntryHealthState.Unreachable => (Brush)FindResource("BrushError"),
            _ => (Brush)FindResource("BrushTextSecondary"),
        };

        string detail = health.State switch
        {
            EntryHealthState.Healthy => "手机入口可访问，扫码或主屏幕图标都能打开",
            EntryHealthState.Unreachable => "最近一次检查未通过：" + health.DescribeDetail(),
            _ => health.DescribeDetail(),
        };
        EntryHealthText.ToolTip = detail;
        if (health.CheckedAt != default)
        {
            EntryHealthText.ToolTip += $"\n检查时间：{health.CheckedAt:HH:mm:ss}";
        }
    }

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
                ControlAddressText.Text = new Uri(offer.Url).GetLeftPart(UriPartial.Path);
                GenerateQrButton.Content = "重新生成";
                GenerateQrButton.ToolTip = "重新生成会立即使旧二维码失效。";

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
            PairingExpiryText.Text = "不会自动过期 · 绑定一次或换码后失效";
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
            _knownBindings = bindings;
            var review = BindingManagement.Analyze(bindings);
            var items = review.OrderedBindings
                .Select(b => new BindingItem
                {
                    BindingId = b.BindingId,
                    ClientName = b.ClientName + (review.Keeper?.BindingId == b.BindingId && !b.Connected ? " · 最近使用" : ""),
                    BoundText = DescribeBinding(b),
                })
                .ToList();
            // The existing periodic refresh must not recreate unchanged rows and steal keyboard focus.
            var displayed = BindingsList.ItemsSource as IReadOnlyList<BindingItem>;
            bool unchanged = displayed?.Count == items.Count;
            for (int i = 0; unchanged && i < items.Count; i++)
            {
                unchanged = displayed![i].BindingId == items[i].BindingId
                    && displayed[i].ClientName == items[i].ClientName
                    && displayed[i].BoundText == items[i].BoundText;
            }
            if (!unchanged) BindingsList.ItemsSource = items;
            BindingsHeadingText.Text = $"手机授权 · {bindings.Count} 个入口";
            BindingsEmptyText.Visibility = bindings.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
            UpdateBindingActions();
        });

    private void UpdateBindingActions()
    {
        var review = BindingManagement.Analyze(_knownBindings);
        RefreshBindingsButton.IsEnabled = !_bindingsBusy;
        CleanupBindingsButton.Visibility = _knownBindings.Count > 1 ? Visibility.Visible : Visibility.Collapsed;
        CleanupBindingsButton.IsEnabled = !_bindingsBusy && review.CanCleanup;
        CleanupBindingsButton.ToolTip = review.CleanupUnavailableReason ?? "保留当前在线或最近使用的入口，确认后撤销其他离线授权。";
        // ItemsSource 仍仅来自服务端确认；批量处理期间阻止重复点击撤销。
        BindingsList.IsEnabled = !_bindingsBusy;
    }

    private async void OnRefreshBindingsClick(object sender, RoutedEventArgs e)
    {
        if (_bindingsBusy) return;
        _bindingsBusy = true;
        UpdateBindingActions();
        try { await _service.GetBindingsAsync(); BindingsNoticeText.Text = "列表已刷新。"; }
        catch (Exception ex) { BindingsNoticeText.Text = $"刷新未完成：{ex.Message}"; }
        finally { _bindingsBusy = false; UpdateBindingActions(); }
    }

    private async void OnCleanupBindingsClick(object sender, RoutedEventArgs e)
    {
        if (_bindingsBusy) return;
        _bindingsBusy = true;
        UpdateBindingActions();
        int removed = 0;
        try
        {
            var review = BindingManagement.Analyze(await _service.GetBindingsAsync());
            if (!review.CanCleanup) { BindingsNoticeText.Text = review.CleanupUnavailableReason; return; }
            var keeper = review.Keeper!;
            string seen = DateTimeOffset.FromUnixTimeMilliseconds(BindingManagement.LastActivity(keeper)).ToLocalTime().ToString("MM-dd HH:mm");
            var answer = ClientDialog.Show(this,
                $"保留“{keeper.ClientName}”（{(keeper.Connected ? "当前在线" : "最近使用 " + seen)}）。\n\n将撤销其余 {review.RevokeBindingIds.Count} 条离线授权。使用这些旧入口将需要重新扫码。\n\n确定清理吗？",
                "清理旧授权", MessageBoxButton.YesNo, MessageBoxImage.Warning);
            if (answer != MessageBoxResult.Yes) { BindingsNoticeText.Text = "已取消清理。"; return; }
            var fresh = BindingManagement.Analyze(await _service.GetBindingsAsync());
            if (fresh.Keeper?.BindingId != keeper.BindingId || !fresh.CanCleanup
                || !new HashSet<string>(fresh.RevokeBindingIds, StringComparer.Ordinal).SetEquals(review.RevokeBindingIds))
                throw new InvalidOperationException("授权状态已变化，请核对刷新后的列表再清理。");
            foreach (string id in review.RevokeBindingIds)
            {
                var current = await _service.GetBindingsAsync();
                if (!current.Any(b => b.BindingId == keeper.BindingId) || current.Any(b => b.Connected && b.BindingId != keeper.BindingId))
                    throw new InvalidOperationException("有其他入口上线或保留入口发生变化，已停止后续清理。");
                if (!current.Any(b => b.BindingId == id)) continue;
                await _service.RevokeAsync(id);
                removed++;
            }
            var confirmed = await _service.GetBindingsAsync();
            BindingsNoticeText.Text = confirmed.Count == 1 && confirmed[0].BindingId == keeper.BindingId
                ? $"已清理 {removed} 条旧授权，保留“{keeper.ClientName}”。"
                : $"已确认清理 {removed} 条旧授权，请核对剩余入口。";
        }
        catch (Exception ex) { BindingsNoticeText.Text = $"已确认清理 {removed} 条；其余未完成：{ex.Message}"; }
        finally { _bindingsBusy = false; UpdateBindingActions(); }
    }

    private async void OnRevokeClick(object sender, RoutedEventArgs e)
    {
        if (_bindingsBusy) return;
        if (sender is not Button { Tag: string bindingId }) return;

        var result = ClientDialog.Show(this,
            "撤销后该手机将无法再控制这台电脑，需要重新扫码绑定。确定撤销吗？",
            "撤销授权",
            MessageBoxButton.YesNo,
            MessageBoxImage.Warning);

        if (result != MessageBoxResult.Yes) return;

        // 撤销后由 AppService 负责刷新列表
        _bindingsBusy = true;
        UpdateBindingActions();
        try { await _service.RevokeAsync(bindingId); BindingsNoticeText.Text = "服务器已确认撤销授权。"; }
        catch (Exception ex) { BindingsNoticeText.Text = $"撤销未完成：{ex.Message}"; }
        finally { _bindingsBusy = false; UpdateBindingActions(); }
    }

    // -------------------------------------------------------------------------
    // 设置
    // -------------------------------------------------------------------------

    private void OnAutoStartChanged(object sender, RoutedEventArgs e)
    {
        if (_loadingSettings) return;
        bool previous = _config.AutoStart;
        try
        {
            _config.AutoStart = AutoStartCheck.IsChecked == true;
            _config.Save();
            AutoStartManager.Apply(_config.AutoStart);
        }
        catch (Exception ex)
        {
            _config.AutoStart = previous;
            _loadingSettings = true;
            AutoStartCheck.IsChecked = previous;
            _loadingSettings = false;
            ClientDialog.Show(this, $"开机启动设置未完成：{ex.Message}", "设置", MessageBoxButton.OK, MessageBoxImage.Warning);
        }
    }

    private void OnSaveServerClick(object sender, RoutedEventArgs e)
    {
        string url = ServerUrlBox.Text.Trim();
        if (string.IsNullOrWhiteSpace(url))
        {
            ClientDialog.Show(this, "服务器地址不能为空", "设置", MessageBoxButton.OK, MessageBoxImage.Warning);
            return;
        }

        string previous = _config.ServerUrl;
        try
        {
            ClientConfig.ValidateServerUrl(url);
            _config.ServerUrl = url;
            _config.Save();
            ClientDialog.Show(this, "已保存，重启客户端后生效。", "设置", MessageBoxButton.OK, MessageBoxImage.Information);
        }
        catch (Exception ex)
        {
            _config.ServerUrl = previous;
            ClientDialog.Show(this, $"服务器地址未保存：{ex.Message}", "设置", MessageBoxButton.OK, MessageBoxImage.Warning);
        }
    }

    private void RefreshDiagnostic()
    {
        VersionText.Text = $"当前版本 {DesktopVersion.Current}";
        var entry = _service.CurrentEntryHealth;
        DiagnosticText.Text =
            $"客户端版本：{DesktopVersion.Current}\n" +
            $"电脑配置：{_config.RecoveryNotice ?? "正常，已具备恢复备份"}\n" +
            $"连接状态：{ConnText.Text}\n" +
            $"最近成功连接：{_service.LastConnectedAt?.ToString("MM-dd HH:mm:ss") ?? "尚未连接"}\n" +
            $"连接说明：{_service.ConnectionIssue ?? "未检测到连接故障"}\n" +
            $"手机入口：{entry.Describe()}（{entry.Detail ?? "未检测到异常"}）\n" +
            $"服务器：{new Uri(_config.ServerUrl).GetLeftPart(UriPartial.Authority)}\n" +
            $"系统：{Environment.OSVersion.VersionString}\n" +
            $"进程会话：{Process.GetCurrentProcess().SessionId}";
        if (!_updateBusy && _availableRelease is null)
        {
            try
            {
                var writtenAt = File.GetLastWriteTimeUtc(UpdateInstaller.ResultPath);
                if (File.Exists(UpdateInstaller.ResultPath) && writtenAt != _updateResultWrittenAt)
                {
                    var result = JsonSerializer.Deserialize<UpdateResult>(File.ReadAllText(UpdateInstaller.ResultPath));
                    if (result is not null) UpdateStatusText.Text = $"上次更新 · {result.Version} · {result.Message}";
                    _updateResultWrittenAt = writtenAt;
                }
            }
            catch { /* 诊断文件不可读不影响使用 */ }
        }
    }

    private async void OnCheckUpdateClick(object sender, RoutedEventArgs e)
    {
        if (_updateBusy) return;
        using var cancellation = new CancellationTokenSource();
        _updateCancellation = cancellation;
        _updateBusy = true;
        CheckUpdateButton.IsEnabled = false;
        CheckUpdateButton.Content = "检查更新";
        CancelUpdateButton.Content = "取消检查";
        CancelUpdateButton.IsEnabled = true;
        CancelUpdateButton.Visibility = Visibility.Visible;
        InstallUpdateButton.Visibility = Visibility.Collapsed;
        _availableRelease = null;
        UpdateStatusText.Text = "正在检查更新…";
        try
        {
            _availableRelease = await _updater.CheckAsync(cancellation.Token);
            if (_availableRelease is null) UpdateStatusText.Text = "更新包暂未提供，当前版本可继续使用。";
            else if (Version.Parse(_availableRelease.Version) <= Version.Parse(DesktopVersion.Current)) UpdateStatusText.Text = "当前已是最新版本。";
            else
            {
                UpdateStatusText.Text = $"发现新版本 {_availableRelease.Version}（{_availableRelease.SizeBytes / 1024 / 1024} MB）。安装后会自动重新打开，保留已有手机授权。";
                InstallUpdateButton.Content = "安装并重启";
                InstallUpdateButton.Visibility = Visibility.Visible;
            }
        }
        catch (OperationCanceledException) when (cancellation.IsCancellationRequested)
        { UpdateStatusText.Text = "已取消检查，当前版本可继续使用。"; }
        catch (Exception ex)
        {
            UpdateStatusText.Text = $"检查未完成：{DescribeUpdateFailure(ex)}";
            CheckUpdateButton.Content = "重试检查";
        }
        finally
        {
            _updateCancellation = null;
            _updateBusy = false;
            CheckUpdateButton.IsEnabled = true;
            CancelUpdateButton.Visibility = Visibility.Collapsed;
        }
    }

    private async void OnInstallUpdateClick(object sender, RoutedEventArgs e)
    {
        if (_updateBusy || _availableRelease is null) return;
        using var cancellation = new CancellationTokenSource();
        _updateCancellation = cancellation;
        _updateBusy = true;
        CheckUpdateButton.IsEnabled = false;
        InstallUpdateButton.IsEnabled = false;
        CancelUpdateButton.Content = "取消下载";
        CancelUpdateButton.IsEnabled = true;
        CancelUpdateButton.Visibility = Visibility.Visible;
        try
        {
            var progress = new Progress<int>(percent =>
            {
                if (_updateCancellation == cancellation && !cancellation.IsCancellationRequested && CancelUpdateButton.IsEnabled)
                    UpdateStatusText.Text = $"正在下载更新 {percent}%…";
            });
            await _updater.PrepareAndLaunchAsync(_availableRelease, progress, cancellation.Token, () =>
            {
                CancelUpdateButton.IsEnabled = false;
                UpdateStatusText.Text = "更新包已校验，正在正常退出并安装…";
            });
            await ((App)System.Windows.Application.Current).ExitAsync();
        }
        catch (OperationCanceledException) when (cancellation.IsCancellationRequested)
        {
            UpdateStatusText.Text = "下载已取消，当前版本可继续使用。可以重新下载。";
            InstallUpdateButton.Content = "重新下载并安装";
        }
        catch (Exception ex)
        {
            UpdateStatusText.Text = $"更新未完成，当前版本未替换：{DescribeUpdateFailure(ex)}";
            InstallUpdateButton.Content = "重试下载并安装";
        }
        finally
        {
            _updateCancellation = null;
            _updateBusy = false;
            CheckUpdateButton.IsEnabled = true;
            InstallUpdateButton.IsEnabled = true;
            CancelUpdateButton.Visibility = Visibility.Collapsed;
        }
    }

    private void OnCancelUpdateClick(object sender, RoutedEventArgs e)
    {
        if (!CancelUpdateButton.IsEnabled) return;
        CancelUpdateButton.IsEnabled = false;
        _updateCancellation?.Cancel();
        UpdateStatusText.Text = "正在取消…";
    }

    /// <summary>正常退出时同时取消下载，防止关客户端期间又启动安装辅助进程。</summary>
    public void CancelPendingUpdate()
    {
        _updateCancellation?.Cancel();
        _updater.Dispose();
    }

    private void OnCopyDiagnosticsClick(object sender, RoutedEventArgs e)
    {
        RefreshDiagnostic();
        Clipboard.SetText(DiagnosticText.Text);
        DiagnosticFeedbackText.Text = "诊断信息已复制，不包含设备令牌和绑定码。";
    }

    private async void OnExitClientClick(object sender, RoutedEventArgs e)
        => await ((App)System.Windows.Application.Current).ExitAsync();

    private static string DescribeUpdateFailure(Exception error) => error switch
    {
        System.Net.Http.HttpRequestException or OperationCanceledException => "更新服务长时间未响应或网络已中断，请检查网络后点击重试。",
        JsonException => "更新服务返回信息异常，请稍后重试。",
        UnauthorizedAccessException => "安装目录没有写入权限，请将客户端放在当前用户可写的目录后再更新。",
        InvalidDataException => error.Message,
        IOException => "更新文件无法写入或被占用，请检查磁盘空间并关闭其他客户端。",
        _ => error.Message,
    };

    private async void OnRepairSwitcherClick(object sender, RoutedEventArgs e)
    {
        var answer = ClientDialog.Show(this,
            "任务栏会短暂消失，已打开的文件夹窗口会尝试恢复。音乐遥控继续在后台运行。\n\n确定刷新任务栏以清理残留预览吗？",
            "清理空白切换预览", MessageBoxButton.YesNo, MessageBoxImage.Question);
        if (answer != MessageBoxResult.Yes) return;
        var button = (Button)sender;
        button.IsEnabled = false;
        try { DiagnosticFeedbackText.Text = await TaskSwitcherRepair.RunAsync(); }
        catch (Exception ex) { DiagnosticFeedbackText.Text = $"清理未完成：{ex.Message}"; }
        finally { button.IsEnabled = true; }
    }
}
