using System.Collections.Generic;
using Nmrc.Desktop.Players;

namespace Nmrc.Desktop.UI;

/// <summary>Describe the current snapshot without treating missing session data as incompatibility.</summary>
public static class PlaybackPresentation
{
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
        Add(caps.Seek, "播放进度");
        Add(caps.PlayMode, "播放模式");

        var lines = new List<string>();
        if (available.Count > 0) lines.Add("当前可用：" + string.Join("、", available));
        if (unavailable.Count > 0) lines.Add("当前播放器未提供：" + string.Join("、", unavailable));
        lines.Add(volumeNote);
        return string.Join("\n", lines);
    }
}
