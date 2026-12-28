using System.Text.Json;
using Nmrc.Desktop.Platform;
using Nmrc.Desktop.Players;
using Windows.Media.Control;
using Song = Nmrc.Desktop.Players.NetEaseQueue.Song;

// 本机实验，不开放远程调用。默认只读。显式验证只允许已适配版本、后台窗口和已暂停的队列。
internal sealed class VerifyQueue
{
    private readonly SmtcPlayerAdapter player;
    private readonly string source;
    private readonly Song[] songs;
    private readonly Song original;
    public static async Task RunAsync(bool verify, string? targetId)
    {
        var manager = await GlobalSystemMediaTransportControlsSessionManager.RequestAsync();
        string source = manager.GetSessions().Single(s => SystemVolume.SupportsSource(s.SourceAppUserModelId)).SourceAppUserModelId;
        await using var player = new SmtcPlayerAdapter(source);
        await player.StartAsync();
        var songs = NetEaseQueue.Read();
        var state = await player.GetSnapshotAsync();
        var current = state?.Track is { } t ? NetEaseQueue.Resolve(songs, t.Title, t.Artist) : null;
        Console.WriteLine(JsonSerializer.Serialize(new { count = songs.Length, candidate = current?.Id, state?.Status }));
        if (!verify)
        {
            foreach (var s in songs) Console.WriteLine(JsonSerializer.Serialize(s));
            return;
        }
        if (current == null || state?.Status != "paused") throw new InvalidOperationException("请先暂停在队列中可唯一识别的歌曲。");
        var target = targetId == null ? null : songs.SingleOrDefault(s => s.Id == targetId);
        if (targetId != null && (target == null || target == current))
            throw new ArgumentException("请指定队列里另一首歌曲的数字 ID。");
        await Task.Run(() => new VerifyQueue(player, source, songs, current).Run(target));
    }

    private VerifyQueue(SmtcPlayerAdapter player, string source, Song[] songs, Song current)
    {
        this.player = player;
        this.source = source;
        this.songs = songs;
        original = current;
    }

    private static void Check(bool ok, string reason)
    {
        if (!ok) throw new InvalidOperationException(reason);
    }

    private PlaybackSnapshot Snapshot() => player.GetSnapshotAsync().GetAwaiter().GetResult()
        ?? throw new InvalidOperationException("会话已断开");

    private bool IsSong(PlaybackSnapshot snap, Song song) => snap.Track is { } t &&
        NetEaseQueue.Resolve(songs, t.Title, t.Artist)?.Id == song.Id;

    private void Run(Song? target)
    {
        double? position = null;
        try
        {
            NetEaseQueueControl.WithPanel(songs, CancellationToken.None,
                panel => VerifyOpenQueue(panel, target, ref position));
        }
        finally
        {
            if (target != null && position is > 0.55) RestorePosition(position.Value);
        }
    }

    private void VerifyOpenQueue(NetEaseQueuePanel panel, Song? target, ref double? position)
    {
        Check(panel.Minimized || !panel.Visible, "此探针只用于后台验证");
        panel.CheckActive(original, pausedOnly: true);
        if (target == null)
        {
            try { Scan(panel); }
            finally { panel.Locate(original); }
            return;
        }
        var before = Snapshot();
        for (int i = 0; i < 12 && before.Position == null; i++)
        {
            Thread.Sleep(350);
            before = Snapshot();
        }
        Check(IsSong(before, original) && before.Status == "paused", "原曲状态已变化");
        Check(before.Position != null && before.SeekToken != null, "原曲无可恢复的进度，暂不切歌");
        position = before.Position;
        Console.WriteLine($"start={original.Id} position={position} minimized={panel.Minimized} visible={panel.Visible}");
        RoundTrip(panel, target);
    }

