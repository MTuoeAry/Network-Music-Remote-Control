using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using Interop.UIAutomationClient;
using Element = Interop.UIAutomationClient.IUIAutomationElement;
using Song = Nmrc.Desktop.Players.NetEaseQueue.Song;

namespace Nmrc.Desktop.Players;

// 总是在 MTA 工作线程同步执行，避免跨线程复用 UIA 节点和 DPI 上下文。
// 只接受本机队列中已唯一匹配的曲目，不接受远端坐标、窗口、URI 或系统按键。
internal static class NetEaseQueueControl
{
    private static int _busy;

    // 最小化时渲染器可与主窗分离。FindRenderer 已核对唯一主窗与唯一渲染器同进程。
    internal static int? AvailablePid()
    {
        try
        {
            return NetEasePlayMode.FindRenderer() is { } renderer &&
                NetEaseSeek.Locate(renderer.Pid) is { } window &&
                NetEaseQueuePanel.Available(window) ? renderer.Pid : null;
        }
        catch (Exception ex) when (ex is InvalidOperationException or System.ComponentModel.Win32Exception
            or ArgumentException or UnauthorizedAccessException) { return null; }
    }

    internal static bool Play(Song[] songs, Song original, Song target, Func<bool> current, CancellationToken token) =>
        Play(songs, original, target, current, token, out _);

    // 这里只确认目标行高亮，调用方仍需核对播放器会话和真实进度。
    internal static bool Play(Song[] songs, Song original, Song target, Func<bool> current,
        CancellationToken token, out string activeRow, Action? afterClick = null)
    {
        activeRow = string.Empty;
        if (token.IsCancellationRequested || target.Id == original.Id ||
            !songs.Contains(original) || !songs.Contains(target)) return false;
        string? confirmed = null;
        try
        {
            if (!current()) return false;
            WithPanel(songs, token, queue =>
                confirmed = SelectAndRead(queue, target, current, afterClick, queue.CheckActive(original)));
            if (confirmed == null || token.IsCancellationRequested) return false;
            activeRow = confirmed;
            return true;
        }
        catch (Exception ex) when (ex is COMException or InvalidCastException or InvalidOperationException or
            ArgumentException or IOException or InvalidDataException or UnauthorizedAccessException or
            System.Text.Json.JsonException or KeyNotFoundException or FormatException or TimeoutException or
            OperationCanceledException or NotSupportedException or System.ComponentModel.Win32Exception)
        {
            return false;
        }
    }

    internal static string? SelectAndRead(NetEaseQueuePanel queue, Song target, Func<bool> current,
        Action? afterClick, (Element Row, Song Song)[]? rows = null)
    {
        var selected = queue.SelectSong(target, current, rows, afterClick);
        // 不重复点播。虚拟表格可能在第二次刷新时才显示新高亮。
        // 缩短单次刷新后，给慢启动的曲目保留重读机会。总时长仍由调用方限制。
        const int lastAttempt = 22;
        for (int i = 0; i <= lastAttempt; i++)
        {
            string? label = null;
            try
            {
                // 先读刚刚核实过的行。滚动或重绘后按完整可见段重新匹配。
                if (i < 2) label = selected.CurrentName;
                else label = queue.Rows().SingleOrDefault(r => r.Song == target).Row?.CurrentName;
            }
            catch (Exception ex) when (i < lastAttempt && ex is COMException or InvalidOperationException)
            {
                // CEF 刚重绘时，行可能已被回收或临时缺少时长。下次重新定位并完整核对。
                // Refresh 仍会检查原窗口、队列版本和取消状态，不会再次点击。
            }
            if (label != null && label.StartsWith("pause ", StringComparison.Ordinal) &&
                target.MatchesRow(label[6..]))
            {
                return label;
            }
            if (i < lastAttempt) queue.Refresh();
        }
        return null;
    }

    internal static void WithPanel(Song[] songs, CancellationToken token, Action<NetEaseQueuePanel> action)
    {
        token.ThrowIfCancellationRequested();
        if (Interlocked.Exchange(ref _busy, 1) != 0) throw new InvalidOperationException("播放队列正在操作");
        try { new NetEaseQueuePanel(songs, token).Run(action); }
        catch (InvalidOperationException ex)
        {
            var stage = ex.Message switch
            {
                "缺少播放栏" => "toolbar-unavailable",
                "未打开播放列表" => "panel-not-ready",
                "列表入口被遮挡" => "entry-occluded",
                "队列已变化" => "queue-changed",
                "窗口已变化" => "window-changed",
                _ => "validation-failed",
            };
            AppService.Log($"QueuePanel: {stage}");
            throw;
        }
        finally { Volatile.Write(ref _busy, 0); }
    }
}

