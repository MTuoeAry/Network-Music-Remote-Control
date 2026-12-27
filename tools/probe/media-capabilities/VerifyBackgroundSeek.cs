using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text.Json;
using Nmrc.Desktop.Players;

// 显式运行才会改变进度。只测试已暂停的同一首歌，记录前台切换并恢复原位置。
internal static class VerifyBackgroundSeek
{
    [DllImport("user32.dll")] private static extern nint GetForegroundWindow();
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(nint h, out int pid);
    [DllImport("user32.dll")] private static extern bool IsWindowEnabled(nint h);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(nint h);
    [DllImport("user32.dll")] private static extern bool IsIconic(nint h);

    public static async Task RunAsync()
    {
        await using var player = new SmtcPlayerAdapter("cloudmusic.exe");
        await player.StartAsync();
        PlaybackSnapshot? state = null;
        for (int i = 0; i < 32 && state?.SeekToken == null; i++)
        {
            await Task.Delay(250);
            state = await player.GetSnapshotAsync();
        }
        if (state?.Status != "paused" || state.SeekToken is not { } key ||
            state.Position is not double start || state.Duration is not > 45 || Math.Round(start) >= state.Duration)
            throw new InvalidOperationException("需要暂停在有可读进度且支持跳转的曲目。");

        var candidates = new List<NetEaseSeek>();
        foreach (var p in Process.GetProcessesByName("cloudmusic"))
        {
            using (p)
                if (NetEaseSeek.Locate(p.Id) is { } target) candidates.Add(target);
        }
        var window = candidates.Single();
        var foreground = GetForegroundWindow();
        GetWindowThreadProcessId(foreground, out int originalPid);
        var visible = IsWindowVisible(window.Host);
        var minimized = IsIconic(window.Host);
        if (foreground == 0 || originalPid == window.Pid || !IsWindowEnabled(window.Widget))
            throw new InvalidOperationException("先让其他应用位于前台，且确认播放器窗口可用。");

        int goal = (int)Math.Round(start) + (start < state.Duration / 2 ? 12 : -12);
        async Task<bool> Seek(int position)
        {
            using var timeout = new CancellationTokenSource(3400);
            bool ok = await ((ISeekablePlayer)player).SeekAsync(position, key, timeout.Token);
            var now = await player.GetSnapshotAsync();
            Console.WriteLine(JsonSerializer.Serialize(new { position, ok, actual = now?.Position, now?.Status }));
            return ok && now?.SeekToken == key && now.Status == "paused" && now.Position is double actual &&
                Math.Abs(actual - position) <= 0.55;
        }

        using var stop = new CancellationTokenSource();
        int samples = 0, activated = 0, changed = 0, guarded = 0, otherPlayerWindow = 0;
        double longestMs = 0;
        bool stayedInPlace = true;
        var monitor = Task.Factory.StartNew(() =>
        {
            long? since = null;
            while (!stop.IsCancellationRequested)
            {
                samples++;
                var current = GetForegroundWindow();
                GetWindowThreadProcessId(current, out int pid);
                if (pid == window.Pid)
                {
                    activated++;
                    if (current != window.Widget || IsWindowEnabled(current)) otherPlayerWindow++;
                    since ??= Stopwatch.GetTimestamp();
                }
                else if (since is long first)
                {
                    longestMs = Math.Max(longestMs, Stopwatch.GetElapsedTime(first).TotalMilliseconds);
                    since = null;
                }
                if (current != foreground) changed++;
                stayedInPlace &= IsWindowVisible(window.Host) == visible && IsIconic(window.Host) == minimized;
                if (!IsWindowEnabled(window.Widget)) guarded++;
                // Windows 的 Sleep(1) 可能跨过整个调度周期。仅在短暂占用期间做高频采样。
                if (since.HasValue && Stopwatch.GetElapsedTime(since.Value).TotalMilliseconds < 60)
                    Thread.SpinWait(2000);
                else Thread.Sleep(2);
            }
            if (since.HasValue) longestMs = Math.Max(longestMs, Stopwatch.GetElapsedTime(since.Value).TotalMilliseconds);
        }, TaskCreationOptions.LongRunning);
        bool moved = false, restored = false;
        try
        {
            try { moved = await Seek(goal); }
            finally
            {
                await Task.Delay(850);
                var now = await player.GetSnapshotAsync();
                if (now?.Status == "paused" && now.SeekToken == key && now.Position is double value &&
                    Math.Abs(value - goal) <= 1.8)
                    restored = await Seek((int)Math.Round(start));
            }
            await Task.Delay(350);
        }
        finally { stop.Cancel(); await monitor; }
        bool enabled = IsWindowEnabled(window.Widget);
        bool placement = stayedInPlace && IsWindowVisible(window.Host) == visible && IsIconic(window.Host) == minimized;
        bool originalFront = GetForegroundWindow() == foreground;
        Console.WriteLine(JsonSerializer.Serialize(new { visible, minimized, start, moved, restored,
            samples, activated, otherPlayerWindow, longestMs, changed, guarded, enabled, placement, originalFront }));
        if (!moved || !restored || otherPlayerWindow != 0 || !originalFront || longestMs > 50 ||
            guarded == 0 || !enabled || !placement)
            throw new InvalidOperationException("跳转、恢复或前台窗口检查失败，见上述采样。");
    }
}
