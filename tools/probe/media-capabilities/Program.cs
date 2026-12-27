using System.Text.Json;
using Windows.Media.Control;
using Nmrc.Desktop.Players;

if (args.Contains("--mode") || args.Contains("--progress"))
{
    await using var adapter = new SmtcPlayerAdapter("cloudmusic.exe");
    await adapter.StartAsync();
    for (int i = 0; i < (args.Contains("--progress") ? 16 : 6); i++)
    {
        var state = await adapter.GetSnapshotAsync();
        Console.WriteLine(JsonSerializer.Serialize(new { state?.Status, state?.Capabilities.ExclusivePlayMode,
            state?.RepeatMode, state?.ShuffleEnabled, state?.Position, state?.Duration, state?.Capabilities.Seek }));
        await Task.Delay(600);
    }
    return;
}
if (args is ["--queue"] or ["--verify-queue"] or ["--verify-queue", _])
{
    await VerifyQueue.RunAsync(args[0] == "--verify-queue", args.ElementAtOrDefault(1));
    return;
}
if (args.Contains("--verify-background-seek")) { await VerifyBackgroundSeek.RunAsync(); return; }
if (args.Contains("--verify-volume")) { await VerifyVolume.RunAsync(args.Contains("--play-sample")); return; }
if (args.Contains("--mixer"))
{
    using var master = new Nmrc.Desktop.Platform.SystemVolume();
    Console.WriteLine(JsonSerializer.Serialize(new { master = master.GetLevelPercent(), muted = master.GetMute(),
        sessions = Nmrc.Desktop.Platform.SystemVolume.InspectMixer().Select(c => new { c.CloudMusic, c.Active, c.Level, c.Muted }) }));
    return;
}
if (args.Contains("--verify-pin")) { await VerifyPin.RunAsync(); return; }

// Read only: never change a user's playback mode or position when its current value cannot be restored.
var manager = await GlobalSystemMediaTransportControlsSessionManager.RequestAsync();
var samples = new List<object>();
for (int sample = 0; sample < 3; sample++)
{
    var sessions = new List<object>();
    foreach (var session in manager.GetSessions())
    {
        var info = session.GetPlaybackInfo();
        var timeline = session.GetTimelineProperties();
        sessions.Add(new
        {
            source = session.SourceAppUserModelId,
            status = info.PlaybackStatus.ToString(),
            repeatEnabled = info.Controls.IsRepeatEnabled,
            repeatMode = info.AutoRepeatMode?.ToString(),
            shuffleEnabled = info.Controls.IsShuffleEnabled,
            shuffleActive = info.IsShuffleActive,
            seekEnabled = info.Controls.IsPlaybackPositionEnabled,
            positionSec = timeline.Position.TotalSeconds,
            startSec = timeline.StartTime.TotalSeconds,
            endSec = timeline.EndTime.TotalSeconds,
            nextEnabled = info.Controls.IsNextEnabled,
            previousEnabled = info.Controls.IsPreviousEnabled,
        });
    }
    samples.Add(new { checkedAt = DateTimeOffset.Now, current = manager.GetCurrentSession()?.SourceAppUserModelId, sessions });
    if (sample < 2) await Task.Delay(1000);
}
Console.WriteLine(JsonSerializer.Serialize(samples, new JsonSerializerOptions { WriteIndented = true }));
