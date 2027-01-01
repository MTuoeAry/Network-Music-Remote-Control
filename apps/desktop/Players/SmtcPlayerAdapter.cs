using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Threading;
using System.Threading.Tasks;
using Windows.Media.Control;
using Windows.Media;
using Windows.Storage.Streams;

using Nmrc.Desktop.Platform;

namespace Nmrc.Desktop.Players;

/// <summary>
/// 基于 Windows SMTC（全局媒体会话）的播放器适配器。
/// </summary>
/// <remarks>
/// 能力边界来自第 0 阶段实测（doc/TESTING.md 0.7 / 0.10），不假定未验证的能力：
/// - 网易云音乐 3.1.43 播放时注册 SMTC 会话，歌名 / 歌手 / 封面 / 播放状态可读
/// - 暂停 / 下一首 / 上一首 能力标志可用
/// - 播放进度（IsPlaybackPositionEnabled=false）、播放模式、专辑信息不可用
/// - 3.1.45 另经 UIA 播放栏读回模式和只读进度，缺失时自动降级
/// - 跟随系统时保留原媒体键路径；固定播放器的切歌走指定 SMTC 会话。独立音量由 Core Audio 单独验证
///
/// 按媒体会话的能力及已验证的独立读数动态上报。
/// 不同播放器或版本能力不同，界面据此降级。
/// </remarks>
public sealed partial class SmtcPlayerAdapter : IPlayerAdapter, IPlayerSelection, ISeekablePlayer, IQueuePlayer, IQueuePreviewPlayer
{
    private const string AdapterId = "smtc";
    private const string AdapterName = "Windows 媒体会话";

    private GlobalSystemMediaTransportControlsSessionManager? _manager;
    private GlobalSystemMediaTransportControlsSession? _session;
    private readonly object _sessionGate = new();
    private string? _preferredSourceId;
    private long _selectionRevision;

    public SmtcPlayerAdapter(string? preferredSourceId = null) => _preferredSourceId = preferredSourceId;

    public IReadOnlyList<PlayerOption> GetPlayerOptions()
    {
        var result = new List<PlayerOption>();
        try
        {
            if (_manager is not null)
                result.AddRange(_manager.GetSessions().Select(s => s.SourceAppUserModelId)
                    .Distinct(StringComparer.OrdinalIgnoreCase).OrderBy(id => id, StringComparer.OrdinalIgnoreCase)
                    .Select(id => new PlayerOption(id, ResolvePlayerName(id), true)));
        }
        catch { /* Keep the configured choice visible even if enumeration temporarily fails. */ }
        string? preferred = _preferredSourceId;
        if (!string.IsNullOrWhiteSpace(preferred) && !result.Any(p => string.Equals(p.SourceId, preferred, StringComparison.OrdinalIgnoreCase)))
            result.Add(new PlayerOption(preferred, ResolvePlayerName(preferred), false));
        return result;
    }

    public void SelectPlayer(string? sourceId)
    {
        lock (_sessionGate)
        {
            _pendingQueue?.Cancel();
            _ = _preview.StopAsync();
            _preferredSourceId = string.IsNullOrWhiteSpace(sourceId) ? null : sourceId;
            Interlocked.Increment(ref _selectionRevision);
            _lastFingerprint = null;
            AttachCurrentSession();
        }
        _ = PublishAsync();
    }
    private readonly NetEasePlayMode _modes = new();
    private SystemVolume? _volume;
    private CancellationTokenSource? _pollCts;
    private Task? _pollTask;
    private long _seq;
    private string? _progressLogState;
    private string? _lastFingerprint;
    private bool _disposed;
    private readonly NetEaseArtworkSource _artworkSource = new();
    private readonly object _coverGate = new();
    private string? _coverKey;
    private (byte[] Data, string MimeType)? _cover;
    private CancellationTokenSource? _coverCts;
    // 高清封面首次尝试完成前先不公布 135px 系统缩略图，避免手机先显示模糊图再切高清。
    private bool _coverWaitingForHighRes;
    private long _coverWaitDeadline;
    private const long CoverHighResGraceMs = 3000;

