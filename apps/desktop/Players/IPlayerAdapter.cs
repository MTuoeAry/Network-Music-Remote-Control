using System;
using System.Collections.Generic;
using System.Threading;
using System.Threading.Tasks;

namespace Nmrc.Desktop.Players;

/// <summary>
/// 播放器能力声明。由适配器根据播放器实际接口能力填写，
/// 移动端据此动态降级界面，严禁假定全部支持。
/// </summary>
/// <remarks>
/// 字段与 packages/protocol 的 Capabilities 一一对应。
/// 网易云音乐 3.1.43 实测结果：seek / playMode / album 为 false。
/// </remarks>
public sealed record PlayerCapabilities
{
    public bool PlayPause { get; init; } = true;
    public bool Previous { get; init; } = true;
    public bool Next { get; init; } = true;

    /// <summary>播放器跳转能力，远端操作还需有效 SeekToken。只读进度由 Position 和 Duration 决定。</summary>
    public bool Seek { get; init; }

    /// <summary>播放模式切换（随机 / 循环）。网易云 3.1.43 不支持。</summary>
    public bool PlayMode { get; init; }
    public bool RepeatMode { get; init; }
    public bool Shuffle { get; init; }
    public bool ExclusivePlayMode { get; init; }

    /// <summary>可唯一识别 Windows 混音器中的播放器会话。</summary>
    public bool PlayerVolume { get; init; }

    public bool Cover { get; init; }
    public bool Metadata { get; init; }

    /// <summary>专辑信息。网易云 3.1.43 未上报。</summary>
    public bool Album { get; init; }
}

/// <summary>当前曲目信息。</summary>
public sealed record TrackInfo
{
    public required string Title { get; init; }
    public required string Artist { get; init; }

    /// <summary>播放器未上报时为 null，界面需容忍缺失。</summary>
    public string? Album { get; init; }

    /// <summary>封面引用 ID（内容寻址）。无封面时为 null。</summary>
    public string? CoverId { get; init; }
}

/// <summary>播放器标识。</summary>
public sealed record PlayerIdentity(string Id, string Name);

/// <summary>播放状态快照。</summary>
public sealed record PlaybackSnapshot
{
    /// <summary>playing / paused / idle</summary>
    public required string Status { get; init; }

    public PlayerIdentity? Player { get; init; }
    public TrackInfo? Track { get; init; }
    public int Volume { get; init; }
    public bool Muted { get; init; }
    public int? PlayerVolume { get; init; }
    public bool? PlayerMuted { get; init; }

    /// <summary>播放进度（秒）。仅当能力支持时有意义。</summary>
    public double? Position { get; init; }

    /// <summary>总时长（秒）。仅当能力支持时有意义。</summary>
    public double? Duration { get; init; }
    public string? SeekToken { get; init; }
    internal QueueDescriptor? Queue { get; init; }
    /// <summary>off / one / all；未上报时为 null。</summary>
    public string? RepeatMode { get; init; }
    public bool? ShuffleEnabled { get; init; }

    public required PlayerCapabilities Capabilities { get; init; }
    public long UpdatedAt { get; init; }
    public long Seq { get; init; }
}

internal sealed record QueueDescriptor(string Token, string CurrentId, int CurrentIndex, bool CanPlay, int Total, bool CanInsert = false);
internal sealed record QueueItem(string Id, string Title, string Artist, string Album, double Duration);
internal sealed record QueuePage(string Token, int Offset, int Total, QueueItem[] Items);

internal interface IQueuePreviewPlayer
{
    void PreviewQueue(string queueToken, int? index, CancellationToken connection);
}

internal interface IQueuePlayer
{
    Task<QueuePage?> GetQueueAsync(string queueToken, int offset, CancellationToken token);
    Task<bool> InsertQueueItemAsync(string queueToken, string itemId, CancellationToken token);
    Task<bool> PlayQueueItemAsync(string queueToken, string itemId, CancellationToken token);
}

internal interface ISeekablePlayer
{
    Task<bool> SeekAsync(int position, string seekToken, CancellationToken token);
}

/// <summary>可下发的控制指令。与协议白名单保持一致。</summary>
public enum ControlCommand
{
    PlayPause,
    Play,
    Pause,
    Next,
    Previous,
    SetVolume,
    SetPlayerVolume,
    ToggleMute,
    SetRepeatOff,
    SetRepeatTrack,
    SetRepeatList,
    SetShuffleOn,
    SetShuffleOff,
}

/// <summary>
/// 统一播放器适配接口。
/// 新增播放器（QQ 音乐、酷狗、Spotify 等）只需实现本接口，
/// 核心系统（通信、状态同步、界面）无需改动。
/// </summary>
public interface IPlayerAdapter : IAsyncDisposable
{
    /// <summary>适配器标识，如 cloudmusic。</summary>
    string Id { get; }

    /// <summary>展示名，如「网易云音乐」。</summary>
    string Name { get; }

    /// <summary>播放器当前是否在运行。</summary>
    bool IsRunning { get; }

    /// <summary>能力声明。可能在运行时根据播放器实际状态调整。</summary>
    PlayerCapabilities Capabilities { get; }

    /// <summary>播放器状态发生变化时触发。</summary>
    event EventHandler<PlaybackSnapshot>? StateChanged;

    /// <summary>启动监听。</summary>
    Task StartAsync(CancellationToken cancellationToken = default);

    /// <summary>停止监听。</summary>
    Task StopAsync();

    /// <summary>读取当前播放状态快照。</summary>
    Task<PlaybackSnapshot?> GetSnapshotAsync(CancellationToken cancellationToken = default);

    /// <summary>
    /// 执行控制指令。
    /// 返回是否成功下发到系统；失败时 error 为用户可读原因。
    /// </summary>
    Task<(bool Ok, string? Error)> ExecuteAsync(
        ControlCommand command,
        int? volume = null,
        CancellationToken cancellationToken = default);

    /// <summary>读取封面图片字节。封面不可用时返回 null。</summary>
    Task<(byte[] Data, string MimeType)?> GetCoverAsync(CancellationToken cancellationToken = default);
}

/// <summary>适配器工厂，便于按播放器注册与扩展。</summary>
public interface IPlayerAdapterFactory
{
    /// <summary>创建适配器实例。</summary>
    IPlayerAdapter Create();
}
