using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text.Json;
using Interop.UIAutomationClient;
using Nmrc.Desktop.Platform;
using Nmrc.Desktop.Players;
using Windows.Media.Control;
using Element = Interop.UIAutomationClient.IUIAutomationElement;
using Song = Nmrc.Desktop.Players.NetEaseQueue.Song;

// 本机实验，不开放远程调用。默认只读。显式验证只允许已适配版本、后台窗口和已暂停的队列。
internal sealed class VerifyQueue
{
    private readonly SmtcPlayerAdapter player;
    private readonly string source;
    private readonly Song[] songs;
    private readonly Song original;
    private readonly NetEaseSeek window;
    private readonly nint renderer;
    private readonly bool minimized;
    private readonly bool visible;
    private readonly CUIAutomation8 ui = new() { ConnectionTimeout = 800, TransactionTimeout = 1100 };
    private IUIAutomationElement7 root = null!;
    private IUIAutomationTreeWalker walker = null!;
    private Element button = null!;
    private Element panel = null!;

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
        var found = NetEasePlayMode.FindRenderer() ?? throw new InvalidOperationException("找不到唯一渲染窗口");
        renderer = found.Window;
        window = NetEaseSeek.Locate(found.Pid) ?? throw new InvalidOperationException("窗口结构或播放器版本不受支持");
        minimized = IsIconic(window.Host);
        visible = IsWindowVisible(window.Host);
        Check(minimized || !visible, "请先最小化或收进托盘");
    }

    private static void Check(bool ok, string reason)
    {
        if (!ok) throw new InvalidOperationException(reason);
    }

    private void Guard()
    {
        Check(IsIconic(window.Host) == minimized && IsWindowVisible(window.Host) == visible &&
              window.Attached(renderer), "窗口已变化");
        Check(NetEaseQueue.Same(songs, NetEaseQueue.Read()), "队列已变化");
    }

    private PlaybackSnapshot Snapshot() => player.GetSnapshotAsync().GetAwaiter().GetResult()
        ?? throw new InvalidOperationException("会话已断开");

    private bool IsSong(PlaybackSnapshot snap, Song song) => snap.Track is { } t &&
        NetEaseQueue.Resolve(songs, t.Title, t.Artist)?.Id == song.Id;

    private void Run(Song? target)
    {
        nint dpi = SetThreadDpiAwarenessContext(-4);
        Check(dpi != 0, "无法使用物理坐标");
        bool sized = false;
        double? position = null;
        try
        {
            if (!GetClientRect(window.Widget, out var box)) throw new InvalidOperationException("缺少绘图区域");
            if (minimized && box.right == 0 && box.bottom == 0)
            {
                if (!window.Surface(out var surface) || !GetClientRect(renderer, out var size) ||
                    Math.Abs(size.right - surface.right) > 3 || Math.Abs(size.bottom - surface.bottom) > 3 ||
                    NetEaseSeek.Locate(window.Pid) != window || !IsIconic(window.Host))
                    throw new InvalidOperationException("绘图尺寸不一致");
                sized = SetWindowPos(window.Widget, 0, 0, 0, surface.right, surface.bottom, 0x216);
                Check(sized, "无法恢复内部渲染");
                Thread.Sleep(380);
            }
            Guard();
            OpenQueue();
            try { VerifyOpenQueue(target, ref position); }
            finally { CloseQueue(); }
        }
        finally
        {
            if (sized && IsIconic(window.Host) && NetEaseSeek.Locate(window.Pid) == window &&
                GetClientRect(window.Browser, out var parent) && parent.right == 0 && parent.bottom == 0)
                SetWindowPos(window.Widget, 0, 0, 0, 0, 0, 0x216);
            SetThreadDpiAwarenessContext(dpi);
            if (target != null && position is > 0.55) RestorePosition(position.Value);
        }
    }

    private void VerifyOpenQueue(Song? target, ref double? position)
    {
        var initial = Locate(original);
        Check(initial.CurrentName.StartsWith("play ", StringComparison.Ordinal), "队列高亮与原曲不符");
        if (target == null)
        {
            try { Scan(); }
            finally { Locate(original); }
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
        Console.WriteLine($"start={original.Id} position={position} minimized={minimized} visible={visible}");
        RoundTrip(target);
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

    private Element? Find(string name, int property = 30005) => root.FindFirstWithOptions(
        TreeScope.TreeScope_Descendants, ui.CreatePropertyCondition(property, name),
        TreeTraversalOptions.TreeTraversalOptions_LastToFirstOrder, root);

    private IEnumerable<Element> Children(Element parent)
    {
        for (var e = walker.GetFirstChildElement(parent); e != null; e = walker.GetNextSiblingElement(e))
            yield return e;
    }

    private void OpenQueue()
    {
        for (int i = 0; ; i++)
        {
            try { root = (IUIAutomationElement7)ui.ElementFromHandle(renderer); break; }
            catch (COMException) when (i < 3) { Thread.Sleep(300); }
        }
        walker = ui.ControlViewWalker;
        var play = Find("btn_pc_minibar_play", 30011) ?? throw new InvalidOperationException("缺少播放栏");
        button = walker.GetNextSiblingElement(walker.GetNextSiblingElement(play));
        Check(button?.CurrentName == "playlist" && button.CurrentControlType == 50011, "列表入口不匹配");
        if (Find("播放列表") == null)
        {
            var p = (IUIAutomationLegacyIAccessiblePattern)button!.GetCurrentPattern(10018);
            var a = p.GetIAccessible();
            Guard();
            Check(a.get_accName(p.CurrentChildId) == "playlist", "列表入口已变化");
            a.accDoDefaultAction(p.CurrentChildId);
            Thread.Sleep(650);
        }
        Refresh();
        panel = walker.GetParentElement(Find("播放列表") ?? throw new InvalidOperationException("未打开播放列表"));
        Check(Children(panel).ElementAt(1).CurrentName == songs.Length.ToString(), "列表数量不一致");
    }

    // 移出悬停行，避免时长被操作按钮替换。仅投递给播放栏，不移动系统光标。
    private void Refresh()
    {
        Guard();
        var p = Point(button);
        PostMessageW(window.Widget, 0x200, 0, p);
        Thread.Sleep(160);
        PostMessageW(window.Widget, 0x2a3, 0, 0);
        foreach (var node in new Element[] { button, root })
        {
            var a = ((IUIAutomationLegacyIAccessiblePattern)node.GetCurrentPattern(10018)).GetIAccessible();
            a.accLocation(out int x, out int y, out int w, out int h, 0);
            _ = a.accHitTest(x + w / 2, y + h / 2);
        }
        Thread.Sleep(500);
    }

    private (Element Row, Song Song)[] Rows()
    {
        Guard();
        var table = walker.GetFirstChildElement(Children(panel).Last());
        Check(table.CurrentControlType == 50036 && table.CurrentName == "grid", "队列结构变化");
        var rows = Children(table).Select(row =>
        {
            string label = row.CurrentName;
            if (label.StartsWith("pause ", StringComparison.Ordinal)) label = label[6..];
            else if (label.StartsWith("play ", StringComparison.Ordinal)) label = label[5..];
            return (Row: row, Song: songs.Single(s => s.MatchesRow(label)));
        }).ToArray();
        Check(rows.Length > 0 && rows.Select(x => x.Song.Order).SequenceEqual(
            Enumerable.Range(rows[0].Song.Order, rows.Length)), "曲目与队列顺序不一致");
        return rows;
    }

    private void Scroll(Element row)
    {
        Guard();
        ((IUIAutomationScrollItemPattern)row.GetCurrentPattern(10017)).ScrollIntoView();
        Thread.Sleep(500);
        Refresh();
    }

    private Element Locate(Song song)
    {
        for (int step = 0; step < 12; step++)
        {
            var match = Rows().MinBy(x => Math.Abs(x.Song.Order - song.Order));
            var b = match.Row.CurrentBoundingRectangle;
            var area = panel.CurrentBoundingRectangle;
            if (match.Song == song && b.top >= area.top + 72 && b.bottom <= area.bottom && b.bottom > b.top)
                return match.Row;
            Scroll(match.Row);
        }
        throw new InvalidOperationException("目标行未完整显示");
    }

    private void Scan()
    {
        var seen = new HashSet<int>();
        foreach (var goal in new[] { 0, songs.Length - 1 })
        {
            for (int i = 0; i < 24; i++)
            {
                var rows = Rows();
                seen.UnionWith(rows.Select(x => x.Song.Order));
                Console.WriteLine($"range={rows[0].Song.Order}..{rows[^1].Song.Order} matched={seen.Count}");
                var best = rows.MinBy(x => Math.Abs(x.Song.Order - goal));
                if (best.Song.Order == goal) break;
                Scroll(best.Row);
            }
        }
        Check(seen.Count == songs.Length, "队列未全部核对");
    }

    private int Point(Element node)
    {
        var b = node.CurrentBoundingRectangle;
        var p = new tagPOINT { x = (b.left + b.right) / 2, y = (b.top + b.bottom) / 2 };
        Check(ScreenToClient(window.Widget, ref p) && GetClientRect(window.Widget, out var box) &&
            p.x > 0 && p.x < box.right && p.y > 0 && p.y < box.bottom, "控件不在绘图区域");
        return (p.y << 16) | p.x;
    }

    private void SelectSong(Song from, Song to)
    {
        var row = Locate(to);
        var cover = walker.GetFirstChildElement(row);
        var b = cover.CurrentBoundingRectangle;
        var area = panel.CurrentBoundingRectangle;
        Check(cover.CurrentControlType == 50006 && cover.CurrentName == "" && b.left >= area.left &&
            b.right <= area.right && b.top >= area.top && b.bottom <= area.bottom &&
            b.right - b.left is >= 22 and <= 180 && Math.Abs(b.right - b.left - (b.bottom - b.top)) <= 1,
            "封面区域未确认");
        int point = Point(cover);
        Guard();
        var state = Snapshot();
        Check(IsSong(state, from) && (from != original || state.Status == "paused") &&
            to.MatchesRow(row.CurrentName) && Point(cover) == point, "当前歌曲或目标行已变化");
        var front = GetForegroundWindow();
        uint thread = GetWindowThreadProcessId(front, out int owner);
        Check(thread != 0 && owner != window.Pid && IsWindowEnabled(window.Widget), "前台或控件不可用");
        Check(PostMessageW(window.Widget, 0x200, 0, point), "无法定位选择行");
        Thread.Sleep(200);
        Guard();
        var latest = Snapshot();
        Check(IsSong(latest, from) && (from != original || latest.Status == "paused") &&
            Point(cover) == point && GetForegroundWindow() == front,
            "目标位置或前台已变化");
        Click(point, front, thread, owner, true);
        Refresh();
    }

    // 展开队列时全屏透明遮罩挡住进度条，先验证遮罩并单击列表按钮所在位置。
    private void CloseQueue()
    {
        Guard();
        if (Find("播放列表") == null) return;
        var document = ((IUIAutomationLegacyIAccessiblePattern)root.GetCurrentPattern(10018)).GetIAccessible();
        var b = button.CurrentBoundingRectangle;
        int x = (b.left + b.right) / 2, y = (b.top + b.bottom) / 2;
        _ = document.accHitTest(x, y);
        Thread.Sleep(160);
        if (document.accHitTest(x, y) is not IAccessible hit || hit.accParent is not IAccessible shade ||
            shade.get_accDefaultAction(0) != "click" || !string.IsNullOrEmpty(shade.get_accName(0)))
            throw new InvalidOperationException("无法确认队列遮罩");
        shade.accLocation(out int l, out int t, out int w, out int h, 0);
        var r = root.CurrentBoundingRectangle;
        Check(Math.Abs(r.left - l) <= 3 && Math.Abs(r.top - t) <= 3 &&
            Math.Abs(r.right - l - w) <= 3 && Math.Abs(r.bottom - t - h) <= 3 &&
            button.CurrentName == "playlist", "遮罩位置变化");
        var front = GetForegroundWindow();
        uint thread = GetWindowThreadProcessId(front, out int owner);
        Check(thread != 0 && owner != window.Pid && IsWindowEnabled(window.Widget), "前台或控件不可用");
        Click(Point(button), front, thread, owner, false);
        Refresh();
        Check(Find("播放列表") == null, "队列未关闭");
    }

    private void Click(int point, nint front, uint thread, int owner, bool twice)
    {
        Guard();
        Check(GetForegroundWindow() == front && !EnableWindow(window.Widget, false), "前台变化或目标已禁用");
        try
        {
            foreach (uint msg in twice ? new uint[] { 0x201, 0x203 } : new uint[] { 0x201 })
            {
                Check(window.Attached(renderer) && !IsWindowEnabled(window.Widget) &&
                    IsIconic(window.Host) == minimized && IsWindowVisible(window.Host) == visible &&
                    PostMessageW(window.Widget, msg, 1, point), "派发失败");
                try { window.WaitForPress(renderer, front, thread, owner); }
                finally
                {
                    if (window.Attached(renderer)) PostMessageW(window.Widget, 0x202, 0, point);
                }
                Thread.Sleep(36);
            }
        }
        finally
        {
            if (GetWindowThreadProcessId(window.Widget, out int pid) != 0 && pid == window.Pid &&
                NetEasePlayMode.Class(window.Widget) == "Chrome_WidgetWin_0") EnableWindow(window.Widget, true);
        }
    }

    private void RoundTrip(Song target)
    {
        var mixer = SystemVolume.AccessPlayer(source) ?? throw new InvalidOperationException("无唯一应用音量会话");
        try
        {
            Check(SystemVolume.AccessPlayer(source, 0, mixer.Key)?.Level == 0, "不能静音验证");
            SelectSong(original, target);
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
                string label = Rows().Single(r => r.Song == target).Row.CurrentName;
                if (!NetEaseQueue.Confirmed(songs, target.Id, first, snap, label)) continue;
                Guard();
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
                    SelectSong(target, original);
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
                Console.WriteLine($"volume={final?.Percent} minimized={IsIconic(window.Host)} visible={IsWindowVisible(window.Host)}");
            }
        }
    }

    [DllImport("user32.dll")] private static extern bool IsWindowVisible(nint h);
    [DllImport("user32.dll")] private static extern bool IsIconic(nint h);
    [DllImport("user32.dll")] private static extern nint GetForegroundWindow();
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(nint window, out int pid);
    [DllImport("user32.dll")] private static extern bool EnableWindow(nint h, bool enabled);
    [DllImport("user32.dll")] private static extern bool IsWindowEnabled(nint h);
    [DllImport("user32.dll")] private static extern nint SetThreadDpiAwarenessContext(nint dpi);
    [DllImport("user32.dll")] private static extern bool GetClientRect(nint h, out tagRECT rect);
    [DllImport("user32.dll")] private static extern bool ScreenToClient(nint h, ref tagPOINT point);
    [DllImport("user32.dll")] private static extern bool SetWindowPos(nint h, nint after, int x, int y, int width, int height, uint flags);
    [DllImport("user32.dll")] private static extern bool PostMessageW(nint h, uint msg, nint w, nint l);
}