    /// <summary>
    /// 轮询间隔。SMTC 事件在部分播放器上不可靠，故以轮询兜底。
    /// 指令执行后 AppService 会主动多次复查，此处仅作兜底，取值不宜过大。
    /// </summary>
    private static readonly TimeSpan PollInterval = TimeSpan.FromMilliseconds(300);

    public string Id => AdapterId;
    public string Name => AdapterName;

    public bool IsRunning => _session is not null;

    public PlayerCapabilities Capabilities { get; private set; } = new PlayerCapabilities
    {
        PlayPause = false,
        Previous = false,
        Next = false,
        Seek = false,
        PlayMode = false,
        PlayerVolume = false,
        Cover = false,
        Metadata = false,
        Album = false,
    };

    public event EventHandler<PlaybackSnapshot>? StateChanged;

    public async Task StartAsync(CancellationToken cancellationToken = default)
    {
        _volume = new SystemVolume();
        _manager = await GlobalSystemMediaTransportControlsSessionManager.RequestAsync();

        _manager.SessionsChanged += OnSessionsChanged;
        AttachCurrentSession();

        _pollCts = new CancellationTokenSource();
        _pollTask = PollLoopAsync(_pollCts.Token);
    }

    public Task StopAsync()
    {
        _pollCts?.Cancel();
        if (_manager is not null)
        {
            _manager.SessionsChanged -= OnSessionsChanged;
        }
        lock (_sessionGate) DetachSession();
        return _preview.StopAsync();
    }

    private void OnSessionsChanged(
        GlobalSystemMediaTransportControlsSessionManager sender,
        SessionsChangedEventArgs args)
    {
        AttachCurrentSession();
    }

    /// <summary>绑定当前会话并订阅其事件。</summary>
    private void AttachCurrentSession()
    {
        lock (_sessionGate)
        {
            GlobalSystemMediaTransportControlsSession? current;
            try
            {
                var systemCurrent = _manager?.GetCurrentSession();
                current = string.IsNullOrWhiteSpace(_preferredSourceId) ? systemCurrent
                    : PlayerSessionSelection.Select(_manager?.GetSessions().ToArray() ?? Array.Empty<GlobalSystemMediaTransportControlsSession>(),
                        systemCurrent, _session, s => s.SourceAppUserModelId, _preferredSourceId);
            }
            catch { current = null; }

            if (ReferenceEquals(current, _session)) return;
            DetachSession();
            Interlocked.Increment(ref _selectionRevision);
            ClearCover();
            _session = current;
            if (_session is null) return;
            _session.PlaybackInfoChanged += OnPlaybackInfoChanged;
            _session.MediaPropertiesChanged += OnMediaPropertiesChanged;
            _session.TimelinePropertiesChanged += OnTimelinePropertiesChanged;
        }
    }

    private void DetachSession()
    {
        if (_session is null) return;
        _pendingQueue?.Cancel();
        _ = _preview.StopAsync();
        _session.PlaybackInfoChanged -= OnPlaybackInfoChanged;
        _session.MediaPropertiesChanged -= OnMediaPropertiesChanged;
        _session.TimelinePropertiesChanged -= OnTimelinePropertiesChanged;
        _session = null;
    }

    private void OnPlaybackInfoChanged(
        GlobalSystemMediaTransportControlsSession sender, PlaybackInfoChangedEventArgs args)
        => _ = PublishAsync();

    private void OnMediaPropertiesChanged(
        GlobalSystemMediaTransportControlsSession sender, MediaPropertiesChangedEventArgs args)
        => _ = PublishAsync();

    private void OnTimelinePropertiesChanged(
        GlobalSystemMediaTransportControlsSession sender, TimelinePropertiesChangedEventArgs args)
        => _ = PublishAsync();

    /// <summary>轮询兜底：部分播放器不触发 SMTC 事件。</summary>
    private async Task PollLoopAsync(CancellationToken token)
    {
        while (!token.IsCancellationRequested)
        {
            try
            {
                await Task.Delay(PollInterval, token);
                await PublishAsync();
            }
            catch (OperationCanceledException)
            {
                break;
            }
            catch
            {
                // 轮询失败不应中断循环
            }
        }
    }