// 本地探针与正式点播共用相同的窗口、滚动、定位、双击和清理逻辑。
internal sealed class NetEaseQueuePanel
{
    private readonly Song[] songs;
    private readonly NetEaseQueue.PanelGuard version;
    private CancellationToken cancellation;
    private const int RoleGraphic = 40, RoleButtonDropDown = 57;
    private readonly nint initialFront = GetForegroundWindow();
    private bool cleanup;
    private bool panelOpened;
    private readonly NetEaseSeek window;
    private readonly nint renderer;
    private readonly bool minimized;
    private readonly bool visible;
    private readonly CUIAutomation8 ui = new() { ConnectionTimeout = 800, TransactionTimeout = 1100 };
    private IUIAutomationElement7 root = null!;
    private IUIAutomationTreeWalker walker = null!;
    private Element button = null!;
    private Element panel = null!;

    internal bool Minimized => IsIconic(window.Host);
    internal bool Visible => IsWindowVisible(window.Host);

    // 后台滚动在按下到释放之间会临时禁用渲染控件。此时并发的分页读取应等它恢复后
    // 再判断真实可用性，避免把一次短暂保护广播成只读状态，导致手机撤销预定位。
    private static readonly object InputGate = new();

    internal static bool Available(NetEaseSeek target)
    {
        lock (InputGate)
        {
            var front = GetForegroundWindow();
            return IsWindowEnabled(target.Host) && IsWindowEnabled(target.Browser) && IsWindowEnabled(target.Widget) &&
                GetWindowThreadProcessId(front, out int pid) != 0 &&
                AcceptFocus(front, pid, target.Host, target.Pid, IsWindowVisible(front), IsWindowEnabled(front), IsIconic(front));
        }
    }

    // 仅接受主窗口自己或其他应用的正常前台窗口。网易云自己的对话框不能视作主窗口。
    internal static bool AcceptFocus(nint front, int pid, nint host, int owner, bool visible, bool enabled, bool iconic) =>
        front != 0 && pid != 0 && visible && enabled && !iconic &&
        (pid == owner ? front == host : front != host);

    internal NetEaseQueuePanel(Song[] songs, CancellationToken token)
    {
        this.songs = songs;
        version = new(songs);
        cancellation = token;
        var found = NetEasePlayMode.FindRenderer() ?? throw new InvalidOperationException("找不到唯一渲染窗口");
        renderer = found.Window;
        window = NetEaseSeek.Locate(found.Pid) ?? throw new InvalidOperationException("窗口结构或播放器版本不受支持");
        minimized = IsIconic(window.Host);
        visible = IsWindowVisible(window.Host);
        Check(Available(window), "主窗口有弹窗或暂时不可用");
    }

    private static void Check(bool ok, string reason)
    {
        if (!ok) throw new InvalidOperationException(reason);
    }

    private bool SameWindow() => Minimized == minimized && Visible == visible && window.Attached(renderer) &&
        IsWindowEnabled(window.Host) && IsWindowEnabled(window.Browser);

    private void Guard()
    {
        Check(SameWindow(), "窗口已变化");
        if (cleanup) return;
        cancellation.ThrowIfCancellationRequested();
        Check(version.Matches(), "队列已变化");
    }

