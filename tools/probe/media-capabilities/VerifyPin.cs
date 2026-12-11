using System.Text.Json;
using Nmrc.Desktop.Players;
using Windows.Media.Control;

internal static class VerifyPin
{
    public static async Task RunAsync()
    {
        if (File.Exists(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "Nmrc", "sleep-timer.txt")))
            throw new InvalidOperationException("An existing real sleep timer must be left undisturbed.");
        var manager = await GlobalSystemMediaTransportControlsSessionManager.RequestAsync();
        var native = manager.GetSessions().Single(s => s.SourceAppUserModelId.Equals("cloudmusic.exe", StringComparison.OrdinalIgnoreCase));
        await using var adapter = new SmtcPlayerAdapter("nmrc-missing-probe");
        await adapter.StartAsync();
        var absent = await adapter.GetSnapshotAsync();
        if (absent?.Player is not null || (await adapter.ExecuteAsync(ControlCommand.Next)).Ok)
            throw new Exception("A missing pinned source must not control another session.");
        adapter.SelectPlayer(native.SourceAppUserModelId);
        var before = await adapter.GetSnapshotAsync() ?? throw new Exception("No native snapshot");
        if (before.Volume > 2) throw new InvalidOperationException("Transport check requires the existing system volume to be at most 2; no volume change was made.");
        if (before.Player?.Id != "cloudmusic" || string.IsNullOrWhiteSpace(before.Track?.Title)) throw new Exception("No identifiable NetEase track");
        try
        {
            Require((await adapter.ExecuteAsync(ControlCommand.Next)).Ok, "pinned next rejected");
            var next = await Until(adapter, s => s.Track?.Title != before.Track.Title && s.Track is not null);
            Require((await adapter.ExecuteAsync(ControlCommand.Previous)).Ok, "pinned previous rejected");
            await Until(adapter, s => s.Track?.Title == before.Track.Title);
            Require((await adapter.ExecuteAsync(ControlCommand.Play)).Ok, "pinned play rejected");
            await Until(adapter, s => s.Status == "playing");
            await Task.Delay(500);
            var info = native.GetPlaybackInfo();
            var timeline = native.GetTimelineProperties();
            Console.WriteLine(JsonSerializer.Serialize(new
            {
                missingPinRejected = true, pinnedNextChangedTrack = next.Track?.Title != before.Track.Title,
                pinnedPreviousRestoredTrack = true, pinnedPlayConfirmed = true,
                playingCapabilities = new { repeatEnabled = info.Controls.IsRepeatEnabled, repeatMode = info.AutoRepeatMode?.ToString(),
                    seekEnabled = info.Controls.IsPlaybackPositionEnabled, positionSec = timeline.Position.TotalSeconds, endSec = timeline.EndTime.TotalSeconds },
            }, new JsonSerializerOptions { WriteIndented = true }));
        }
        finally
        {
            Require((await adapter.ExecuteAsync(before.Status == "playing" ? ControlCommand.Play : ControlCommand.Pause)).Ok, "original play status restore rejected");
            await Until(adapter, s => s.Status == before.Status);
            Console.WriteLine("Original playback status restored; system volume was unchanged.");
        }
    }

    private static async Task<PlaybackSnapshot> Until(SmtcPlayerAdapter adapter, Func<PlaybackSnapshot, bool> predicate)
    {
        for (int i = 0; i < 40; i++)
        {
            var state = await adapter.GetSnapshotAsync();
            if (state is not null && predicate(state)) return state;
            await Task.Delay(100);
        }
        throw new Exception("Native player did not confirm requested state within the probe window.");
    }
    private static void Require(bool value, string message) { if (!value) throw new Exception(message); }
}