    public async Task<PlaybackSnapshot?> GetSnapshotAsync(CancellationToken cancellationToken = default)
    {
        if (_manager is null) return null;

        AttachCurrentSession();
        var session = _session;
        long revision = Interlocked.Read(ref _selectionRevision);

        int volume = _volume?.GetLevelPercent() ?? 0;
        bool muted = _volume?.GetMute() ?? false;

        if (session is null)
        {
            ClearCover();
            // 无会话：播放器未运行或未播放
            Capabilities = new PlayerCapabilities
            {
                PlayPause = false,
                Previous = false,
                Next = false,
                Seek = false,
                PlayMode = false,
                PlayerVolume = false,
                Cover = false,
                Metadata = false,
                Album = false,
            };

            return new PlaybackSnapshot
            {
                Status = "idle",
                Player = null,
                Track = null,
                Volume = volume,
                Muted = muted,
                Position = null,
                Duration = null,
                Capabilities = Capabilities,
                UpdatedAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                Seq = Interlocked.Increment(ref _seq),
            };
        }

        var info = session.GetPlaybackInfo();
        var controls = info.Controls;

        bool hasMetadata = false;
        string title = string.Empty;
        string artist = string.Empty;
        string? album = null;
        string? coverId = null;

        try
        {
            var props = await session.TryGetMediaPropertiesAsync();
            if (props is not null)
            {
                title = props.Title ?? string.Empty;
                artist = props.Artist ?? string.Empty;
                album = string.IsNullOrWhiteSpace(props.AlbumTitle) ? null : props.AlbumTitle;
                hasMetadata = !string.IsNullOrWhiteSpace(title);
                if (revision != Interlocked.Read(ref _selectionRevision)) return null;
                coverId = await ResolveCoverIdAsync(props, session.SourceAppUserModelId, title, artist);
            }
        }
        catch
        {
            // 元数据读取失败时保持空值，不以假数据填充
        }

        // 读取与跳转独立，不能用是否允许写入来判断时间轴是否可读。
        string? seekToken = null;
        double? position = null;
        double? duration = null;
        try
        {
            var timeline = session.GetTimelineProperties();
            if (timeline.EndTime > timeline.StartTime && timeline.Position >= timeline.StartTime &&
                timeline.Position <= timeline.EndTime)
            {
                position = (timeline.Position - timeline.StartTime).TotalSeconds;
                duration = (timeline.EndTime - timeline.StartTime).TotalSeconds;
            }
        }
        catch { /* 未提供有效时间轴。 */ }

        var app = SystemVolume.AccessPlayer(session.SourceAppUserModelId);
        bool canRepeat = controls.IsRepeatEnabled && info.AutoRepeatMode.HasValue;
        bool canShuffle = controls.IsShuffleEnabled && info.IsShuffleActive.HasValue;
        NetEasePlayMode.Mode? mode = null;
        if (UseNetEaseModes(session, info))
        {
            var playing = info.PlaybackStatus == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing;
            var source = position == null && hasMetadata && !string.IsNullOrWhiteSpace(artist) &&
                (playing || info.PlaybackStatus == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Paused)
                ? new NetEaseProgress.Source(revision, title, artist, playing) : (NetEaseProgress.Source?)null;
            var observed = _modes.Snapshot(revision, source);
            mode = observed.Mode;
            if (observed.Progress is { } progress)
            {
                position = progress.Position;
                duration = progress.Duration;
                if (duration is > 1 and <= 86400 && observed.CanSeek) seekToken = progress.Token;
            }
            // 诊断：仅在可用性变化时记录一次真实原因，便于排查进度条与点歌确认。
            string progressState = observed.Progress is not null ? "available"
                : source is null ? "skipped-source-null"
                : "unavailable-" + (_modes.ProgressIssue ?? "initial");
            if (progressState != _progressLogState)
            {
                _progressLogState = progressState;
                AppService.Log($"Progress: {progressState} track={title} status={info.PlaybackStatus}");
            }
        }
        QueueDescriptor? queue = null;
        if (hasMetadata && !string.IsNullOrWhiteSpace(artist) && IsQueueSource(session))
        {
            queue = await Task.Run(() => _queue.Read(revision, title, artist)?.Descriptor, cancellationToken)
                .ConfigureAwait(false);
        }
        if (revision != Interlocked.Read(ref _selectionRevision) || !ReferenceEquals(session, _session)) return null;
        Capabilities = new PlayerCapabilities
        {
            PlayPause = controls.IsPlayEnabled || controls.IsPauseEnabled,
            Previous = controls.IsPreviousEnabled,
            Next = controls.IsNextEnabled,
            Seek = seekToken != null || controls.IsPlaybackPositionEnabled,
            PlayMode = canRepeat || canShuffle || mode.HasValue,
            RepeatMode = canRepeat || mode.HasValue,
            Shuffle = canShuffle || mode.HasValue,
            ExclusivePlayMode = mode.HasValue,
            PlayerVolume = app.HasValue,
            Cover = coverId is not null,
            Metadata = hasMetadata,
            // 专辑能力以实际是否上报为准
            Album = album is not null,
        };

        string status = info.PlaybackStatus switch
        {
            GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing => "playing",
            GlobalSystemMediaTransportControlsSessionPlaybackStatus.Paused => "paused",
            _ => "idle",
        };

        return new PlaybackSnapshot
        {
            Status = status,
            Player = new PlayerIdentity(ResolvePlayerId(session.SourceAppUserModelId), ResolvePlayerName(session.SourceAppUserModelId)),
            Track = hasMetadata
                ? new TrackInfo
                {
                    Title = title,
                    Artist = artist,
                    Album = album,
                    CoverId = coverId,
                }
                : null,
            Volume = volume,
            Muted = muted,
            PlayerVolume = app?.Percent,
            PlayerMuted = app?.Muted,
            Position = position,
            Duration = duration,
            SeekToken = seekToken,
            Queue = status == "idle" ? null : queue,
            RepeatMode = mode switch
            {
                NetEasePlayMode.Mode.Single => "one",
                NetEasePlayMode.Mode.List => "all",
                NetEasePlayMode.Mode.Order or NetEasePlayMode.Mode.Shuffle => "off",
                _ => info.AutoRepeatMode switch
                {
                    MediaPlaybackAutoRepeatMode.None => "off",
                    MediaPlaybackAutoRepeatMode.Track => "one",
                    MediaPlaybackAutoRepeatMode.List => "all",
                    _ => null,
                },
            },
            ShuffleEnabled = mode.HasValue ? mode == NetEasePlayMode.Mode.Shuffle : info.IsShuffleActive,
            Capabilities = Capabilities,
            UpdatedAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
            Seq = Interlocked.Increment(ref _seq),
        };
    }

