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
                && text.Contains("当前播放器未提供：专辑信息、播放进度、循环模式、随机播放") && !text.Contains("不支持"),
                "existing session must describe current capabilities, independent of playback status");
        }
        string unavailable = PlaybackPresentation.DescribeCapabilities(Snapshot(player, "paused", none));
        Require(unavailable.Contains("当前播放器未提供：") && !unavailable.Contains("尚未检测") && !unavailable.Contains("当前可用："),
            "unavailable controls in an existing session differ from a missing session");
        Console.WriteLine("PASS: capability copy distinguishes missing sessions, paused/idle sessions and currently unavailable fields");

        var repeatOnly = Snapshot(player, "playing", new() { PlayMode = true, RepeatMode = true, Shuffle = false });
        Require(PlaybackPresentation.DescribeCapabilities(repeatOnly).Contains("循环模式\n当前播放器未提供：")
            && PlaybackPresentation.DescribeCapabilities(repeatOnly).Contains("随机播放"),
            "aggregate play mode support must not imply shuffle support");
        Require(PlaybackPresentation.Status(null).Contains("读取") && PlaybackPresentation.Title(null).Contains("读取"),
            "no initial snapshot is loading, not stopped playback");
        foreach (string status in new[] { "playing", "paused" })
        {
            var noTrack = Snapshot(player, status, readable);
            Require(!PlaybackPresentation.Title(noTrack).Contains("未在播放")
                && PlaybackPresentation.Title(noTrack).Contains("未提供")
                && PlaybackPresentation.TraySummary(noTrack).Contains(PlaybackPresentation.Status(noTrack)),
                "missing metadata must not contradict active or paused sessions in the window or tray");
        }
        var missingArtist = repeatOnly with { Track = new() { Title = "真实曲名", Artist = "" } };
        Require(PlaybackPresentation.Title(missingArtist) == "真实曲名"
            && PlaybackPresentation.Artist(missingArtist) == "歌手信息未提供", "preserve partial real metadata");
        Require(PlaybackPresentation.PlayPauseLabel(repeatOnly with { Status = "idle" }) == "播放 / 暂停",
            "an idle snapshot does not determine the toggle outcome");
        Console.WriteLine("PASS: playback and tray copy preserves partial metadata, loading state and separate repeat/shuffle capabilities");
    }

    private static void Require(bool value, string message) { if (!value) throw new Exception(message); }
}
