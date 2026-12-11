using Nmrc.Desktop;
using Nmrc.Desktop.Players;

internal static class ListeningChecks
{
    private sealed record Session(string Source);

    public static void Run(string root)
    {
        var now = DateTimeOffset.UtcNow;
        var deadline = now.AddSeconds(71);
        Require(SleepTimerDeadline.Extend(deadline, now, 10) == deadline.AddMinutes(10), "extension uses the original exact deadline, not a rounded phone snapshot");
        Reject(() => SleepTimerDeadline.Extend(null, now, 10));
        Reject(() => SleepTimerDeadline.Extend(now, now, 10));
        Reject(() => SleepTimerDeadline.Extend(deadline, now, 0));
        Reject(() => SleepTimerDeadline.Extend(now.AddMinutes(171), now, 10));
        Require(SleepTimerDeadline.Extend(now.AddMinutes(170), now, 10) == now.AddMinutes(180), "180-minute limit is inclusive");
        Console.WriteLine("PASS: timer extension preserves exact deadlines and rejects expired/missing timers and overflow");

        var music = new Session("cloudmusic.exe");
        var browser = new Session("browser.exe");
        var otherMusicSession = new Session("cloudmusic.exe");
        var all = new[] { music, browser, otherMusicSession };
        Require(PlayerSessionSelection.Select(all, browser, music, s => s.Source, null) == browser, "default follows the system session");
        Require(PlayerSessionSelection.Select(all, browser, music, s => s.Source, "CLOUDMUSIC.EXE") == music,
            "a pin ignores the browser current session and preserves the existing matching session");
        Require(PlayerSessionSelection.Select(new[] { browser }, browser, music, s => s.Source, "cloudmusic.exe") is null,
            "missing pinned player must never fall back to browser or a stale removed session");
        Require(ReferenceEquals(PlayerSessionSelection.Select(new[] { browser, otherMusicSession }, browser, music, s => s.Source, "cloudmusic.exe"), otherMusicSession),
            "reappearing pinned player can be selected without changing the preference");
        Console.WriteLine("PASS: player selection follows system or pins an exact source, never falling back when absent");

        var config = ClientConfig.Load(Path.Combine(root, "player-preference"));
        config.DeviceId = "dev_preference_test";
        config.DeviceToken = "local-config-fixture";
        config.PreferredPlayerId = "cloudmusic.exe";
        config.Save();
        var restored = ClientConfig.Load(Path.Combine(root, "player-preference"));
        Require(restored.PreferredPlayerId == "cloudmusic.exe" && restored.DeviceId == config.DeviceId && restored.DeviceToken == config.DeviceToken,
            "player preference roundtrips without changing registered identity");
        restored.PreferredPlayerId = null;
        restored.Save();
        Require(ClientConfig.Load(Path.Combine(root, "player-preference")).PreferredPlayerId is null, "follow-system preference roundtrips");
        Console.WriteLine("PASS: player preference survives config reload and preserves device identity");
    }

    private static void Reject(Action action) { try { action(); } catch (ArgumentException) { return; } catch (InvalidOperationException) { return; } throw new Exception("Expected rejection"); }
    private static void Require(bool condition, string message) { if (!condition) throw new Exception(message); }
}