    /// <summary>读取封面并计算内容寻址 ID。封面不可用时返回 null。</summary>
    private async Task<string?> ResolveCoverIdAsync(
        GlobalSystemMediaTransportControlsSessionMediaProperties props, string playerId, string title, string artist)
    {
        try
        {
            if (props.Thumbnail is null) { ClearCover(); return null; }

            using var stream = await props.Thumbnail.OpenReadAsync();
            if (stream is null || stream.Size == 0 || stream.Size > 4 * 1024 * 1024)
            { ClearCover(); return null; }

            using var reader = new DataReader(stream);
            uint loaded = await reader.LoadAsync((uint)stream.Size);
            if (loaded == 0) return null;

            var bytes = new byte[loaded];
            reader.ReadBytes(bytes);

            // 内容寻址：同一封面得到同一 ID，便于服务端与客户端缓存去重
            string key = string.Join('\n', playerId, title, artist, CoverId(bytes));
            lock (_coverGate)
            {
                if (_coverKey != key)
                {
                    _coverCts?.Cancel();
                    _coverCts?.Dispose();
                    _coverCts = new CancellationTokenSource();
                    _coverKey = key;
                    _coverWaitingForHighRes = false;
                    if (bytes.Length <= NetEaseArtworkSource.MaxUploadBytes)
                        _cover = (bytes, NormalizeMimeType(stream.ContentType ?? ""));
                    else
                    {
                        var bounded = NetEaseArtworkSource.EncodeForUpload(bytes);
                        _cover = bounded is not null ? (bounded, "image/jpeg") : null;
                    }
                    if (ResolvePlayerId(playerId) == "cloudmusic")
                    {
                        // 网易云 SMTC 只有 135px 缩略图。先暂缓公布封面，等高清原图首次尝试结束
                        //（成功给高清、失败回退缩略图）；超过宽限时间仍未结束则先用缩略图，避免长时间空封面。
                        _coverWaitingForHighRes = true;
                        _coverWaitDeadline = Environment.TickCount64 + CoverHighResGraceMs;
                        var token = _coverCts.Token;
                        // 原图下载/核对不阻塞状态轮询和控制指令。完成后下一次快照会自然带上新内容 ID。
                        _ = Task.Run(async () =>
                        {
                            try
                            {
                                // 首次网络/缓存瞬时失败后仅重试一次，绝不按 300ms 轮询重复下载。
                                for (int attempt = 0; attempt < 2; attempt++)
                                {
                                    if (attempt > 0) await Task.Delay(TimeSpan.FromSeconds(10), token);
                                    var hd = await _artworkSource.TryGetAsync(title, artist, bytes, token);
                                    lock (_coverGate)
                                    {
                                        if (_coverKey != key || token.IsCancellationRequested) return;
                                        if (hd is not null) _cover = (hd, "image/jpeg");
                                        if (attempt == 0) _coverWaitingForHighRes = false;
                                        if (hd is not null) break;
                                    }
                                }
                            }
                            catch
                            {
                                lock (_coverGate)
                                {
                                    if (_coverKey == key) _coverWaitingForHighRes = false;
                                }
                            }
                        });
                    }
                }
                if (_coverWaitingForHighRes && Environment.TickCount64 >= _coverWaitDeadline)
                    _coverWaitingForHighRes = false;
                if (_coverWaitingForHighRes) return null;
                return _cover is { } cover ? CoverId(cover.Data) : null;
            }
        }
        catch
        {
            ClearCover();
            return null;
        }
    }

