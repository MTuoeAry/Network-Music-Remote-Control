using System.IO;
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

using Nmrc.Desktop.Net;
using Nmrc.Desktop.Players;

namespace Nmrc.Desktop;

/// <summary>已绑定移动端信息。</summary>
public sealed record BoundClient(
    string BindingId,
    string ClientName,
    bool Connected,
    long BoundAt,
    long? LastSeenAt);

/// <summary>撤销操作结果：只有云端确认移除后才算完成。</summary>
public enum RevocationOutcome
{
    Confirmed,
    Pending,
}

/// <summary>
/// 应用核心服务：串联播放器适配器与中转后端。
/// </summary>
/// <remarks>
/// 职责：
/// - 启动播放器监听，状态变化时上报服务端
/// - 接收服务端转发的控制指令，执行后回传真实结果
/// - 管理绑定二维码与授权撤销
/// - 断线重连后重新同步状态
///
/// 状态以桌面端为唯一事实来源：指令执行后必须重新读取真实状态再上报，
/// 不做乐观更新。
/// </remarks>
public sealed class AppService : IAsyncDisposable
{
    private readonly ClientConfig _config;
    private readonly IPlayerAdapter _player;
    private readonly string _stateDirectory;
    private RelayClient? _relay;
    private EntryHealthMonitor? _entryHealth;
    private CancellationTokenSource? _cts;
    private Task? _runTask;
    private HttpClient? _http;
    private bool _disposed;
    private readonly SemaphoreSlim _bindingsGate = new(1, 1);
    private TaskCompletionSource<IReadOnlyList<BoundClient>>? _bindingsReply;
    private bool _bindingsQueryUncertain;
    private readonly object _pendingRevocationFileGate = new();
    internal const string PendingRevocationsFileName = "pending-revocations.json";
    private string PendingRevocationsPath => Path.Combine(_stateDirectory, PendingRevocationsFileName);

    /// <summary>本机已暂停但尚未得到云端确认的撤销绑定。</summary>
    public IReadOnlyList<string> PendingRevocations => _relay?.GetPendingRevocations() ?? Array.Empty<string>();
    public bool IsRevocationPending(string bindingId) => _relay?.IsRevocationPending(bindingId) ?? false;
    public event EventHandler? RevocationsChanged;

    /// <summary>最近一次状态快照，用于界面展示与重连后补发。</summary>
    public PlaybackSnapshot? LatestSnapshot { get; private set; }

    public IReadOnlyList<PlayerOption> GetPlayerOptions()
        => (_player as IPlayerSelection)?.GetPlayerOptions() ?? Array.Empty<PlayerOption>();

    public void SelectPlayer(string? sourceId)
    {
        if (_player is not IPlayerSelection selection) throw new InvalidOperationException("当前适配器未提供播放器选择。");
        selection.SelectPlayer(sourceId);
    }

    public ConnectionState ConnectionState => _relay?.State ?? ConnectionState.Disconnected;
    public string? ConnectionIssue => _relay?.LastError;
    public DateTimeOffset? LastConnectedAt => _relay?.LastConnectedAt;

    /// <summary>状态变化（供界面刷新）。</summary>
    public event EventHandler<PlaybackSnapshot>? SnapshotChanged;

    /// <summary>连接状态变化。</summary>
    public event EventHandler<ConnectionState>? ConnectionChanged;

    /// <summary>绑定凭证已签发（界面展示二维码）。</summary>
    public event EventHandler<(string Code, string Url, long ExpiresAt)>? PairOfferReceived;
    public event EventHandler<(string RequestId, string ClientName, string VerifyCode, long ExpiresAt)>? PairConfirmationRequested;
    public Task<bool> ConfirmPairingAsync(string requestId, bool approve) => _relay?.ConfirmPairingAsync(requestId, approve) ?? Task.FromResult(false);

    /// <summary>已绑定设备列表变化。</summary>
    public event EventHandler<IReadOnlyList<BoundClient>>? BindingsChanged;

    /// <summary>手机入口（公网地址）健康状态变化。</summary>
    public event EventHandler<EntryHealth>? EntryHealthChanged;

    /// <summary>最近一次手机入口检查结果。</summary>
    public EntryHealth CurrentEntryHealth =>
        _entryHealth?.Current ?? new EntryHealth(EntryHealthState.Unknown, null, null, DateTimeOffset.MinValue);

    /// <summary>发生需要展示的错误。</summary>
    public event EventHandler<string>? ErrorOccurred;

