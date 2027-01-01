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
/// 界面规范见 doc/DESKTOP_UI.md；状态以真实读取结果为准，
/// 未读取和历史记录与当前状态分开展示，不做乐观更新。
/// </remarks>
public partial class MainWindow : Window
{
    private readonly ClientConfig _config;
    private readonly AppService _service;
    private readonly string _runningServerUrl;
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
    private IReadOnlyList<string> _lastPendingRevocations = Array.Empty<string>();
    private DateTimeOffset? _bindingsReceivedAt;
    private bool _bindingsCurrent;
    private readonly bool _showPairingOnStart;
    private bool _firstPairingRequested;

    public MainWindow(ClientConfig config, AppService service, bool showPairingOnStart = false)
    {
        InitializeComponent();

        _config = config;
        _service = service;
        _lastPendingRevocations = _service.PendingRevocations;
        _showPairingOnStart = showPairingOnStart;
        _runningServerUrl = config.ServerUrl;
        _updater = new ClientUpdater(config, updateRoot: ClientConfig.IsIsolatedProfile ? Path.Combine(ClientConfig.ProfileDirectory!, "updates") : null);
        if (ClientConfig.IsIsolatedProfile)
        {
            Title = "Orange Remote · 测试环境";
            AutoStartCheck.IsEnabled = false;
            CheckUpdateButton.IsEnabled = false;
        }

        _service.SnapshotChanged += OnSnapshotChanged;
        _service.ConnectionChanged += OnConnectionChanged;
        _service.PairOfferReceived += OnPairOfferReceived;
        _service.PairConfirmationRequested += OnPairConfirmationRequested;
        _service.BindingsChanged += OnBindingsChanged;
        _service.RevocationsChanged += OnRevocationsChanged;
        _service.ErrorOccurred += OnErrorOccurred;
        _service.EntryHealthChanged += OnEntryHealthChanged;

        _expiryTimer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(1) };
        _expiryTimer.Tick += OnExpiryTick;
        _bindingRefreshTimer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(10) };
        _bindingRefreshTimer.Tick += (_, _) =>
        {
            // The monitor updates Current even when its state stays unchanged and no event is raised.
            ApplyEntryHealth(_service.CurrentEntryHealth);
            if (NavSettings.IsChecked == true) RefreshPlayerChoices();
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
        RefreshPlayerChoices();
        _loadingSettings = false;
        _bindingRefreshTimer.Start();
        if (_showPairingOnStart) NavDevices.IsChecked = true;
        BeginFirstPairing();
    }

    private void OnLicensesClick(object sender, RoutedEventArgs e) => new UI.LicenseWindow { Owner = this }.ShowDialog();

    private void OnClosed(object? sender, EventArgs e)
    {
        _expiryTimer.Stop();
        _bindingRefreshTimer.Stop();
        _service.SnapshotChanged -= OnSnapshotChanged;
        _service.ConnectionChanged -= OnConnectionChanged;
        _service.PairOfferReceived -= OnPairOfferReceived;
        _service.PairConfirmationRequested -= OnPairConfirmationRequested;
        _service.BindingsChanged -= OnBindingsChanged;
        _service.RevocationsChanged -= OnRevocationsChanged;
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
        if (NavSettings.IsChecked == true && IsLoaded) { RefreshDiagnostic(); RefreshPlayerChoices(); }
        if (NavStatus.IsChecked == true && IsLoaded) _service.RefreshEntryHealth();
    }

    // -------------------------------------------------------------------------
    // 状态刷新
    // -------------------------------------------------------------------------

    private void OnSnapshotChanged(object? sender, PlaybackSnapshot snapshot)
        => Dispatcher.Invoke(() => ApplySnapshot(snapshot));

    private void ApplySnapshot(PlaybackSnapshot? snapshot)
    {
        TrackTitle.Text = PlaybackPresentation.Title(snapshot);
        TrackArtist.Text = PlaybackPresentation.Artist(snapshot);
        PlayerName.Text = PlaybackPresentation.Player(snapshot);
        StatusPlayback.Text = PlaybackPresentation.Status(snapshot);
        if (snapshot is null)
        {
            PlaybackDot.Fill = StatusPlayback.Foreground = (Brush)FindResource("BrushTextTertiary");
            StatusVolume.Text = "—";
            TrackAlbumText.Visibility = Visibility.Collapsed;
            CapabilitiesText.Text = PlaybackPresentation.DescribeCapabilities(snapshot);
            _ = UpdateCoverAsync(null);
            return;
        }

        PlaybackDot.Fill = StatusPlayback.Foreground = (Brush)FindResource(snapshot.Status == "playing" ? "BrushAccent" : "BrushTextSecondary");

        // 音量始终为系统主音量，按需求明确提示
        StatusVolume.Text = snapshot.Muted
            ? $"{snapshot.Volume}% · 已静音"
            : $"{snapshot.Volume}%";
        TrackAlbumText.Text = snapshot.Track?.Album ?? string.Empty;
        TrackAlbumText.Visibility = string.IsNullOrWhiteSpace(snapshot.Track?.Album) ? Visibility.Collapsed : Visibility.Visible;

        CapabilitiesText.Text = PlaybackPresentation.DescribeCapabilities(snapshot);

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

    private void OnConnectionChanged(object? sender, ConnectionState state)
        => Dispatcher.Invoke(() => { ApplyConnection(state); if (IsLoaded) BeginFirstPairing(); });

    private void BeginFirstPairing()
    {
        if (!_showPairingOnStart || _firstPairingRequested || _service.ConnectionState != ConnectionState.Connected) return;
        _firstPairingRequested = true;
        OnGenerateQrClick(this, new RoutedEventArgs());
    }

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
        ConnText.ToolTip = ClientStatusPresentation.ConnectionExplanation(state, _service.ConnectionIssue);
        ConnectionHintText.Text = _service.ConnectionIssue ?? string.Empty;
        ConnectionHintText.Visibility = string.IsNullOrWhiteSpace(_service.ConnectionIssue) ? Visibility.Collapsed : Visibility.Visible;
        if (state != ConnectionState.Connected) _bindingsCurrent = false;
        RenderBindings();
        RefreshDiagnostic();
    }

    private void OnErrorOccurred(object? sender, string message)
        => Dispatcher.Invoke(() =>
        {
            // A service error can concern pairing or playback rather than the connection.
            RecentNoticeText.Text = $"最近提示（{DateTimeOffset.Now:HH:mm:ss}）：{message}";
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

        EntryHealthText.Text = ClientStatusPresentation.EntrySummary(health);
        EntryCheckedText.Text = ClientStatusPresentation.CheckedAt(health);
        EntryHealthText.Foreground = health.State switch
        {
            EntryHealthState.Healthy => (Brush)FindResource("BrushOnline"),
            EntryHealthState.Unreachable => (Brush)FindResource("BrushError"),
            _ => (Brush)FindResource("BrushTextSecondary"),
        };

        EntryHealthText.ToolTip = ClientStatusPresentation.EntryDetail(health) + "\n" + EntryCheckedText.Text;
    }

    // -------------------------------------------------------------------------
    // 绑定二维码
    // -------------------------------------------------------------------------

    private async void OnGenerateQrClick(object sender, RoutedEventArgs e)
    {
        GenerateQrButton.IsEnabled = false;
        PairingFeedbackText.Text = "正在请求新的二维码…";
        try
        {
            await _service.RequestPairingAsync();
        }
        catch (Exception ex)
        {
            PairingFeedbackText.Text = $"生成请求未完成：{ex.Message} 请重试。";
        }
        finally
        {
            GenerateQrButton.IsEnabled = true;
        }
    }

    private void OnPairConfirmationRequested(object? sender, (string RequestId, string ClientName, string VerifyCode, long ExpiresAt) request)
        => Dispatcher.BeginInvoke(async () =>
        {
            if (DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() >= request.ExpiresAt) return;
            Show(); if (WindowState == WindowState.Minimized) WindowState = WindowState.Normal; Activate();
            var answer = ClientDialog.Show(this,
                $"“{request.ClientName}”请求绑定这台电脑。\n\n请核对手机上的确认码：{request.VerifyCode}\n\n只有你正在绑定、且两端核对码一致时才允许。",
                "确认手机绑定", MessageBoxButton.YesNo, MessageBoxImage.Question);
            bool sent = await _service.ConfirmPairingAsync(request.RequestId, answer == MessageBoxResult.Yes);
            if (!sent) PairingFeedbackText.Text = "结果尚未确认，请核对授权列表后再重试。";
            else if (answer == MessageBoxResult.Yes)
            {
                _expiryTimer.Stop(); QrImage.Source = null;
                QrPlaceholderText.Text = "已完成绑定";
                PairingCodeText.Text = "已使用";
                PairingExpiryText.Text = "如需绑定其他手机，请重新生成二维码。";
                PairingFeedbackText.Text = "云端已确认手机授权。";
            }
            else PairingFeedbackText.Text = "已拒绝此次绑定请求。";
        });

    private void OnPairOfferReceived(object? sender, (string Code, string Url, long ExpiresAt) offer)
        => Dispatcher.Invoke(() =>
        {
            // A new offer invalidates the old QR. Never leave its image beside a new code on render failure.
            _expiryTimer.Stop();
            QrImage.Source = null;
            CopyLinkButton.IsEnabled = false;
            PairingExpiryText.Text = "";
            PairingFeedbackText.Text = "";
            QrPlaceholderText.Text = "正在绘制二维码…";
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
                QrPlaceholderText.Text = "二维码未能显示";
                PairingFeedbackText.Text = $"二维码显示失败，请重新生成：{ex.Message}";
            }
        });

    private void OnExpiryTick(object? sender, EventArgs e)
    {
        long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        PairingExpiryText.Text = ClientStatusPresentation.PairingValidity(_pairingExpiresAt, now);
        if (_pairingExpiresAt == 0)
        {
            _expiryTimer.Stop();
            return;
        }
        long remainingMs = _pairingExpiresAt - now;
        if (remainingMs <= 0)
        {
            _expiryTimer.Stop();
            QrPlaceholderText.Text = "二维码已过期";
            QrImage.Source = null;
            CopyLinkButton.IsEnabled = false;
            return;
        }

    }

    /// <summary>
    /// 复制「控制地址」而不是带一次性绑定码的链接。
    /// 绑定码扫码一次即作废，不适合当作日常入口；
    /// 控制地址则是同一个源，已绑定的手机打开即可直接控制。
    /// </summary>
    private async void OnCopyLinkClick(object sender, RoutedEventArgs e)
    {
        if (string.IsNullOrWhiteSpace(_pairingUrl)) return;
        CopyLinkButton.IsEnabled = false;
        PairingFeedbackText.Text = "正在复制控制地址…";
        PairingFeedbackText.ToolTip = null;
        try
        {
            string controlUrl = new Uri(_pairingUrl).GetLeftPart(UriPartial.Path);
            await ClipboardPresentation.CopyTextAsync(controlUrl);
            PairingFeedbackText.Text = "控制地址已复制，可在已绑定的手机上收藏。";
        }
        catch (Exception ex)
        {
            PairingFeedbackText.Text = "控制地址复制失败，请重试。";
            PairingFeedbackText.ToolTip = ex.Message;
        }
        finally { CopyLinkButton.IsEnabled = QrImage.Source is not null; }
    }

    // -------------------------------------------------------------------------
    // 设备管理
    // -------------------------------------------------------------------------

    private void OnBindingsChanged(object? sender, IReadOnlyList<BoundClient> bindings)
        => Dispatcher.Invoke(() =>
        {
            _knownBindings = bindings;
            _bindingsReceivedAt = DateTimeOffset.Now;
            _bindingsCurrent = _service.ConnectionState == ConnectionState.Connected;
            RenderBindings();
        });

    private void OnRevocationsChanged(object? sender, EventArgs e)
        => Dispatcher.Invoke(() =>
        {
            var pending = _service.PendingRevocations;
            bool resolved = _lastPendingRevocations.Any(id => !pending.Contains(id));
            _lastPendingRevocations = pending.ToArray();
            RenderBindings();
            if (resolved && _service.ConnectionState == ConnectionState.Connected)
                _service.RefreshBindings();
        });

    private void RenderBindings()
    {
        var review = BindingManagement.Analyze(_knownBindings);
        var items = review.OrderedBindings
            .Select(b => new BindingItem
            {
                BindingId = b.BindingId,
                ClientName = (string.IsNullOrWhiteSpace(b.ClientName) ? "未命名授权入口" : b.ClientName)
                    + (review.Keeper?.BindingId == b.BindingId && !b.Connected ? " · 最近记录" : ""),
                BoundText = _service.IsRevocationPending(b.BindingId)
                    ? ClientStatusPresentation.RevocationPendingState
                    : ClientStatusPresentation.BindingState(b, _bindingsCurrent),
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
        BindingsHeadingText.Text = _bindingsReceivedAt is null ? "手机授权"
            : $"手机授权 · {_knownBindings.Count} 个入口";
        BindingsSyncText.Text = _bindingsReceivedAt is { } received
            ? $"列表更新于 {received:MM-dd HH:mm:ss}" + (_bindingsCurrent ? "" : " · 上次记录，等待重新确认") : "";
        BindingsEmptyText.Text = ClientStatusPresentation.EmptyBindings(_bindingsReceivedAt is not null,
            _bindingsCurrent, _service.ConnectionState == ConnectionState.Connected);
        BindingsEmptyText.Visibility = _knownBindings.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
        UpdateBindingActions();
    }

    private void UpdateBindingActions()
    {
        var review = BindingManagement.Analyze(_knownBindings);
        RefreshBindingsButton.IsEnabled = !_bindingsBusy;
        CleanupBindingsButton.Visibility = _knownBindings.Count > 1 ? Visibility.Visible : Visibility.Collapsed;
        CleanupBindingsButton.IsEnabled = !_bindingsBusy && review.CanCleanup;
        CleanupBindingsButton.ToolTip = review.CleanupUnavailableReason ?? "按现有在线和时间记录保留一个入口，确认后撤销其他离线授权。";
        // ItemsSource 仍仅来自服务端确认；批量处理期间阻止重复点击撤销。
        BindingsList.IsEnabled = !_bindingsBusy;
    }

    private async void OnRefreshBindingsClick(object sender, RoutedEventArgs e)
    {
        if (_bindingsBusy) return;
        _bindingsBusy = true;
        UpdateBindingActions();
        try { await _service.GetBindingsAsync(); BindingsNoticeText.Text = "列表已刷新。"; }
        catch (Exception ex)
        {
            _bindingsCurrent = false;
            RenderBindings();
            BindingsNoticeText.Text = $"刷新未完成：{ex.Message}";
        }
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
            var answer = ClientDialog.Show(this,
                $"保留“{keeper.ClientName}”（{ClientStatusPresentation.BindingActivity(keeper)}）。\n\n将撤销其余 {review.RevokeBindingIds.Count} 条离线授权。使用这些旧入口将需要重新扫码。\n\n确定清理吗？",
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
                var outcome = await _service.RevokeAsync(id);
                if (outcome != RevocationOutcome.Confirmed)
                {
                    removed++;
                    BindingsNoticeText.Text = $"已暂停 {removed} 个入口的控制权限，剩余撤销将在联网后自动完成。";
                    return;
                }
                removed++;
            }
            var confirmed = await _service.GetBindingsAsync();
            BindingsNoticeText.Text = confirmed.Count == 1 && confirmed[0].BindingId == keeper.BindingId
                ? $"已清理 {removed} 条旧授权，保留“{keeper.ClientName}”。"
                : $"已确认清理 {removed} 条旧授权，请核对剩余入口。";
        }
        catch (Exception)
        {
            BindingsNoticeText.Text = $"已确认清理 {removed} 条；{ClientStatusPresentation.RevocationRetryNotice}";
        }
        finally { _bindingsBusy = false; UpdateBindingActions(); RenderBindings(); }
    }

    private async void OnRevokeClick(object sender, RoutedEventArgs e)
    {
        if (_bindingsBusy) return;
        if (sender is not Button { Tag: string bindingId }) return;

        var result = ClientDialog.Show(this,
            "撤销后，这个授权入口将失效，再通过该入口控制需要重新扫码绑定。其他授权入口不受影响。\n\n确定撤销吗？",
            "撤销授权",
            MessageBoxButton.YesNo,
            MessageBoxImage.Warning);

        if (result != MessageBoxResult.Yes) return;

        // 撤销后由 AppService 负责刷新列表
        _bindingsBusy = true;
        UpdateBindingActions();
        try
        {
            var outcome = await _service.RevokeAsync(bindingId);
            BindingsNoticeText.Text = ClientStatusPresentation.RevocationNotice(outcome);
        }
        catch (Exception)
        {
            BindingsNoticeText.Text = ClientStatusPresentation.RevocationRetryNotice;
        }
        finally
        {
            _bindingsBusy = false;
            RenderBindings();
            UpdateBindingActions();
        }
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
            $"启动时配置：{_config.RecoveryNotice ?? "已读取"}\n" +
            $"连接状态：{ConnText.Text}\n" +
            $"本次启动最近成功连接：{_service.LastConnectedAt?.ToString("MM-dd HH:mm:ss") ?? "尚未成功连接"}\n" +
            $"连接说明：{ClientStatusPresentation.ConnectionExplanation(_service.ConnectionState, _service.ConnectionIssue)}\n" +
            "局域网直连：同一网络下自动尝试；若系统防火墙拦截本程序的入站连接，遥控仍走云端，不影响使用。需要直连时请由管理员为本程序单独添加入站放行规则，无需关闭防火墙。\n" +
            $"手机入口：{ClientStatusPresentation.EntrySummary(entry)}\n" +
            $"入口说明：{ClientStatusPresentation.EntryDetail(entry)}\n" +
            $"{ClientStatusPresentation.CheckedAt(entry)}\n" +
            $"运行服务器：{new Uri(_runningServerUrl).GetLeftPart(UriPartial.Authority)}\n" +
            (_runningServerUrl == _config.ServerUrl ? "" : $"重启后服务器：{new Uri(_config.ServerUrl).GetLeftPart(UriPartial.Authority)}\n") +
            $"系统：{Environment.OSVersion.VersionString}\n" +
            $"进程会话：{Process.GetCurrentProcess().SessionId}";
        if (ClientConfig.IsIsolatedProfile) UpdateStatusText.Text = "独立测试配置；软件更新和开机启动已禁用。";
        if (!ClientConfig.IsIsolatedProfile && !_updateBusy && _availableRelease is null)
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
        if (ClientConfig.IsIsolatedProfile) return;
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
            else if (Version.Parse(_availableRelease.Version) <= Version.Parse(DesktopVersion.Current)) UpdateStatusText.Text = "未发现高于当前版本的更新。";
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
            UpdateStatusText.Text = $"检查未完成：{ClientStatusPresentation.UpdateFailure(ex)}";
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
            UpdateStatusText.Text = $"更新未完成：{ClientStatusPresentation.UpdateFailure(ex)}";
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

    private async void OnCopyDiagnosticsClick(object sender, RoutedEventArgs e)
    {
        RefreshDiagnostic();
        var button = (Button)sender;
        button.IsEnabled = false;
        DiagnosticFeedbackText.Text = "正在复制诊断信息…";
        DiagnosticFeedbackText.ToolTip = null;
        try
        {
            await ClipboardPresentation.CopyTextAsync(DiagnosticText.Text);
            DiagnosticFeedbackText.Text = "诊断信息已复制，不包含设备令牌和绑定码。";
        }
        catch (Exception ex)
        {
            DiagnosticFeedbackText.Text = "诊断信息复制失败，请重试。";
            DiagnosticFeedbackText.ToolTip = ex.Message;
        }
        finally { button.IsEnabled = true; }
    }

    private void OnDiagnosticExpanded(object sender, RoutedEventArgs e)
    {
        if (IsLoaded) RefreshDiagnostic();
    }

    private async void OnExitClientClick(object sender, RoutedEventArgs e)
        => await ((App)System.Windows.Application.Current).ExitAsync();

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