    internal void Run(Action<NetEaseQueuePanel> action)
    {
        cancellation.ThrowIfCancellationRequested();
        nint dpi = SetThreadDpiAwarenessContext(-4);
        Check(dpi != 0, "无法使用物理坐标");
        bool sized = false;
        try
        {
            if (!GetClientRect(window.Widget, out var box)) throw new InvalidOperationException("缺少绘图区域");
            if (minimized && box.right == 0 && box.bottom == 0)
            {
                if (!window.Surface(out var surface) || !GetClientRect(renderer, out var size) ||
                    !window.FitsRenderer(renderer, size, surface) ||
                    NetEaseSeek.Locate(window.Pid) != window || !IsIconic(window.Host))
                    throw new InvalidOperationException("绘图尺寸不一致");
                cancellation.ThrowIfCancellationRequested();
                sized = SetWindowPos(window.Widget, 0, 0, 0, surface.right, surface.bottom, 0x216);
                Check(sized, "无法恢复内部渲染");
                Wait(100);
            }
            Guard();
            OpenQueue();
            action(this);
        }
        finally
        {
            // 授权撤销、队列变化或请求超时后也必须清理；此路径不得再选择歌曲。
            cleanup = true;
            try
            {
                if (panelOpened && SameWindow()) CloseQueue();
            }
            finally
            {
                try
                {
                    if (sized && Minimized && NetEaseSeek.Locate(window.Pid) == window &&
                        GetClientRect(window.Browser, out var parent) && parent.right == 0 && parent.bottom == 0)
                        Check(SetWindowPos(window.Widget, 0, 0, 0, 0, 0, 0x216), "未恢复绘图区域");
                }
                finally { SetThreadDpiAwarenessContext(dpi); }
            }
        }
    }

    internal (Element Row, Song Song)[] CheckActive(Song original, bool pausedOnly = false)
    {
        string label = Locate(original, null, out var rows).CurrentName;
        Check((label.StartsWith("play ", StringComparison.Ordinal) && original.MatchesRow(label[5..])) ||
            (!pausedOnly && label.StartsWith("pause ", StringComparison.Ordinal) && original.MatchesRow(label[6..])),
            "队列高亮与原曲不符");
        return rows;
    }

    // 预定位只能滚动。同向翻页可以接着加载，点歌到达后让出面板。
    internal void Preview(QueueScroll scroll)
    {
        if ((uint)scroll.Start.Index >= songs.Length) return;
        try { Locate(songs[scroll.Start.Index], null, out _, scroll); }
        catch (OperationCanceledException) when (!cancellation.IsCancellationRequested && scroll.Superseded()) { }
    }

    internal string? PlayPrepared(Song[] expected, Song target, Func<bool> current, CancellationToken token,
        Action afterClick)
    {
        cancellation.ThrowIfCancellationRequested();
        cancellation = token;
        Guard();
        // 重新读文件后 Artists 数组实例不同。只使用原面板对应的本地曲目，不复用缓存行或坐标。
        if (!NetEaseQueue.Same(songs, expected) || songs[target.Order].Id != target.Id ||
            initialFront != GetForegroundWindow() || !current()) return null;
        return NetEaseQueueControl.SelectAndRead(this, songs[target.Order], current, afterClick);
    }

    private Element? Find(string name, int property = 30005) => root.FindFirstWithOptions(
        TreeScope.TreeScope_Descendants, ui.CreatePropertyCondition(property, name),
        TreeTraversalOptions.TreeTraversalOptions_LastToFirstOrder, root);

    private IEnumerable<Element> Children(Element parent)
    {
        for (var e = walker.GetFirstChildElement(parent); e != null; e = walker.GetNextSiblingElement(e))
            yield return e;
    }

    private static IUIAutomationLegacyIAccessiblePattern Legacy(Element node) =>
        node.GetCurrentPattern(10018) as IUIAutomationLegacyIAccessiblePattern
            ?? throw new InvalidOperationException("控件不具备可访问接口");

    private static IAccessible Accessible(Element node) =>
        Legacy(node).GetIAccessible() ?? throw new InvalidOperationException("控件不可访问");

    // 3.1.46 将队列作为文档最后一个对话框。只读该分支，避免每次遍历整个歌单。
    private Element? QueueHeading()
    {
        var overlay = walker.GetLastChildElement(root);
        if (overlay?.CurrentControlType != 50025) return null;
        var title = walker.GetFirstChildElement(overlay);
        return title?.CurrentName == "播放列表" ? title : null;
    }

    // 仅轮询可读控件。不得在循环内打开列表、派发歌曲或补点。
    internal static T? WaitForControl<T>(Func<T?> read, Action<int> prepare, Action<int> wait,
        Action guard, int retries, int delay) where T : class
    {
        for (int i = 0; ; i++)
        {
            guard();
            var control = read();
            if (control != null || i >= retries) return control;
            prepare(i);
            wait(delay);
        }
    }

