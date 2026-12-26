using System.Text.Json;
using Nmrc.Desktop.Platform;
using Nmrc.Desktop.Players;
using Windows.Media.Control;

internal static class VerifyVolume
{
    public static async Task RunAsync(bool playSample)
    {
        var manager = await GlobalSystemMediaTransportControlsSessionManager.RequestAsync();
        var player = manager.GetSessions().Single(s => SystemVolume.SupportsSource(s.SourceAppUserModelId));
        string source = player.SourceAppUserModelId;
        using var master = new SystemVolume();
        var original = SystemVolume.AccessPlayer(source) ?? throw new Exception("No unambiguous session");
        var others = SystemVolume.InspectMixer().Where(c => !c.CloudMusic).ToArray();
        int system = master.GetLevelPercent();
        bool mute = master.GetMute();
        void Verify(float expected)
        {
            var actual = SystemVolume.AccessPlayer(source);
            var current = SystemVolume.InspectMixer();
            if (actual is not { } channel || channel.Key != original.Key || channel.Muted != original.Muted ||
                Math.Abs(channel.Level - expected) > .0001 || master.GetLevelPercent() != system ||
                master.GetMute() != mute || others.Any(before => !current.Any(c => c.Key == before.Key &&
                    c.Level == before.Level && c.Muted == before.Muted)))
                throw new Exception("Independent readback or isolation check failed");
            Console.WriteLine(JsonSerializer.Serialize(new { channel.Level, channel.Active, system, mute, unchangedPeers = others.Length }));
        }
        Verify(original.Level);
        await using var adapter = new SmtcPlayerAdapter(source);
        await adapter.StartAsync();
        var before = await adapter.GetSnapshotAsync();
        if (before?.Capabilities.PlayerVolume != true || before.PlayerVolume != original.Percent)
            throw new Exception("Missing mixer snapshot");
        int percent = original.Percent > 0 ? original.Percent - 1 : 1;
        float target = percent / 100f;
        try
        {
            var result = await adapter.ExecuteAsync(ControlCommand.SetPlayerVolume, percent);
            if (!result.Ok) throw new Exception(result.Error);
            await Task.Delay(180);
            Verify(target);
            if ((await adapter.GetSnapshotAsync())?.PlayerVolume != percent)
                throw new Exception("Incorrect adapter readback");
        }
        finally
        {
            var now = SystemVolume.AccessPlayer(source);
            if (now?.Key == original.Key && Math.Abs(now.Value.Level - target) < .0001)
                SystemVolume.AccessPlayer(source, original.Level, original.Key);
            Verify(original.Level);
        }
        if (!playSample || player.GetPlaybackInfo().PlaybackStatus != GlobalSystemMediaTransportControlsSessionPlaybackStatus.Paused) return;
        if (File.Exists(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "Nmrc", "sleep-timer.txt")))
            throw new Exception("Active sleep timer");
        // 短暂静音采样。只在锁定网易云并确认读回后开始播放。
        bool requested = false;
        try
        {
            if (SystemVolume.AccessPlayer(source, 0, original.Key) is null) throw new Exception("Cannot silence player");
            Verify(0);
            requested = true;
            if (!await player.TryPlayAsync()) throw new Exception("Playback declined");
            for (int i = 0; i < 3; i++)
            {
                await Task.Delay(1100);
                var info = player.GetPlaybackInfo();
                var timeline = player.GetTimelineProperties();
                Verify(0);
                Console.WriteLine(JsonSerializer.Serialize(new { status = info.PlaybackStatus.ToString(),
                    info.Controls.IsRepeatEnabled, info.AutoRepeatMode, info.Controls.IsShuffleEnabled,
                    info.IsShuffleActive, info.Controls.IsPlaybackPositionEnabled,
                    position = timeline.Position.TotalSeconds, duration = timeline.EndTime.TotalSeconds }));
            }
        }
        finally
        {
            try
            {
                if (requested) await player.TryPauseAsync();
                await Task.Delay(650);
            }
            finally
            {
                if (SystemVolume.AccessPlayer(source) is { } now && now.Key == original.Key && now.Level == 0)
                    SystemVolume.AccessPlayer(source, original.Level, original.Key);
                Verify(original.Level);
                Console.WriteLine("Final playback: " + player.GetPlaybackInfo().PlaybackStatus);
            }
        }
    }
}