    private static string CoverId(byte[] bytes) => Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant()[..32];

    private void ClearCover()
    {
        lock (_coverGate)
        {
            _coverCts?.Cancel();
            _coverKey = null;
            _cover = null;
            _coverWaitingForHighRes = false;
        }
    }

    public Task<(byte[] Data, string MimeType)?> GetCoverAsync(CancellationToken cancellationToken = default)
    {
        lock (_coverGate) return Task.FromResult(_cover);
    }

    public async Task<(bool Ok, string? Error)> ExecuteAsync(
        ControlCommand command,
        int? volume = null,
        CancellationToken cancellationToken = default)
    {
        try
        {
            AttachCurrentSession();
            lock (_sessionGate)
            {
                // 定时暂停始终优先，撤销尚未投递的点播。音量调整不占用队列控件。
                if (command == ControlCommand.Pause) _pendingQueue?.Cancel();
                else if (_pendingQueue != null && command is not (ControlCommand.ToggleMute or
                    ControlCommand.SetVolume or ControlCommand.SetPlayerVolume))
                    return (false, "正在切换队列歌曲，请稍后再试");
            }
            if (command is ControlCommand.PlayPause or ControlCommand.Play or ControlCommand.Pause or
                ControlCommand.Next or ControlCommand.Previous) _ = _preview.StopAsync();
            // Global media keys cannot honor a pinned app; route its playback controls to the exact session.
            if (!string.IsNullOrWhiteSpace(_preferredSourceId)
                && command is ControlCommand.PlayPause or ControlCommand.Next or ControlCommand.Previous)
                return await ExecuteTargetedTransportAsync(command);
            switch (command)
            {
                case ControlCommand.PlayPause:
                    MediaKeys.PlayPause();
                    break;
                case ControlCommand.Play:
                    // 精确播放：不能用切换键代替，否则播放中下发 play 会变成暂停
                    return await TrySetPlaybackAsync(true);
                case ControlCommand.Pause:
                    // 精确暂停：暂停态下发 pause 若走切换键会被反向执行成播放
                    return await TrySetPlaybackAsync(false);
                case ControlCommand.Next:
                    MediaKeys.Next();
                    break;
                case ControlCommand.Previous:
                    MediaKeys.Previous();
                    break;
                case ControlCommand.SetPlayerVolume:
                    if (volume is not (>= 0 and <= 100)) return (false, "应用音量应为 0–100 的整数");
                    lock (_sessionGate)
                    {
                        var readback = SystemVolume.AccessPlayer(_session?.SourceAppUserModelId, volume.Value / 100f);
                        return readback?.Percent == volume.Value
                            ? (true, null)
                            : (false, "无法确认网易云音乐的应用音量，请检查播放会话");
                    }
                case ControlCommand.SetVolume:
                    if (volume is null) return (false, "缺少音量参数");
                    _volume?.SetLevelPercent(volume.Value);
                    break;
                case ControlCommand.ToggleMute:
                    MediaKeys.ToggleMute();
                    break;
                case ControlCommand.SetRepeatOff:
                case ControlCommand.SetRepeatTrack:
                case ControlCommand.SetRepeatList:
                case ControlCommand.SetShuffleOn:
                case ControlCommand.SetShuffleOff:
                    lock (_sessionGate)
                    {
                        if (_pendingQueue != null) return (false, "正在切换队列歌曲，请稍后再试");
                        _otherPanelCommands++;
                    }
                    try
                    {
                        await _preview.StopAsync();
                        return await SetPlayModeAsync(command, cancellationToken);
                    }
                    finally { lock (_sessionGate) _otherPanelCommands--; }
                default:
                    return (false, "不支持的指令");
            }

            return (true, null);
        }
        catch (Exception ex)
        {
            return (false, $"执行失败：{ex.Message}");
        }
    }