    private void OpenQueue()
    {
        walker = ui.ControlViewWalker;
        Element? ReadPlay()
        {
            try
            {
                root = ui.ElementFromHandle(renderer) as IUIAutomationElement7
                    ?? throw new InvalidOperationException("无法读取播放窗口");
                return Find("btn_pc_minibar_play", 30011);
            }
            catch (COMException) { return null; }
        }
        var play = WaitForControl(ReadPlay, attempt =>
        {
            if (attempt % 4 != 0) return;
            try { NetEasePlayMode.PrimeRenderer(ui, renderer, window.Pid); }
            catch (COMException) { /* 下一轮重新取根节点。 */ }
        }, Wait, Guard, 10, 120) ?? throw new InvalidOperationException("缺少播放栏");
        var sibling = walker.GetNextSiblingElement(play) ?? throw new InvalidOperationException("播放栏结构变化");
        button = walker.GetNextSiblingElement(sibling) ?? throw new InvalidOperationException("缺少列表入口");
        Check(button.CurrentName == "playlist" && button.CurrentControlType == 50011, "列表入口不匹配");
        if (QueueHeading() == null && WaitForHit(button, "playlist"))
        {
            var p = Legacy(button);
            var a = p.GetIAccessible() ?? throw new InvalidOperationException("列表入口不可访问");
            Guard();
            Check(a.get_accName(p.CurrentChildId) == "playlist", "列表入口已变化");
            cancellation.ThrowIfCancellationRequested();
            panelOpened = true;
            a.accDoDefaultAction(p.CurrentChildId);
            // 滑入期间等待首帧。标题和封面的实际命中仍需独立检查。
            Wait(110);
        }
        else Check(QueueHeading() != null || Find("播放列表") != null, "列表入口被遮挡");
        // 用户自己展开的列表保留，只有本次打开的面板需要收起。
        Refresh();
        var heading = WaitForControl(QueueHeading, _ => Prime(root), Wait, Guard, 10, 90);
        heading ??= Find("播放列表");
        panel = walker.GetParentElement(heading ?? throw new InvalidOperationException("未打开播放列表"))
            ?? throw new InvalidOperationException("未定位播放列表面板");
        Check(Children(panel).ElementAt(1).CurrentName == songs.Length.ToString(), "列表数量不一致");
    }

    // 移出悬停行，避免时长被操作按钮替换。仅投递给播放栏，不移动系统光标。
    internal void Refresh()
    {
        Guard();
        var p = Point(button);
        Check(SameWindow() && PostMessageW(window.Widget, 0x200, 0, p), "刷新队列失败");
        Wait(25);
        Check(SameWindow() && PostMessageW(window.Widget, 0x2a3, 0, 0), "刷新队列失败");
        // 展开的窗口自行刷新。额外做两次跨进程命中查询可能阻塞主窗口。
        if (minimized || !visible)
        {
            Prime(button);
            Prime(root);
        }
        Wait(45);
    }

    private void Wait(int milliseconds)
    {
        if (cleanup) Thread.Sleep(milliseconds);
        else if (cancellation.WaitHandle.WaitOne(milliseconds)) cancellation.ThrowIfCancellationRequested();
    }

    private static void Prime(Element node)
    {
        var a = Accessible(node);
        a.accLocation(out int x, out int y, out int w, out int h, 0);
        _ = a.accHitTest(x + w / 2, y + h / 2);
    }

    private bool WaitForHit(Element node, string name)
    {
        for (int i = 0; i < 6; i++)
        {
            if (Hit(node, name)) return true;
            Wait(35);
        }
        return false;
    }

    // 从网易云自身的文档核对命中对象，其他程序覆盖窗口不影响验证。
    private bool Hit(Element node, string name)
    {
        // 面板动画期间命中缓存可能仍指向已释放的节点。这一次不能以此为依据派发点击。
        try { return CheckHit(node, name); }
        catch (COMException) { return false; }
    }

    private bool CheckHit(Element node, string name)
    {
        var b = node.CurrentBoundingRectangle;
        var hit = Accessible(root).accHitTest((b.left + b.right) / 2, (b.top + b.bottom) / 2) as IAccessible;
        for (int i = 0; i < 4 && hit != null; i++, hit = hit.accParent as IAccessible)
        {
            hit.accLocation(out int x, out int y, out int w, out int h, 0);
            if (x == b.left && y == b.top && w == b.right - b.left && h == b.bottom - b.top &&
                (hit.get_accName(0) ?? "") == name &&
                hit.get_accRole(0) is int role && role == (name == "playlist" ? RoleButtonDropDown : RoleGraphic)) return true;
        }
        return false;
    }