    private void RestorePosition(double position)
    {
        // 最小化恢复布局后短暂出现旧帧。等待新快照；仅对原曲暂停且位置不符的情况重试。
        int attempts = 0;
        Thread.Sleep(1300);
        for (int i = 0; i < 20; i++)
        {
            Thread.Sleep(350);
            var now = Snapshot();
            Check(IsSong(now, original) && now.Status == "paused", "原曲或暂停状态已变化，不覆盖用户选择");
            if (now.SeekToken == null || now.Position == null) continue;
            if (Math.Abs(now.Position.Value - Math.Round(position)) <= 0.55)
            {
                Console.WriteLine($"restoredSeconds={now.Position}");
                return;
            }
            if (attempts++ >= 2) break;
            using var timeout = new CancellationTokenSource(3400);
            var ok = ((ISeekablePlayer)player).SeekAsync((int)Math.Round(position), now.SeekToken, timeout.Token)
                .GetAwaiter().GetResult();
            Console.WriteLine($"restoreFrom={now.Position} seek={ok}");
            Thread.Sleep(1500);
        }
        throw new InvalidOperationException("未确认恢复原进度");
    }

    private void Scan(NetEaseQueuePanel panel)
    {
        var seen = new HashSet<int>();
        foreach (var goal in new[] { 0, songs.Length - 1 })
        {
            for (int i = 0; i < 24; i++)
            {
                var rows = panel.Rows();
                seen.UnionWith(rows.Select(x => x.Song.Order));
                Console.WriteLine($"range={rows[0].Song.Order}..{rows[^1].Song.Order} matched={seen.Count}");
                var best = rows.MinBy(x => Math.Abs(x.Song.Order - goal));
                if (best.Song.Order == goal) break;
                panel.Scroll(best.Row);
            }
        }
        Check(seen.Count == songs.Length, "队列未全部核对");
    }

    private void RoundTrip(NetEaseQueuePanel panel, Song target)
    {
        var mixer = SystemVolume.AccessPlayer(source) ?? throw new InvalidOperationException("无唯一应用音量会话");
        try
        {
            Check(SystemVolume.AccessPlayer(source, 0, mixer.Key)?.Level == 0, "不能静音验证");
            panel.SelectSong(target, () =>
            {
                var now = Snapshot();
                return IsSong(now, original) && now.Status == "paused";
            });
            PlaybackSnapshot? first = null;
            for (int i = 0; i < 24; i++)
            {
                Thread.Sleep(400);
                var snap = Snapshot();
                if (!IsSong(snap, target) || snap.Position == null || snap.Status != "playing")
                {
                    first = null;
                    continue;
                }
                first ??= snap;
                if (!(snap.Position - first.Position >= 0.5)) continue;
                string label = panel.Rows().Single(r => r.Song == target).Row.CurrentName;
                if (!NetEaseQueue.Confirmed(songs, target.Id, first, snap, label)) continue;
                Console.WriteLine($"verified={target.Id} status={snap.Status} seconds={first.Position}->{snap.Position}");
                return;
            }
            throw new InvalidOperationException("未确认点播，播放状态、进度或高亮不一致");
        }
        finally
        {
            try
            {
                var current = Snapshot();
                if (IsSong(current, target))
                {
                    panel.SelectSong(original, () => IsSong(Snapshot(), target));
                    for (int i = 0; i < 20; i++)
                    {
                        Thread.Sleep(250);
                        var now = Snapshot();
                        if (!IsSong(now, original)) continue;
                        if (now.Status == "paused") break;
                        // 刚切回时进度条宽度可能为零。保持应用静音，等到可读再暂停，
                        // 避免暂停后没有可用于恢复原位置的曲目标识。
                        if (now.Position == null && i < 16) continue;
                        player.ExecuteAsync(ControlCommand.Pause).GetAwaiter().GetResult();
                        Thread.Sleep(750);
                    }
                    var back = Snapshot();
                    Check(IsSong(back, original) && back.Status == "paused", "未恢复原曲暂停状态");
                    Console.WriteLine($"returned={original.Id} status={back.Status}");
                }
            }
            finally
            {
                var actual = SystemVolume.AccessPlayer(source);
                if (actual?.Key == mixer.Key && actual.Value.Level == 0)
                    SystemVolume.AccessPlayer(source, mixer.Level, mixer.Key);
                var final = SystemVolume.AccessPlayer(source);
                Check(final?.Key == mixer.Key && Math.Abs(final.Value.Level - mixer.Level) < .0001,
                    "原应用音量未确认恢复");
                Console.WriteLine($"volume={final?.Percent} minimized={panel.Minimized} visible={panel.Visible}");
            }
        }
    }
}
