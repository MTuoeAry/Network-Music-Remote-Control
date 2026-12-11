using Nmrc.Desktop.Players;
using Nmrc.Desktop.UI;

internal static class PlaybackPresentationChecks
{
    public static void Run()
    {
        PlaybackSnapshot Snapshot(PlayerIdentity? player, string status, PlayerCapabilities caps) => new()
        {
            Player = player, Status = status, Capabilities = caps,
        };
        var none = new PlayerCapabilities { PlayPause = false, Previous = false, Next = false };
        foreach (var snapshot in new PlaybackSnapshot?[] { null, Snapshot(null, "idle", none), Snapshot(null, "idle", new()) })
        {
            string text = PlaybackPresentation.DescribeCapabilities(snapshot);
            Require(text.Contains("尚未检测到播放会话") && !text.Contains("未提供：") && !text.Contains("不支持")
                && !text.Contains("播放 / 暂停"), "missing session must never classify individual capabilities");
        }
        var player = new PlayerIdentity("test", "test");
        var readable = new PlayerCapabilities { Metadata = true, Cover = true };
        foreach (string status in new[] { "playing", "paused", "idle" })
        {
            string text = PlaybackPresentation.DescribeCapabilities(Snapshot(player, status, readable));
            Require(text.Contains("当前可用：播放 / 暂停、上一首、下一首、歌名与歌手、封面")
                && text.Contains("当前播放器未提供：专辑信息、播放进度、播放模式") && !text.Contains("不支持"),
                "existing session must describe current capabilities, independent of playback status");
        }
        string unavailable = PlaybackPresentation.DescribeCapabilities(Snapshot(player, "paused", none));
        Require(unavailable.Contains("当前播放器未提供：") && !unavailable.Contains("尚未检测") && !unavailable.Contains("当前可用："),
            "unavailable controls in an existing session differ from a missing session");
        Console.WriteLine("PASS: capability copy distinguishes missing sessions, paused/idle sessions and currently unavailable fields");
    }

    private static void Require(bool value, string message) { if (!value) throw new Exception(message); }
}