    internal (Element Row, Song Song)[] Rows()
    {
        Guard();
        var table = walker.GetFirstChildElement(walker.GetLastChildElement(panel))
            ?? throw new InvalidOperationException("队列表格不可用");
        Check(table.CurrentControlType == 50036 && table.CurrentName == "grid", "队列结构变化");
        var rows = Children(table).ToArray();
        var labels = rows.Select(row =>
        {
            string label = row.CurrentName ?? throw new InvalidOperationException("队列行不可读");
            if (label.StartsWith("pause ", StringComparison.Ordinal)) label = label[6..];
            else if (label.StartsWith("play ", StringComparison.Ordinal)) label = label[5..];
            return label;
        }).ToArray();
        int start = NetEaseQueue.FindRows(songs, labels) ?? throw new InvalidOperationException("曲目与队列顺序不一致");
        return rows.Select((row, i) => (row, songs[start + i])).ToArray();
    }

    internal void Scroll(Element row)
    {
        Guard();
        if (row.GetCurrentPattern(10017) is not IUIAutomationScrollItemPattern scroll)
            throw new InvalidOperationException("目标行不支持滚动");
        scroll.ScrollIntoView();
        Wait(70);
        Refresh();
    }

    // 3.1.46 的虚拟列表按需扩展。滚动条只用于粗定位，决不从比例直接决定点哪首歌。
    internal static int? ScrollOffset(int index, int pitch, int height, int viewport)
    {
        if (index is < 0 or >= 10000 || pitch is < 24 or > 240 ||
            viewport is < 120 or > 30000 || height <= viewport) return null;
        return Math.Clamp((int)Math.Round((index + .5) * pitch * viewport / height), 4, viewport - 4);
    }

    internal static int ScrollTarget(int index, int through, int pitch, int height)
    {
        // 只在下一段尚未加载时触发提前加载，表格已足够长就按手机实际位置对齐。
        return through > index && through * pitch >= height ? through : index;
    }

    // 最后一行可能只加载了上边缘。高度增长后，允许再对齐一次真正的列表底部。
    internal static bool NeedsExpansion(int index, int count, int pitch, int height) =>
        (index == count - 1 ? count : index) * pitch >= height;

    // 已经滚到手机所在的一屏时先重新匹配，避免继续滚出一百多行后又要回头。
    internal static bool NearLanding(int index, int pitch, int previousHeight, int viewport) =>
        Math.Abs(index * pitch - previousHeight) <= viewport;