    private async Task<(bool Ok, string? Error)> ExecuteTargetedTransportAsync(ControlCommand command)
    {
        var session = _session;
        if (session is null) return (false, "固定的播放器尚未提供播放会话，请先在该播放器中开始播放。");
        var info = session.GetPlaybackInfo();
        bool accepted;
        if (command == ControlCommand.Next && info.Controls.IsNextEnabled) accepted = await session.TrySkipNextAsync();
        else if (command == ControlCommand.Previous && info.Controls.IsPreviousEnabled) accepted = await session.TrySkipPreviousAsync();
        else if (command == ControlCommand.PlayPause)
            return await TrySetPlaybackAsync(info.PlaybackStatus != GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing);
        else return (false, "当前播放器未提供此控制。");
        return accepted ? (true, null) : (false, "播放器拒绝了控制请求。");
    }

    private static bool UseNetEaseModes(GlobalSystemMediaTransportControlsSession session,
        GlobalSystemMediaTransportControlsSessionPlaybackInfo info) =>
        string.Equals(session.SourceAppUserModelId, "cloudmusic.exe", StringComparison.OrdinalIgnoreCase)
        && !(info.Controls.IsRepeatEnabled && info.AutoRepeatMode.HasValue)
        && !(info.Controls.IsShuffleEnabled && info.IsShuffleActive.HasValue);

    async Task<bool> ISeekablePlayer.SeekAsync(int position, string seekToken, CancellationToken token)
    {
        lock (_sessionGate)
        {
            if (_pendingQueue != null) return false;
            _otherPanelCommands++;
        }
        try
        {
            await _preview.StopAsync();
            var snapshot = await GetSnapshotAsync(token);
            if (snapshot?.SeekToken != seekToken || snapshot.Track is not { } track ||
                snapshot.Duration is not double duration || position < 0 || position >= duration) return false;
            var session = _session;
            long revision = Interlocked.Read(ref _selectionRevision);
            if (session == null || !UseNetEaseModes(session, session.GetPlaybackInfo())) return false;
            var source = new NetEaseProgress.Source(revision, track.Title, track.Artist, snapshot.Status == "playing");
            bool Current()
            {
                if (_disposed || token.IsCancellationRequested || _pollCts?.IsCancellationRequested != false) return false;
                AttachCurrentSession();
                return ReferenceEquals(session, _session) && revision == Interlocked.Read(ref _selectionRevision);
            }
            bool SameSong()
            {
                if (!Current()) return false;
                var media = session.TryGetMediaPropertiesAsync().AsTask(token).GetAwaiter().GetResult();
                return media?.Title == track.Title && media.Artist == track.Artist &&
                    (session.GetPlaybackInfo().PlaybackStatus == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing)
                        == source.Playing && Current();
            }
            return await _modes.SeekAsync(source, position, seekToken, SameSong, token);
        }
        catch (Exception ex) when (ex is not OutOfMemoryException) { return false; }
        finally { lock (_sessionGate) _otherPanelCommands--; }
    }

