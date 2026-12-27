using System.Collections.Generic;
using Nmrc.Desktop.Players;

namespace Nmrc.Desktop.UI;

/// <summary>Describe the current snapshot without treating missing session data as incompatibility.</summary>
public static class PlaybackPresentation
{
    public static string Status(PlaybackSnapshot? snapshot) => snapshot switch
    {
        null => "正在读取状态…",
        { Player: null } => "暂无播放会话",
        { Status: "playing" } => "播放中",
        { Status: "paused" } => "已暂停",
        { Status: "idle" } => "未在播放",
        _ => "播放状态未提供",
    };

    public static string Title(PlaybackSnapshot? snapshot)
    {
        if (!string.IsNullOrWhiteSpace(snapshot?.Track?.Title)) return snapshot.Track.Title;
        if (snapshot is null) return "正在读取播放信息";
        if (snapshot.Player is null) return "等待播放";
        return "歌曲信息未提供";
    }

    public static string Artist(PlaybackSnapshot? snapshot)
    {
        if (!string.IsNullOrWhiteSpace(snapshot?.Track?.Artist)) return snapshot.Track.Artist;
        if (snapshot is null) return "请稍候";
        return snapshot.Player is null ? "在电脑播放器中开始播放后自动检测" : "歌手信息未提供";
    }

    public static string Player(PlaybackSnapshot? snapshot)
        => snapshot is null ? "正在检测播放会话…"
            : snapshot.Player is null ? "尚未检测到播放会话"
            : string.IsNullOrWhiteSpace(snapshot.Player.Name) ? "播放器名称未提供" : snapshot.Player.Name;

    public static string TraySummary(PlaybackSnapshot? snapshot)
    {
        if (snapshot?.Player is null) return Status(snapshot);
        string artist = string.IsNullOrWhiteSpace(snapshot.Track?.Artist) ? "" : $" — {snapshot.Track.Artist}";
        return $"{Status(snapshot)} · {Title(snapshot)}{artist}";
    }

    public static string PlayPauseLabel(PlaybackSnapshot? snapshot) => snapshot?.Status switch
    {
        "playing" => "暂停",
        "paused" => "播放",
        _ => "播放 / 暂停",
    };

    public static string DescribeCapabilities(PlaybackSnapshot? snapshot)
    {
        const string volumeNote = "音量调节使用 Windows 系统主音量。";
        if (snapshot?.Player is null)
            return "尚未检测到播放会话，开始播放后会自动检测可用能力。\n" + volumeNote;

        var available = new List<string>();
        var unavailable = new List<string>();
        void Add(bool provided, string name)
        {
            if (provided) available.Add(name);
            else unavailable.Add(name);
        }

        var caps = snapshot.Capabilities;
        Add(caps.PlayPause, "播放 / 暂停");
        Add(caps.Previous, "上一首");
        Add(caps.Next, "下一首");
        Add(caps.Metadata, "歌名与歌手");
        Add(caps.Cover, "封面");
        Add(caps.Album, "专辑信息");
        Add(snapshot.Position.HasValue && snapshot.Duration > 0, "播放进度");
        // The aggregate PlayMode flag may represent only one of these controls.
        Add(caps.RepeatMode, "循环模式");
        Add(caps.Shuffle, "随机播放");

        var lines = new List<string>();
        if (available.Count > 0) lines.Add("当前可用：" + string.Join("、", available));
        if (unavailable.Count > 0) lines.Add("当前播放器未提供：" + string.Join("、", unavailable));
        lines.Add(volumeNote);
        return string.Join("\n", lines);
    }
}