    private bool JumpToRegion(int index, (Element Row, Song Song)[] rows, QueueScroll? preview)
    {
        // 仅支持已核实过的列表结构。轨道与窗口边框相邻，必须用 MSAA 重新命中空白容器。
        var view = walker.GetLastChildElement(panel);
        if (view?.CurrentControlType != 50026 || walker.GetFirstChildElement(view) is not { } grid ||
            grid.CurrentName != "grid" || grid.CurrentControlType != 50036) return false;
        // 滚动会改变内层内容的纵坐标，用静止的外层视口确定轨道上下界。
        var frame = ui.RawViewWalker.GetParentElement(view);
        if (frame?.CurrentControlType != 50026) return false;
        var viewport = frame.CurrentBoundingRectangle;
        Accessible(view).accLocation(out int left, out _, out int width, out int height, 0);
        var area = panel.CurrentBoundingRectangle;
        if (viewport.left != left || viewport.right != area.right || viewport.bottom - viewport.top != height)
            return false;
        var bounds = new tagRECT { left = left, top = viewport.top, right = left + width, bottom = viewport.bottom };
        int gap = area.right - bounds.right;
        if (gap is < 10 or > 32 || bounds.left != area.left || bounds.top <= area.top ||
            bounds.bottom > area.bottom || bounds.right <= bounds.left) return false;
        int? previous = null, pitch = null;
        foreach (var row in rows)
        {
            var r = row.Row.CurrentBoundingRectangle;
            if (r.top < bounds.top || r.bottom > bounds.bottom || r.bottom <= r.top) { previous = null; continue; }
            if (previous is int top) { pitch = r.top - top; break; }
            previous = r.top;
        }
        var table = grid.CurrentBoundingRectangle;
        if (pitch == null) return false;
        int requested = index;
        // 预读可能已把电脑滚到手机前面。只要手机仍在连续向下翻，就允许接着加载。
        bool forward = preview is { } move && (move.Start.Advancing || index > rows[^1].Song.Order);
        int? Limit() => forward ? preview?.ForwardLimit(songs.Length, Environment.TickCount64) : null;
        if (Limit() is int through)
            index = ScrollTarget(index, through, pitch.Value, table.bottom - table.top);
        if (ScrollOffset(index, pitch.Value, table.bottom - table.top,
            bounds.bottom - bounds.top) is not int offset) return false;

        int x = bounds.right + (int)Math.Round(gap * .35), y = bounds.top + offset;
        var document = Accessible(root);
        bool OnTrack()
        {
            if (document.accHitTest(x, y) is not IAccessible target ||
                target.get_accRole(0) is not 20 || !string.IsNullOrEmpty(target.get_accName(0))) return false;
            target.accLocation(out int l, out int t, out int width, out int height, 0);
            return l == bounds.left && t == bounds.top && l + width == area.right && t + height == bounds.bottom;
        }
        // 首次打开列表时轨道可能仍在移动。只在滚动预览时多给一次实测命中的机会。
        for (int retry = 0; !OnTrack(); retry++)
        {
            if (retry >= (forward ? 2 : 1)) return false;
            if (preview?.Superseded() == true && Limit() == null) return false;
            Wait(60);
        }
        var point = new tagPOINT { x = x, y = y };
        if (!ScreenToClient(window.Widget, ref point) || !GetClientRect(window.Widget, out var box) ||
            point.x <= 0 || point.x >= box.right || point.y <= 0 || point.y >= box.bottom) return false;
        uint thread = GetWindowThreadProcessId(initialFront, out int owner);
        if (thread == 0 || !OnTrack()) return false;

        // 连续翻页只允许共用滚动条底部。反向、暂停或已有足够内容就停止预读。
        // 连续两次操作间必须看到表格增长和命中校验，选歌时仍需整段重新匹配。
        bool CanContinue()
        {
            if (offset == height - 4 && Limit() is int limit &&
                (limit == songs.Length - 1 || limit * pitch.Value >= table.bottom - table.top))
            {
                index = limit;
                return true;
            }
            return index == requested && preview?.Superseded() != true;
        }
        for (int i = 0; ; i++)
        {
            if (!CanContinue())
            {
                if (i == 0) return false;
                break;
            }
            Click((point.y << 16) | point.x, initialFront, thread, owner, ActionKind.Scroll);
            if (i >= 4 || offset != height - 4 ||
                !NeedsExpansion(index, songs.Length, pitch.Value, table.bottom - table.top)) break;
            int lastHeight = table.bottom - table.top;
            for (int poll = 0; poll < 10; poll++)
            {
                Wait(35);
                if (!CanContinue()) break;
                table = grid.CurrentBoundingRectangle;
                if (table.bottom - table.top > lastHeight) break;
            }
            if (table.bottom - table.top <= lastHeight ||
                !NeedsExpansion(index, songs.Length, pitch.Value, table.bottom - table.top)) break;
            if (preview?.Latest() is { } latest && latest.Index != songs.Length - 1 &&
                NearLanding(latest.Index, pitch.Value, lastHeight, height)) break;
            if (!OnTrack()) break;
            var updated = new tagPOINT { x = x, y = y };
            if (!ScreenToClient(window.Widget, ref updated) || updated.x != point.x || updated.y != point.y) break;
        }
        Wait(140);
        Refresh();
        return true;
    }

    // 标题栏高度随显示缩放变化。按滚动区域的静止外框检查整行，不能用固定像素推算。
    internal static bool FullyVisible(tagRECT panel, tagRECT viewport, tagRECT row) =>
        viewport.top > panel.top && viewport.bottom <= panel.bottom &&
        viewport.left >= panel.left && viewport.right <= panel.right && viewport.right > viewport.left &&
        row.top >= viewport.top && row.bottom <= viewport.bottom && row.bottom > row.top;

    // CEF 会把露出一点的行也当成已滚入视口。借相邻行多滚一行，随后仍重新按目标整段核对。
    internal static int ScrollAnchor(int index, int first, int last, tagRECT viewport, tagRECT row)
    {
        if (row.bottom > row.top)
        {
            if (row.bottom > viewport.bottom && index < last) return index + 1;
            if (row.top < viewport.top && index > first) return index - 1;
        }
        return index;
    }