    private async Task<(bool Ok, string? Error)> SetPlayModeAsync(ControlCommand command, CancellationToken token)
    {
        AttachCurrentSession();
        var session = _session;
        if (session is null) return (false, "未检测到播放器会话");
        var info = session.GetPlaybackInfo();
        if (UseNetEaseModes(session, info))
        {
            var revision = Interlocked.Read(ref _selectionRevision);
            bool StillCurrent()
            {
                if (_disposed || _pollCts?.IsCancellationRequested != false) return false;
                AttachCurrentSession();
                return ReferenceEquals(session, _session)
                    && revision == Interlocked.Read(ref _selectionRevision);
            }
            return await _modes.SetAsync(command, revision, StillCurrent, token)
                ? (true, null) : (false, "未能确认网易云播放模式，请查看播放器后重试");
        }
        bool shuffle = command is ControlCommand.SetShuffleOn or ControlCommand.SetShuffleOff;
        bool enabled = command == ControlCommand.SetShuffleOn;
        var repeat = command switch
        {
            ControlCommand.SetRepeatTrack => MediaPlaybackAutoRepeatMode.Track,
            ControlCommand.SetRepeatList => MediaPlaybackAutoRepeatMode.List,
            _ => MediaPlaybackAutoRepeatMode.None,
        };
        if (shuffle ? !info.Controls.IsShuffleEnabled || !info.IsShuffleActive.HasValue
            : !info.Controls.IsRepeatEnabled || !info.AutoRepeatMode.HasValue)
            return (false, "当前播放器未开放此播放模式控制");
        bool Matches(GlobalSystemMediaTransportControlsSessionPlaybackInfo state) => shuffle
            ? state.IsShuffleActive == enabled : state.AutoRepeatMode == repeat;
        if (Matches(info)) return (true, null);
        bool accepted = shuffle ? await session.TryChangeShuffleActiveAsync(enabled)
            : await session.TryChangeAutoRepeatModeAsync(repeat);
        if (!accepted) return (false, "播放器拒绝了播放模式请求");
        for (int attempt = 0; attempt < 20; attempt++)
        {
            token.ThrowIfCancellationRequested();
            if (!ReferenceEquals(session, _session)) return (false, "播放器已切换，请重试");
            if (Matches(session.GetPlaybackInfo())) return (true, null);
            await Task.Delay(100, token);
        }
        return (false, "播放器尚未确认播放模式，请重试");
    }

    /// <summary>
    /// 通过 SMTC 精确设置播放状态。
    /// </summary>
    /// <remarks>
    /// 「播放/暂停」切换键无法表达目标状态：暂停态下发 pause 会反向开播。
    /// 因此 play / pause 走 SMTC 的 TryPlayAsync / TryPauseAsync。
    /// 无会话或播放器拒绝时如实返回失败，不做猜测性回退，避免产生与用户意图相反的操作。
    /// </remarks>
    private async Task<(bool Ok, string? Error)> TrySetPlaybackAsync(bool play)
    {
        var session = _session;
        if (session is null)
        {
            return (false, string.IsNullOrWhiteSpace(_preferredSourceId) ? "未检测到播放器会话，无法精确控制播放状态"
                : $"尚未检测到固定的{ResolvePlayerName(_preferredSourceId)}播放会话，请先在该播放器中开始播放。");
        }

        try
        {
            bool ok = play ? await session.TryPlayAsync() : await session.TryPauseAsync();
            if (ok) return (true, null);
            return (false, play ? "播放器拒绝了播放请求" : "播放器拒绝了暂停请求");
        }
        catch (Exception ex)
        {
            return (false, $"执行失败：{ex.Message}");
        }
    }