    public AppService(ClientConfig config, IPlayerAdapter player, string? stateDirectory = null)
    {
        _config = config;
        _player = player;
        _stateDirectory = Path.GetFullPath(stateDirectory ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "Nmrc"));
    }

    /// <summary>启动服务：注册设备（如未注册）、连接后端、监听播放器。</summary>
    public async Task StartAsync()
    {
        _cts = new CancellationTokenSource();
        var token = _cts.Token;

        await _player.StartAsync(token);
        _player.StateChanged += OnPlayerStateChanged;

        // 恢复上次未到期的定时暂停（重启不丢）
        RestoreSleepTimer();

        if (!_config.IsRegistered)
        {
            try
            {
                await RegisterDeviceAsync(token);
            }
            catch (Exception ex)
            {
                ErrorOccurred?.Invoke(this, $"设备注册失败：{ex.Message}");
                throw;
            }
        }

        _relay = new RelayClient(
            new Uri(_config.ServerUrl),
            _config.DeviceId!,
            _config.DeviceToken!,
            _config.DeviceName,
            DesktopVersion.Current);

        _relay.MessageReceived += OnRelayMessageAsync;
        _relay.StateChanged += (_, state) =>
        {
            if (state == ConnectionState.Connected) _bindingsQueryUncertain = false;
            else _bindingsReply?.TrySetException(new IOException("连接已变化，请重新刷新授权列表。"));
            ConnectionChanged?.Invoke(this, state);
        };
        _relay.PairOfferReceived += (_, offer) => PairOfferReceived?.Invoke(this, offer);
        _relay.PairConfirmationRequested += (_, request) => PairConfirmationRequested?.Invoke(this, request);
        _relay.FatalError += (_, message) => ErrorOccurred?.Invoke(this, $"连接被拒绝：{message}");
        _relay.RevocationsChanged += OnRelayRevocationsChanged;
        var restoredRevocations = LoadPendingRevocations();
        if (restoredRevocations.Count > 0) _relay.RestorePendingRevocations(restoredRevocations);

        _runTask = _relay.RunAsync(token);

        // 手机入口健康检查：桌面端连的是本机，隧道断开时界面仍显示「已连接」，
        // 用户看不出手机为什么打不开。这里额外探测公网地址，只做提示，不参与控制链路。
        var localBase = new Uri(
            _config.ServerUrl.Replace("ws://", "http://").Replace("wss://", "https://"));
        _entryHealth = new EntryHealthMonitor(localBase, Log);
        _entryHealth.Changed += (_, health) => EntryHealthChanged?.Invoke(this, health);
        _entryHealth.Start();
    }

    /// <summary>立即重新检查手机入口（用户打开状态页时调用）。</summary>
    public void RefreshEntryHealth() => _entryHealth?.Refresh();

    /// <summary>
    /// 向服务端注册设备并保存长期凭证。
    /// 仅在首次安装时执行一次。
    /// </summary>
    private async Task RegisterDeviceAsync(CancellationToken token)
    {
        _http ??= new HttpClient { Timeout = TimeSpan.FromSeconds(15) };

        // 注册接口需要注册令牌；开发环境可通过环境变量提供
        string registrationToken = Environment.GetEnvironmentVariable("NMRC_REGISTRATION_TOKEN") ?? string.Empty;
        if (string.IsNullOrWhiteSpace(registrationToken))
        {
            throw new InvalidOperationException(
                "未配置 NMRC_REGISTRATION_TOKEN，无法注册设备。服务端未启用注册接口时需由管理员签发凭证。");
        }

        var baseUri = new Uri(_config.ServerUrl.Replace("ws://", "http://").Replace("wss://", "https://"));
        var registerUri = new Uri(baseUri, "/api/device/register");

        using var request = new HttpRequestMessage(HttpMethod.Post, registerUri)
        {
            Content = new StringContent(
                JsonSerializer.Serialize(new { deviceName = _config.DeviceName }),
                Encoding.UTF8,
                "application/json"),
        };
        request.Headers.Authorization = new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", registrationToken);

        using var response = await _http.SendAsync(request, token);
        response.EnsureSuccessStatusCode();

        string body = await response.Content.ReadAsStringAsync(token);
        using var doc = JsonDocument.Parse(body);
        var root = doc.RootElement;

        _config.DeviceId = root.GetProperty("deviceId").GetString();
        _config.DeviceToken = root.GetProperty("deviceToken").GetString();
        _config.Save();
    }

    /// <summary>播放器状态变化：读取真实快照并上报。</summary>
    private async void OnPlayerStateChanged(object? sender, PlaybackSnapshot snapshot)
    {
        TrackCommandChange(snapshot);
        var previous = LatestSnapshot;
        LatestSnapshot = snapshot;
        if (previous != null && OnlyProgressChanged(previous, snapshot))
        {
            // 纯进度变化不重复刷新托盘、封面和诊断日志。云端无人查看时只保留本地最新值。
            if (_relay is { State: ConnectionState.Connected } relay && (!relay.IsCloud || relay.HasActiveSubscribers))
                await ReportStateAsync(snapshot);
            return;
        }
        SnapshotChanged?.Invoke(this, snapshot);
        bool sent = await ReportStateAsync(snapshot);
        Log($"StateChanged: status={snapshot.Status} track={snapshot.Track?.Title ?? "null"} sent={sent}");

    }

    internal static bool OnlyProgressChanged(PlaybackSnapshot previous, PlaybackSnapshot next) =>
        previous.Position.HasValue && next.Position.HasValue &&
        previous with { Position = next.Position, Seq = next.Seq, UpdatedAt = next.UpdatedAt } == next;

    /// <summary>已上传过的封面 ID，避免重复传输。</summary>
    private readonly HashSet<string> _uploadedCovers = new();
    private readonly SemaphoreSlim _coverUploadGate = new(1, 1);

    /// <summary>
    /// 上传封面到服务端（按内容寻址去重）。
    /// 服务端已存在同一封面时重复上传是幂等的，但仍做本地去重以节省带宽。
    /// </summary>
    private async Task UploadCoverIfNeededAsync(PlaybackSnapshot snapshot)
    {
        string? coverId = snapshot.Track?.CoverId;
        if (string.IsNullOrWhiteSpace(coverId)) return;
        if (_relay is null) return;

        await _coverUploadGate.WaitAsync();
        try
        {
            if (_uploadedCovers.Contains(coverId)) return;
            var cover = await _player.GetCoverAsync();
            if (cover is null)
            {
                Log($"UploadCover: coverId={coverId} 读取封面失败（返回 null）");
                return;
            }

            string actualId = Convert.ToHexString(SHA256.HashData(cover.Value.Data)).ToLowerInvariant()[..32];
            if (actualId != coverId) return; // 切歌/高清完成时旧快照不可上传另一张图片。

            bool sent = await _relay.UploadCoverAsync(coverId, cover.Value.MimeType, cover.Value.Data);
            if (!sent) return; // 发送失败不能标成已上传，重连后仍可重试。
            _uploadedCovers.Add(coverId);

            // 控制缓存规模，避免长期运行后集合无限增长
            if (_uploadedCovers.Count > 200)
            {
                _uploadedCovers.Clear();
                _uploadedCovers.Add(coverId);
            }

            Log($"UploadCover: coverId={coverId} mime={cover.Value.MimeType} bytes={cover.Value.Data.Length} sent={sent}");
        }
        catch (Exception ex)
        {
            Log($"UploadCover: 异常 {ex.Message}");
        }
        finally { _coverUploadGate.Release(); }
    }

    private async Task<bool> ReportStateAsync(PlaybackSnapshot snapshot)
    {
        if (_relay is null) return false;
        // 同一 WebSocket 先上传图片，再公布引用，避免新封面第一次请求就 404。
        await UploadCoverIfNeededAsync(snapshot);

        // 字段名与 packages/protocol 的 PlaybackState 保持一致
        return await _relay.ReportStateAsync(new
        {
            status = snapshot.Status,
            player = snapshot.Player is null
                ? null
                : new { id = snapshot.Player.Id, name = snapshot.Player.Name },
            track = snapshot.Track is null
                ? null
                : new
                {
                    title = snapshot.Track.Title,
                    artist = snapshot.Track.Artist,
                    album = snapshot.Track.Album,
                    coverId = snapshot.Track.CoverId,
                },
            volume = snapshot.Volume,
            muted = snapshot.Muted,
            playerVolume = snapshot.PlayerVolume,
            playerMuted = snapshot.PlayerMuted,
            position = snapshot.Position,
            duration = snapshot.Duration,
            seekToken = snapshot.SeekToken,
            queue = snapshot.Queue is { } list ? new
            {
                token = list.Token, currentId = list.CurrentId, currentIndex = list.CurrentIndex,
                canPlay = list.CanPlay, canInsert = list.CanInsert, total = list.Total,
                canPreview = list.CanPlay && _player is IQueuePreviewPlayer,
            } : null,
            repeatMode = snapshot.RepeatMode,
            shuffleEnabled = snapshot.ShuffleEnabled,
            capabilities = new
            {
                playPause = snapshot.Capabilities.PlayPause,
                previous = snapshot.Capabilities.Previous,
                next = snapshot.Capabilities.Next,
                seek = snapshot.Capabilities.Seek,
                playMode = snapshot.Capabilities.PlayMode,
                repeatMode = snapshot.Capabilities.RepeatMode,
                shuffle = snapshot.Capabilities.Shuffle,
                exclusivePlayMode = snapshot.Capabilities.ExclusivePlayMode,
                playerVolume = snapshot.Capabilities.PlayerVolume,
                cover = snapshot.Capabilities.Cover,
                metadata = snapshot.Capabilities.Metadata,
                album = snapshot.Capabilities.Album,
            },
            updatedAt = snapshot.UpdatedAt,
            seq = snapshot.Seq,
            sleepTimerRemainingSec = GetSleepTimerRemainingSeconds(),
            sleepTimerCanExtend = true,
        });
    }

    // ---- 定时暂停（计时跑在桌面端，手机断网/锁屏仍生效） ----
    private DateTimeOffset? _sleepTimerEndsAt;
    private CancellationTokenSource? _sleepTimerCts;
    private readonly object _sleepTimerGate = new();
    private int _sleepTimerReportPending;

    private async Task ReportSleepTimerCountdownAsync()
    {
        if (Interlocked.Exchange(ref _sleepTimerReportPending, 1) != 0) return;
        try
        {
            if (_relay?.State == ConnectionState.Connected && (!_relay.IsCloud || _relay.HasActiveSubscribers) && LatestSnapshot is { } snapshot)
                await ReportStateAsync(snapshot);
        }
        catch (Exception ex) { Log($"SleepTimer: 倒计时上报失败 {ex.Message}"); }
        finally { Interlocked.Exchange(ref _sleepTimerReportPending, 0); }
    }

    private int? GetSleepTimerRemainingSeconds()
    {
        lock (_sleepTimerGate)
            return _sleepTimerEndsAt is { } endsAt
                ? (int?)Math.Max(0, Math.Ceiling((endsAt - DateTimeOffset.UtcNow).TotalSeconds)) : null;
    }

    /// <summary>定时暂停的截止时间落盘位置，客户端重启后据此恢复。</summary>
    private string SleepTimerPath => Path.Combine(_stateDirectory, "sleep-timer.txt");

    private void SetSleepTimer(int minutes)
    {
        if (minutes < 1 || minutes > SleepTimerDeadline.MaxMinutes) throw new ArgumentOutOfRangeException(nameof(minutes));
        lock (_sleepTimerGate) ScheduleSleepTimer(DateTimeOffset.UtcNow.AddMinutes(minutes));
    }

    private void ExtendSleepTimer(int minutes)
    {
        lock (_sleepTimerGate)
            ScheduleSleepTimer(SleepTimerDeadline.Extend(_sleepTimerEndsAt, DateTimeOffset.UtcNow, minutes));
    }

    // Caller holds the gate so expiry, replacement and concurrent extensions have one definite order.
    private void ScheduleSleepTimer(DateTimeOffset endsAt)
    {
        _sleepTimerCts?.Cancel();
        _sleepTimerCts?.Dispose();
        _sleepTimerEndsAt = endsAt;
        PersistSleepTimer(endsAt);
        _sleepTimerCts = new CancellationTokenSource();
        Log($"SleepTimer: 截止时间 {endsAt:O}");
        _ = RunSleepTimerAsync(_sleepTimerCts.Token);
    }

    private void CancelSleepTimer()
    {
        lock (_sleepTimerGate)
        {
            _sleepTimerCts?.Cancel();
            _sleepTimerCts?.Dispose();
            _sleepTimerCts = null;
            _sleepTimerEndsAt = null;

            try
            {
                if (File.Exists(SleepTimerPath)) File.Delete(SleepTimerPath);
            }
            catch (Exception ex)
            {
                Log($"SleepTimer: 清除持久化失败 {ex.Message}");
            }
        }
    }

    /// <summary>写入/清除截止时间。失败只记录日志，不影响计时本身。</summary>
    private void PersistSleepTimer(DateTimeOffset? endsAt)
    {
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(SleepTimerPath)!);
            if (endsAt is null)
            {
                if (File.Exists(SleepTimerPath)) File.Delete(SleepTimerPath);
                return;
            }
            File.WriteAllText(SleepTimerPath, endsAt.Value.ToUniversalTime().ToString("O"));
        }
        catch (Exception ex)
        {
            Log($"SleepTimer: 持久化失败 {ex.Message}");
        }
    }

    /// <summary>
    /// 启动时恢复未到期的定时。
    /// 已过期的定时不追溯执行——用户关着电脑时不该在下次开机瞬间被暂停。
    /// </summary>
    private void RestoreSleepTimer()
    {
        try
        {
            if (!File.Exists(SleepTimerPath)) return;

            string text = File.ReadAllText(SleepTimerPath).Trim();
            if (!DateTimeOffset.TryParse(
                    text,
                    System.Globalization.CultureInfo.InvariantCulture,
                    System.Globalization.DateTimeStyles.RoundtripKind,
                    out var endsAt))
            {
                PersistSleepTimer(null);
                return;
            }

            var remaining = endsAt - DateTimeOffset.UtcNow;
            if (remaining <= TimeSpan.Zero)
            {
                Log("SleepTimer: 启动时发现已过期，丢弃（不追溯执行）");
                PersistSleepTimer(null);
                return;
            }

            lock (_sleepTimerGate) ScheduleSleepTimer(endsAt);
        }
        catch (Exception ex)
        {
            Log($"SleepTimer: 恢复失败 {ex.Message}");
            PersistSleepTimer(null);
        }
    }

    /// <summary>
    /// 到点执行精确暂停。失败只记录日志：不重试、不改用切换键，
    /// 避免在用户不在场时产生意料之外的操作。
    /// </summary>
    private async Task RunSleepTimerAsync(CancellationToken token)
    {
        try
        {
            while (true)
            {
                TimeSpan remaining;
                lock (_sleepTimerGate)
                {
                    if (token.IsCancellationRequested || _sleepTimerEndsAt is not { } endsAt) return;
                    remaining = endsAt - DateTimeOffset.UtcNow;
                    if (remaining <= TimeSpan.Zero)
                    {
                        _sleepTimerEndsAt = null;
                        PersistSleepTimer(null);
                        break;
                    }
                }
                await Task.Delay(remaining > TimeSpan.FromSeconds(1) ? TimeSpan.FromSeconds(1) : remaining, token);
                // Reporting is independent of expiry: a slow/disconnected network must never delay the local pause.
                if (!token.IsCancellationRequested) _ = ReportSleepTimerCountdownAsync();
            }
            Log("SleepTimer: 到时，执行暂停");
            var (ok, error) = await _player.ExecuteAsync(ControlCommand.Pause);
            Log($"SleepTimer: 暂停结果 ok={ok} error={error ?? "-"}");
            await SyncStateAfterCommandAsync();
        }
        catch (TaskCanceledException)
        {
            // 用户取消或重新设定，正常路径
        }
        catch (Exception ex)
        {
            Log($"SleepTimer: 执行异常 {ex.Message}");
        }
    }

    /// <summary>处理服务端消息。</summary>
    internal static bool ReadPreview(JsonElement root, QueueDescriptor? queue, out string token, out int? index)
    {
        token = string.Empty;
        index = null;
        if (root.EnumerateObject().Any(p => p.Name is not ("type" or "queueToken" or "index" or "deadline" or "epoch")) ||
            !root.TryGetProperty("queueToken", out var key) || key.ValueKind != JsonValueKind.String ||
            key.GetString() is not { Length: 32 } version ||
            !root.TryGetProperty("index", out var value)) return false;
        token = version;
        if (value.ValueKind == JsonValueKind.Null) return true;
        if (queue is not { CanPlay: true } || version != queue.Token ||
            value.ValueKind != JsonValueKind.Number || !value.TryGetInt32(out int position) ||
            position < 0 || position >= queue.Total) return false;
        index = position;
        return true;
    }

    private async Task OnRelayMessageAsync(string json)
    {
        try
        {
            using var doc = JsonDocument.Parse(json);
            var root = doc.RootElement;
            string? type = root.TryGetProperty("type", out var t) ? t.GetString() : null;

            switch (type)
            {
                case MessageTypes.QueuePreview:
                    if (_player is IQueuePreviewPlayer preview && _relay is { } relay &&
                        ReadPreview(root, LatestSnapshot?.Queue, out var key, out var index))
                        preview.PreviewQueue(key, index, relay.ConnectionToken);
                    return;

                case MessageTypes.CommandRelay:
                    await HandleCommandAsync(root);
                    return;

                case MessageTypes.HelloAck:
                    if (_relay?.IsCloud == true)
                    {
                        await _coverUploadGate.WaitAsync();
                        try { _uploadedCovers.Clear(); } finally { _coverUploadGate.Release(); }
                    }
                    // 连接建立后立即同步当前状态
                    await SyncCurrentStateAsync();
                    return;

                case MessageTypes.StateRequest:
                    // 移动端请求立即同步：读取真实状态并上报
                    await SyncCurrentStateAsync();
                    return;

                case MessageTypes.BindingsList:
                    HandleBindingsList(root);
                    return;
                case "cloud.cover.request":
                    if (_relay?.IsCloud == true && LatestSnapshot is { } coverSnapshot
                        && root.TryGetProperty("coverId", out var coverId)
                        && coverSnapshot.Track?.CoverId is { } requestedCover && requestedCover == coverId.GetString())
                    {
                        await _coverUploadGate.WaitAsync();
                        try { _uploadedCovers.Remove(requestedCover); } finally { _coverUploadGate.Release(); }
                        await UploadCoverIfNeededAsync(coverSnapshot);
                    }
                    return;
            }
        }
        catch (Exception ex)
        {
            ErrorOccurred?.Invoke(this, $"处理消息失败：{ex.Message}");
        }
    }

    /// <summary>执行控制指令并回传真实结果。</summary>
    private async Task HandleCommandAsync(JsonElement root)
    {
        if (!root.TryGetProperty("command", out var commandEl)) return;

        // 从收到指令开始计时，用于诊断分段耗时（只上报耗时，不上报时间戳）
        var clock = System.Diagnostics.Stopwatch.StartNew();

        string commandId = commandEl.GetProperty("commandId").GetString() ?? string.Empty;
        string name = commandEl.GetProperty("name").GetString() ?? string.Empty;
        int? volume = commandEl.TryGetProperty("volume", out var volEl) && volEl.ValueKind == JsonValueKind.Number
                && volEl.TryGetInt32(out var level) ? level
            : null;
        int? minutes = commandEl.TryGetProperty("minutes", out var minEl) && minEl.ValueKind == JsonValueKind.Number
            ? minEl.GetInt32()
            : null;

        if (name is "getQueue" or "playQueueItem" or "insertQueueItem")
        {
            await HandleQueueAsync(commandEl, commandId, name);
            return;
        }

        if (name == "seek")
        {
            if (_player is not ISeekablePlayer player || volume != null || minutes != null ||
                !commandEl.TryGetProperty("position", out var pos) || pos.ValueKind != JsonValueKind.Number ||
                !pos.TryGetInt32(out int seconds) || seconds is < 0 or > 86400 ||
                !commandEl.TryGetProperty("seekToken", out var key) || key.ValueKind != JsonValueKind.String ||
                key.GetString() is not { Length: 32 } seekToken || LatestSnapshot?.SeekToken != seekToken)
            {
                await ReportResultAsync(commandId, false, "曲目或进度已变化，请重新选择位置");
                return;
            }
            using var deadline = new CancellationTokenSource(3400);
            bool confirmed = false;
            try { confirmed = await player.SeekAsync(seconds, seekToken, deadline.Token).WaitAsync(deadline.Token); }
            catch (OperationCanceledException) { }
            long elapsed = clock.ElapsedMilliseconds;
            await ReportResultAsync(commandId, confirmed, confirmed ? null : "无法确认跳转，请查看当前进度");
            await SyncCurrentStateAsync();
            if (_relay != null) await _relay.ReportCommandTimingAsync(commandId, elapsed, confirmed ? elapsed : null);
            return;
        }

        // 定时暂停不走播放器接口：计时在桌面端，到点再调用精确暂停。
        if (name is "setSleepTimer" or "extendSleepTimer")
        {
            if (minutes is null)
            {
                await ReportResultAsync(commandId, false, "缺少定时分钟数");
                return;
            }

            try
            {
                if (name == "extendSleepTimer") ExtendSleepTimer(minutes.Value);
                else SetSleepTimer(minutes.Value);
            }
            catch (Exception ex) when (ex is ArgumentOutOfRangeException or InvalidOperationException)
            {
                await ReportResultAsync(commandId, false, ex.Message);
                return;
            }
            await ReportResultAsync(commandId, true, null);
            if (LatestSnapshot is not null) await ReportStateAsync(LatestSnapshot);
            return;
        }

        if (name == "cancelSleepTimer")
        {
            CancelSleepTimer();
            await ReportResultAsync(commandId, true, null);
            if (LatestSnapshot is not null) await ReportStateAsync(LatestSnapshot);
            return;
        }

        // 指令白名单：未识别的一律拒绝
        ControlCommand? command = name switch
        {
            "playPause" => ControlCommand.PlayPause,
            "play" => ControlCommand.Play,
            "pause" => ControlCommand.Pause,
            "next" => ControlCommand.Next,
            "previous" => ControlCommand.Previous,
            "setPlayerVolume" => ControlCommand.SetPlayerVolume,
            "setVolume" => ControlCommand.SetVolume,
            "toggleMute" => ControlCommand.ToggleMute,
            "setRepeatMode" when commandEl.TryGetProperty("repeatMode", out var repeat)
                && repeat.ValueKind == JsonValueKind.String => repeat.GetString() switch
            {
                "off" => ControlCommand.SetRepeatOff,
                "one" => ControlCommand.SetRepeatTrack,
                "all" => ControlCommand.SetRepeatList,
                _ => null,
            },
            "setShuffle" when commandEl.TryGetProperty("shuffleEnabled", out var shuffle)
                && shuffle.ValueKind is JsonValueKind.True or JsonValueKind.False =>
                shuffle.GetBoolean() ? ControlCommand.SetShuffleOn : ControlCommand.SetShuffleOff,
            _ => null,
        };

        if (command is null)
        {
            await ReportResultAsync(commandId, false, "不支持的指令");
            return;
        }

        _commandClock = clock;
        _commandBaseline = LatestSnapshot;
        _commandChangeMs = null;

        var (ok, error) = await _player.ExecuteAsync(command.Value, volume);
        long execMs = clock.ElapsedMilliseconds;
        await ReportResultAsync(commandId, ok, error);

        // 执行后重新读取真实状态并上报，不做乐观更新。
        // 播放器响应存在延迟（切歌尤其明显），立即读取会拿到旧状态，
        // 因此做多次复查：一旦检测到状态变化即上报，避免移动端长时间等待轮询。
        long? changeMs = await SyncStateAfterCommandAsync(clock);

        // 分段耗时：execMs 是播放器接口返回用时，changeMs 是到首次检测到状态变化
        _commandClock = null;
        _commandBaseline = null;
        if (_relay is not null)
        {
            await _relay.ReportCommandTimingAsync(commandId, execMs, changeMs);
        }
        _commandChangeMs = null;
    }

    // ---- 指令执行计时（诊断用） ----
    private System.Diagnostics.Stopwatch? _commandClock;
    private PlaybackSnapshot? _commandBaseline;
    private long? _commandChangeMs;

    /// <summary>
    /// 记录「从收到指令到状态确实变化」的耗时。
    /// 事件回写与轮询复查都会调用，先到先记，避免只统计较慢的轮询路径。
    /// </summary>
    private void TrackCommandChange(PlaybackSnapshot snapshot)
    {
        if (_commandClock is null || _commandChangeMs is not null) return;

        var before = _commandBaseline;
        bool changed = before is null
            || snapshot.Status != before.Status
            || snapshot.Track?.Title != before.Track?.Title
            || snapshot.Volume != before.Volume
            || snapshot.PlayerVolume != before.PlayerVolume
            || snapshot.PlayerMuted != before.PlayerMuted
            || snapshot.Muted != before.Muted;
        changed |= snapshot.RepeatMode != before?.RepeatMode || snapshot.ShuffleEnabled != before?.ShuffleEnabled;

        if (changed) _commandChangeMs = _commandClock.ElapsedMilliseconds;
    }

    /// <summary>
    /// 指令执行后复查真实状态。
    /// 以较短间隔多次读取，状态一旦变化立即上报，避免移动端等待轮询周期。
    /// 切歌等操作播放器响应较慢（实测可达 2 秒以上），故复查窗口需覆盖该范围。
    /// </summary>
    private async Task<long?> SyncStateAfterCommandAsync(System.Diagnostics.Stopwatch? clock = null)
    {
        clock ??= System.Diagnostics.Stopwatch.StartNew();
        var before = LatestSnapshot;

        // 复查间隔递增：首次立即读取（音量/静音是同步生效，没必要等），
        // 之后逐步拉长覆盖切歌等慢响应；累计约 3 秒
        int[] delaysMs = { 0, 45, 80, 120, 170, 230, 300, 400, 500, 600 };

        foreach (int delay in delaysMs)
        {
            await Task.Delay(delay);

            var snapshot = await _player.GetSnapshotAsync();
            if (snapshot is null) continue;

            TrackCommandChange(snapshot);

            bool changed = before is null
                || snapshot.Status != before.Status
                || snapshot.Track?.Title != before.Track?.Title
                || snapshot.Volume != before.Volume
                || snapshot.PlayerVolume != before.PlayerVolume
                || snapshot.PlayerMuted != before.PlayerMuted
                || snapshot.Muted != before.Muted;
            changed |= snapshot.RepeatMode != before?.RepeatMode || snapshot.ShuffleEnabled != before?.ShuffleEnabled;

            LatestSnapshot = snapshot;
            SnapshotChanged?.Invoke(this, snapshot);
            await ReportStateAsync(snapshot);

            if (changed)
            {
                Log($"SyncAfterCommand: 状态已变化 status={snapshot.Status} track={snapshot.Track?.Title ?? "null"} volume={snapshot.Volume}");
                return _commandChangeMs ?? clock.ElapsedMilliseconds;
            }
        }

        Log("SyncAfterCommand: 复查结束仍未检测到变化");
        return _commandChangeMs;
    }

    private async Task HandleQueueAsync(JsonElement command, string commandId, string name)
    {
        var relay = _relay;
        if (relay is null) return;
        bool insert = name == "insertQueueItem";
        bool play = insert || name == "playQueueItem";
        string field = play ? "queueItemId" : "queueOffset";
        if (_player is not IQueuePlayer player || LatestSnapshot?.Queue is not { } list ||
            command.EnumerateObject().Any(p => p.Name is not ("name" or "commandId" or "issuedAt" or "queueToken") && p.Name != field) ||
            !command.TryGetProperty("queueToken", out var key) || key.ValueKind != JsonValueKind.String ||
            key.GetString() != list.Token || !command.TryGetProperty(field, out var arg))
        {
            await ReportResultAsync(commandId, false, "播放队列已变化，请重新选择");
            return;
        }

        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(relay.ConnectionToken);
        deadline.CancelAfter(play ? 22_000 : 3_500);
        bool confirmed = false;
        object? page = null;
        string error = play ? "未能确认点歌，请查看电脑播放状态" : "无法读取队列，请重试";
        long started = Environment.TickCount64;
        try
        {
            if (!play && arg.ValueKind == JsonValueKind.Number && arg.TryGetInt32(out int offset) &&
                offset >= 0 && offset < list.Total && offset % NetEaseQueueSession.PageSize == 0)
            {
                var result = await player.GetQueueAsync(list.Token, offset, deadline.Token).WaitAsync(deadline.Token);
                if (result != null && LatestSnapshot?.Queue?.Token == list.Token)
                {
                    page = new
                    {
                        token = result.Token, offset = result.Offset, total = result.Total,
                        items = result.Items.Select(song => new
                        {
                            id = song.Id, title = song.Title, artist = song.Artist,
                            album = song.Album, duration = song.Duration,
                        }).ToArray(),
                    };
                    confirmed = true;
                }
            }
            else if (insert && !list.CanInsert)
                error = "当前网易云版本暂不支持插播";
            else if (play && !list.CanPlay)
                error = "网易云暂时无法点歌，请检查播放窗口或弹窗";
            else if (play && arg.ValueKind == JsonValueKind.String && arg.GetString() is { Length: > 0 and <= 19 } id &&
                id[0] != '0' && id.All(char.IsAsciiDigit) && id != list.CurrentId)
                confirmed = await (insert
                    ? player.InsertQueueItemAsync(list.Token, id, deadline.Token)
                    : player.PlayQueueItemAsync(list.Token, id, deadline.Token)).WaitAsync(deadline.Token);
        }
        catch (OperationCanceledException) { }
        catch (Exception ex) { Log($"Queue: {name} failed ({ex.GetType().Name})"); }
        if (relay.ConnectionToken.IsCancellationRequested) return;
        if (play || !confirmed)
            Log($"Queue: {name} ok={confirmed} elapsedMs={Environment.TickCount64 - started} error={(confirmed ? "-" : error)}");
        await ReportResultAsync(commandId, confirmed, confirmed ? null : error, page);
        if (play || !confirmed) await SyncCurrentStateAsync();
    }

    private async Task ReportResultAsync(string commandId, bool ok, string? error, object? queue = null)
    {
        if (_relay is null) return;
        bool sent = await _relay.ReportCommandResultAsync(
            commandId,
            ok,
            error,
            DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), queue);
        Log($"ReportResult: commandId={commandId} ok={ok} sent={sent}");
    }

    /// <summary>读取当前真实状态并上报。</summary>
    public async Task SyncCurrentStateAsync()
    {
        var snapshot = await _player.GetSnapshotAsync();
        if (snapshot is null)
        {
            Log("SyncCurrentStateAsync: 快照为 null");
            return;
        }
        LatestSnapshot = snapshot;
        SnapshotChanged?.Invoke(this, snapshot);
        bool sent = await ReportStateAsync(snapshot);
        Log($"SyncCurrentStateAsync: status={snapshot.Status} player={snapshot.Player?.Name ?? "null"} track={snapshot.Track?.Title ?? "null"} sent={sent}");
    }

    /// <summary>诊断日志：写入用户临时目录，便于排查链路问题。</summary>
    internal static void Log(string message)
    {
        try
        {
            string dir = Path.Combine(Path.GetTempPath(), "nmrc-logs");
            Directory.CreateDirectory(dir);
            string line = $"{DateTimeOffset.Now:HH:mm:ss.fff} {message}{Environment.NewLine}";
            File.AppendAllText(Path.Combine(dir, "desktop.log"), line);
        }
        catch
        {
            // 日志失败不影响主流程
        }
    }

    /// <summary>申请绑定二维码。</summary>
    public async Task RequestPairingAsync()
    {
        if (_relay is null) return;
        await _relay.RequestPairingAsync();
        // 生成二维码后刷新列表（新绑定可能已产生）
        await GetBindingsAsync();
    }

    /// <summary>
    /// 撤销某个移动端授权。发送失败或云端尚未确认时保留待确认撤销，并立即停止该设备的控制权限。
    /// </summary>
    public async Task<RevocationOutcome> RevokeAsync(string bindingId)
    {
        if (_relay is null) return RevocationOutcome.Pending;
        await _relay.RevokeBindingAsync(bindingId);
        if (_relay.IsRevocationConfirmed(bindingId)) return RevocationOutcome.Confirmed;
        if (_relay.State != ConnectionState.Connected) return RevocationOutcome.Pending;
        try
        {
            // 云端返回的授权列表是确认依据；超时或断网时继续保留待确认状态，稍后自动补发。
            var list = await GetBindingsAsync();
            if (!list.Any(b => b.BindingId == bindingId) || !_relay.IsRevocationPending(bindingId))
                return RevocationOutcome.Confirmed;
            return RevocationOutcome.Pending;
        }
        catch (Exception ex) when (ex is IOException or TimeoutException)
        {
            Log($"Revoke: pending confirmation ({ex.GetType().Name})");
            return _relay.IsRevocationPending(bindingId) ? RevocationOutcome.Pending : RevocationOutcome.Confirmed;
        }
    }

    private void OnRelayRevocationsChanged(object? sender, EventArgs e)
    {
        SavePendingRevocations();
        RevocationsChanged?.Invoke(this, EventArgs.Empty);
    }

    private IReadOnlyList<string> LoadPendingRevocations()
    {
        try
        {
            if (!File.Exists(PendingRevocationsPath)) return Array.Empty<string>();
            using var doc = JsonDocument.Parse(File.ReadAllText(PendingRevocationsPath));
            if (!doc.RootElement.TryGetProperty("bindingIds", out var items) || items.ValueKind != JsonValueKind.Array)
                return Array.Empty<string>();
            var ids = new List<string>();
            foreach (var item in items.EnumerateArray())
            {
                if (item.ValueKind != JsonValueKind.String) continue;
                string id = item.GetString() ?? "";
                if (id.Length is > 0 and <= 64 && !ids.Contains(id)) ids.Add(id);
            }
            return ids;
        }
        catch (Exception ex)
        {
            Log($"PendingRevocations load failed: {ex.GetType().Name}");
            return Array.Empty<string>();
        }
    }

    private void SavePendingRevocations()
    {
        lock (_pendingRevocationFileGate)
        {
            try
            {
                Directory.CreateDirectory(_stateDirectory);
                string temp = PendingRevocationsPath + ".tmp";
                File.WriteAllText(temp, JsonSerializer.Serialize(new
                {
                    format = 1,
                    bindingIds = _relay?.GetPendingRevocations() ?? Array.Empty<string>(),
                }));
                File.Move(temp, PendingRevocationsPath, true);
            }
            catch (Exception ex)
            {
                Log($"PendingRevocations save failed: {ex.GetType().Name}");
            }
        }
    }

    /// <summary>刷新已绑定设备列表。</summary>
    public async void RefreshBindings()
    {
        try { await GetBindingsAsync(); }
        catch (Exception ex) { Log($"Bindings refresh failed: {ex.Message}"); }
    }

    /// <summary>串行查询并等待服务器真实列表；清理前及撤销后都用它确认，不靠本地删行。</summary>
    public async Task<IReadOnlyList<BoundClient>> GetBindingsAsync()
    {
        if (_disposed || _relay is null || _relay.State != ConnectionState.Connected)
            throw new IOException("客户端未连接，暂时无法读取手机授权。");
        await _bindingsGate.WaitAsync();
        var completion = new TaskCompletionSource<IReadOnlyList<BoundClient>>(TaskCreationOptions.RunContinuationsAsynchronously);
        try
        {
            if (_disposed) throw new IOException("客户端正在退出。");
            if (_bindingsQueryUncertain) throw new IOException("上次查询仍在等待服务器响应，请稍后刷新或等待重新连接。");
            _bindingsReply = completion;
            if (!await _relay.RequestBindingsAsync()) throw new IOException("授权列表查询未发送，请检查连接。");
            try { return await completion.Task.WaitAsync(TimeSpan.FromSeconds(5)); }
            catch (TimeoutException) { _bindingsQueryUncertain = true; throw; }
        }
        finally
        {
            if (ReferenceEquals(_bindingsReply, completion)) _bindingsReply = null;
            _bindingsGate.Release();
        }
    }

    /// <summary>读取当前封面，供界面展示。封面不可用时返回 null。</summary>
    public Task<(byte[] Data, string MimeType)?> GetCoverAsync()
        => _player.GetCoverAsync();

    /// <summary>
    /// 执行本地控制（托盘菜单等），不经服务端指令通道。
    /// 执行后同样复查真实状态，保证界面与实机一致。
    /// </summary>
    public async Task<(bool Ok, string? Error)> ExecuteLocalAsync(ControlCommand command)
    {
        var (ok, error) = await _player.ExecuteAsync(command);
        await SyncStateAfterCommandAsync();
        return (ok, error);
    }

    /// <summary>解析服务端返回的绑定列表并通知界面。</summary>
    private void HandleBindingsList(JsonElement root)
    {
        if (!root.TryGetProperty("bindings", out var arr) || arr.ValueKind != JsonValueKind.Array)
        {
            _bindingsReply?.TrySetException(new InvalidDataException("服务器返回的授权列表格式异常，请稍后重试。"));
            return;
        }

        var list = new List<BoundClient>();
        foreach (var item in arr.EnumerateArray())
        {
            string bindingId = item.TryGetProperty("bindingId", out var idEl) ? idEl.GetString() ?? string.Empty : string.Empty;
            string clientName = item.TryGetProperty("clientName", out var nameEl) ? nameEl.GetString() ?? string.Empty : string.Empty;
            bool connected = item.TryGetProperty("connected", out var connEl) && connEl.GetBoolean();
            long boundAt = item.TryGetProperty("boundAt", out var boundEl) && boundEl.ValueKind == JsonValueKind.Number
                ? boundEl.GetInt64()
                : 0;
            long? lastSeenAt = item.TryGetProperty("lastSeenAt", out var seenEl) && seenEl.ValueKind == JsonValueKind.Number
                ? seenEl.GetInt64()
                : null;
            if (bindingId.Length == 0) continue;
            list.Add(new BoundClient(bindingId, clientName, connected, boundAt, lastSeenAt));
        }

        // 查询超时后不发送下一条，先吸收旧回复，避免把它误当成新的清理确认。
        _bindingsQueryUncertain = false;
        _bindingsReply?.TrySetResult(list);
        BindingsChanged?.Invoke(this, list);
    }

    public async ValueTask DisposeAsync()
    {
        if (_disposed) return;
        _disposed = true;
        _bindingsReply?.TrySetException(new IOException("客户端正在退出。"));

        _player.StateChanged -= OnPlayerStateChanged;
        _cts?.Cancel();
        // Stop in-process work without deleting the persisted deadline used at the next launch.
        lock (_sleepTimerGate) { _sleepTimerCts?.Cancel(); _sleepTimerCts?.Dispose(); _sleepTimerCts = null; }

        _entryHealth?.Dispose();
        _entryHealth = null;

        if (_relay is not null)
        {
            _relay.MessageReceived -= OnRelayMessageAsync;
            _relay.RevocationsChanged -= OnRelayRevocationsChanged;
            await _relay.DisposeAsync();
        }

        if (_runTask is not null)
        {
            try
            {
                await _runTask;
            }
            catch
            {
                // 忽略停止过程中的异常
            }
        }

        await _player.DisposeAsync();
        _http?.Dispose();
        _cts?.Dispose();
    }
}