    private tagRECT Viewport()
    {
        var view = walker.GetLastChildElement(panel);
        if (view?.CurrentControlType != 50026) return default;
        var frame = ui.RawViewWalker.GetParentElement(view);
        return frame?.CurrentControlType == 50026 ? frame.CurrentBoundingRectangle : default;
    }

    internal Element Locate(Song song) => Locate(song, null, out _);

    // 同屏时复用本轮已经逐行核对的顺序。滚动或遇到失效控件后重新定位。
    private Element Locate(Song song, (Element Row, Song Song)[]? initial, out (Element Row, Song Song)[] rows,
        QueueScroll? preview = null)
    {
        int failures = 0;
        int lastJump = -1;
        bool triedCover = false;
        for (int step = 0; step < 20;)
        {
            try
            {
                if (preview?.Superseded() == true) throw new OperationCanceledException();
                rows = initial ?? Rows();
                initial = null;
                var match = rows.MinBy(x => Math.Abs(x.Song.Order - song.Order));
                var b = match.Row.CurrentBoundingRectangle;
                var area = panel.CurrentBoundingRectangle;
                var viewport = match.Song == song ? Viewport() : default;
                if (match.Song == song && FullyVisible(area, viewport, b))
                    return match.Row;
                // 每次跳转后都重新匹配整段。没有进展或无法验证轨道时，回到逐屏滚动。
                // 末行已经存在时先让封面滚入视口。若依然裁切，再按实际列表高度对齐一次。
                bool alignEnd = song.Order == songs.Length - 1 && (match.Song != song || triedCover);
                if ((Math.Abs(match.Song.Order - song.Order) > 8 || alignEnd) &&
                    lastJump != match.Song.Order &&
                    JumpToRegion(song.Order, rows, preview))
                    lastJump = match.Song.Order;
                else
                {
                    var anchor = match;
                    if (match.Song == song && viewport.bottom > viewport.top)
                    {
                        int first = rows[0].Song.Order;
                        anchor = rows[ScrollAnchor(song.Order, first, rows[^1].Song.Order, viewport, b) - first];
                    }
                    if (anchor.Song == song) triedCover = true;
                    var cover = anchor.Song == song ? walker.GetFirstChildElement(match.Row) : null;
                    if (preview?.Superseded() == true) throw new OperationCanceledException();
                    Scroll(cover?.CurrentControlType == 50006 ? cover : anchor.Row);
                }
                step++;
                failures = 0;
            }
            catch (Exception ex) when (failures < 5 && ex is COMException or InvalidOperationException)
            {
                failures++;
                Refresh();
            }
        }
        throw new InvalidOperationException("目标行未完整显示");
    }

    private int Point(Element node)
    {
        var b = node.CurrentBoundingRectangle;
        var p = new tagPOINT { x = (b.left + b.right) / 2, y = (b.top + b.bottom) / 2 };
        Check(ScreenToClient(window.Widget, ref p) && GetClientRect(window.Widget, out var box) &&
            p.x > 0 && p.x < box.right && p.y > 0 && p.y < box.bottom, "控件不在绘图区域");
        return (p.y << 16) | p.x;
    }

    internal Element SelectSong(Song to, Func<bool> current, (Element Row, Song Song)[]? rows = null,
        Action? afterClick = null)
    {
        var row = Locate(to, rows, out _);
        var cover = walker.GetFirstChildElement(row) ?? throw new InvalidOperationException("目标行缺少封面");
        var b = cover.CurrentBoundingRectangle;
        var area = panel.CurrentBoundingRectangle;
        Check(cover.CurrentControlType == 50006 && cover.CurrentName == "" && b.left >= area.left &&
            b.right <= area.right && b.top >= area.top && b.bottom <= area.bottom &&
            b.right - b.left is >= 22 and <= 180 && Math.Abs(b.right - b.left - (b.bottom - b.top)) <= 1,
            "封面区域未确认");
        int point = Point(cover);
        Guard();
        Check(current() &&
            to.MatchesRow(row.CurrentName) && Point(cover) == point, "当前歌曲或目标行已变化");
        var front = GetForegroundWindow();
        uint thread = GetWindowThreadProcessId(front, out int owner);
        Check(thread != 0 && Available(window), "前台或控件不可用");
        cancellation.ThrowIfCancellationRequested();
        Check(WaitForHit(cover, ""), "目标封面被遮挡");
        Guard();
        Check(front == initialFront && current() && to.MatchesRow(row.CurrentName) &&
            Point(cover) == point && GetForegroundWindow() == front,
            "目标位置或前台已变化");
        Click(point, front, thread, owner, ActionKind.Song);
        afterClick?.Invoke();
        Refresh();
        return row;
    }