    /// <summary>状态有变化时触发事件，避免无意义的上报。</summary>
    private async Task PublishAsync()
    {
        PlaybackSnapshot? snapshot;
        try
        {
            snapshot = await GetSnapshotAsync();
        }
        catch
        {
            return;
        }

        if (snapshot is null) return;

        string fingerprint = string.Join('|',
            snapshot.Status,
            snapshot.Player?.Id ?? string.Empty,
            snapshot.Track?.Title ?? string.Empty,
            snapshot.Track?.Artist ?? string.Empty,
            snapshot.Track?.Album ?? string.Empty,
            snapshot.Track?.CoverId ?? string.Empty,
            snapshot.Volume.ToString(),
            snapshot.Muted.ToString(),
            snapshot.PlayerVolume.ToString(),
            snapshot.PlayerMuted.ToString(),
            snapshot.RepeatMode ?? string.Empty,
            snapshot.ShuffleEnabled?.ToString() ?? string.Empty,
            snapshot.Capabilities.RepeatMode.ToString(),
            snapshot.Capabilities.Shuffle.ToString(),
            snapshot.Capabilities.ExclusivePlayMode.ToString(),
            snapshot.Queue?.Token ?? string.Empty,
            snapshot.Queue?.CurrentId ?? string.Empty,
            snapshot.Queue?.CanPlay.ToString() ?? string.Empty,
            snapshot.Queue?.CanInsert.ToString() ?? string.Empty,
            snapshot.SeekToken ?? string.Empty,
            snapshot.Duration?.ToString("F2") ?? string.Empty,
            snapshot.Position?.ToString("F1") ?? string.Empty);

        if (fingerprint == _lastFingerprint) return;
        _lastFingerprint = fingerprint;

        StateChanged?.Invoke(this, snapshot);
    }

    /// <summary>
    /// 规范化 MIME 类型。
    /// 部分播放器返回复合格式（如 "image/jpeg,image/jpe,image/jpg"），
    /// 取首个有效类型并映射为标准 MIME，避免被服务端白名单拒绝。
    /// </summary>
    private static string NormalizeMimeType(string raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return "image/jpeg";

        // 取逗号分隔的首项
        string first = raw.Split(',')[0].Trim().ToLowerInvariant();
        if (first.Length == 0) return "image/jpeg";

        return first switch
        {
            "image/jpeg" or "image/jpe" or "image/jpg" => "image/jpeg",
            "image/png" => "image/png",
            "image/webp" => "image/webp",
            "image/bmp" or "image/x-ms-bmp" => "image/bmp",
            _ => "image/jpeg",
        };
    }

    /// <summary>将应用 ID 映射为适配器 ID。</summary>
    private static string ResolvePlayerId(string? appUserModelId)
    {
        if (string.IsNullOrWhiteSpace(appUserModelId)) return AdapterId;
        string lower = appUserModelId.ToLowerInvariant();
        if (lower.Contains("cloudmusic")) return "cloudmusic";
        if (lower.Contains("qqmusic")) return "qqmusic";
        if (lower.Contains("kgmusic") || lower.Contains("kugou")) return "kugou";
        if (lower.Contains("kuwo")) return "kuwo";
        if (lower.Contains("spotify")) return "spotify";
        return "smtc";
    }

    /// <summary>将应用 ID 映射为展示名。</summary>
    private static string ResolvePlayerName(string? appUserModelId)
    {
        if (string.IsNullOrWhiteSpace(appUserModelId)) return AdapterName;
        string lower = appUserModelId.ToLowerInvariant();
        if (lower.Contains("cloudmusic")) return "网易云音乐";
        if (lower.Contains("qqmusic")) return "QQ 音乐";
        if (lower.Contains("kgmusic") || lower.Contains("kugou")) return "酷狗音乐";
        if (lower.Contains("kuwo")) return "酷我音乐";
        if (lower.Contains("spotify")) return "Spotify";
        if (lower.Contains("msedge") || lower.Contains("chrome")) return "浏览器";
        return appUserModelId;
    }

    public async ValueTask DisposeAsync()
    {
        if (_disposed) return;
        _disposed = true;

        await StopAsync();
        ClearCover();
        _coverCts?.Dispose();
        _artworkSource.Dispose();
        _volume?.Dispose();
        _pollCts?.Dispose();
    }
}