    // 展开队列时全屏透明遮罩挡住进度条，先验证遮罩并单击列表按钮所在位置。
    private void CloseQueue()
    {
        Guard();
        var document = Accessible(root);
        var b = button.CurrentBoundingRectangle;
        int x = (b.left + b.right) / 2, y = (b.top + b.bottom) / 2;
        // 优先用一次命中确认遮罩。动画期间可能得到过期节点，再区分已关闭或仍被覆盖。
        IAccessible? Shade()
        {
            try
            {
                if (document.accHitTest(x, y) is IAccessible hit && hit.accParent is IAccessible parent &&
                    parent.get_accDefaultAction(0) == "click" && string.IsNullOrEmpty(parent.get_accName(0)))
                    return parent;
            }
            catch (COMException) { }
            return null;
        }
        var shade = Shade();
        if (shade == null)
        {
            Wait(40);
            if (Hit(button, "playlist")) return;
            shade = Shade() ?? throw new InvalidOperationException("无法确认队列遮罩");
        }
        shade.accLocation(out int l, out int t, out int w, out int h, 0);
        var r = root.CurrentBoundingRectangle;
        Check(Math.Abs(r.left - l) <= 3 && Math.Abs(r.top - t) <= 3 &&
            Math.Abs(r.right - l - w) <= 3 && Math.Abs(r.bottom - t - h) <= 3 &&
            button.CurrentName == "playlist", "遮罩位置变化");
        var front = GetForegroundWindow();
        uint thread = GetWindowThreadProcessId(front, out int owner);
        Check(thread != 0 && Available(window), "前台或控件不可用");
        Click(Point(button), front, thread, owner, ActionKind.Close);
        // 遮罩点击后，实际命中播放列表按钮即可确认已关闭。慢动画仍有原有的重试时间。
        if (Hit(button, "playlist")) return;
        Refresh();
        for (int retry = 0; retry < 8; retry++)
        {
            if (Hit(button, "playlist")) return;
            Wait(65);
        }
        Check(Find("播放列表") == null, "队列未关闭");
    }

    private enum ActionKind { Song, Scroll, Close }

    private void Click(int point, nint front, uint thread, int owner, ActionKind action)
    {
        Guard();
        lock (InputGate) PostClick(point, front, thread, owner, action);
    }

    private void PostClick(int point, nint front, uint thread, int owner, ActionKind action)
    {
        Check((action == ActionKind.Close) == cleanup, "非法点播状态");
        bool twice = action == ActionKind.Song;
        // 仅滚动条的单次消息带 Shift 修饰，系统键盘状态保持原样。
        int modifier = action == ActionKind.Scroll ? 4 : 0;
        bool guarded = front != window.Host;
        Check(GetForegroundWindow() == front && Available(window) &&
            GetWindowThreadProcessId(front, out int pidAtPress) == thread && pidAtPress == owner, "前台或目标已变化");
        // 主窗已在前台时不禁用控件。被遮挡或隐藏时，只保护当前渲染子窗口。
        if (guarded) Check(!EnableWindow(window.Widget, false), "目标已禁用");
        try
        {
            // 前台连续投递同一组按下和释放，避免两次按下之间被渲染阻塞拆成单击。
            foreach (uint msg in twice ? new uint[] { 0x201, 0x203 } : new uint[] { 0x201 })
            {
                if (!cleanup) cancellation.ThrowIfCancellationRequested();
                Check(SameWindow() && IsWindowEnabled(window.Widget) != guarded && GetForegroundWindow() == front &&
                    PostMessageW(window.Widget, msg, 1 | modifier, point), "派发失败");
                try
                {
                    if (guarded) window.WaitForPress(renderer, front, thread, owner);
                }
                finally
                {
                    Check(window.Attached(renderer) && PostMessageW(window.Widget, 0x202, modifier, point), "释放按键失败");
                }
                if (guarded) Thread.Sleep(36);
            }
            if (!guarded) Thread.Sleep(40);
        }
        finally
        {
            if (guarded && GetWindowThreadProcessId(window.Widget, out int pid) != 0 && pid == window.Pid &&
                NetEasePlayMode.Class(window.Widget) == "Chrome_WidgetWin_0") EnableWindow(window.Widget, true);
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
