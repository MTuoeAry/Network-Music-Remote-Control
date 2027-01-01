using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Interop.UIAutomationClient;

namespace Nmrc.Desktop.Players;

// 3.1.45 的四种模式互斥。只操作该会话播放栏的已知按钮，不发媒体键、不移动光标。
internal sealed class NetEasePlayMode
{
    internal enum Mode { Single, Shuffle, Order, List }
    internal readonly record struct Reading(nint Window, int Pid, Mode Value);

    internal static Mode? Parse(string? name) => name switch
    {
        "singleloop" => Mode.Single,
        "shuffle" => Mode.Shuffle,
        "order" => Mode.Order,
        "loop" => Mode.List,
        _ => null,
    };

    internal static Mode Next(Mode mode) => mode switch
    {
        Mode.Single => Mode.Shuffle,
        Mode.Shuffle => Mode.Order,
        Mode.Order => Mode.List,
        Mode.List => Mode.Single,
        _ => throw new ArgumentOutOfRangeException(nameof(mode)),
    };

    internal static Mode Target(Mode current, ControlCommand command) => command switch
    {
        ControlCommand.SetRepeatOff => Mode.Order,
        ControlCommand.SetRepeatTrack => Mode.Single,
        ControlCommand.SetRepeatList => Mode.List,
        ControlCommand.SetShuffleOn => Mode.Shuffle,
        ControlCommand.SetShuffleOff => current == Mode.Shuffle ? Mode.Order : current,
        _ => throw new ArgumentOutOfRangeException(nameof(command)),
    };

    private const int AutomationIdProperty = 30011;
    private const int ButtonControlType = 50000;
    private const int LegacyAccessiblePattern = 10018;
    private readonly object _gate = new();
    private Task _refresh = Task.CompletedTask;
    private bool _changing;
    private long _generation = -1;
    private long _sampled;
    private Reading? _last;
    private readonly NetEaseProgress _progress = new();
    private NetEaseProgress.Source? _source;
    private NetEaseProgress.Sample? _sample;
    private NetEaseProgress.Sample? _queueCandidate;
    private long _progressAt;
    private string? _progressIssue;
    private long _probeAt;
    private long? _queueSentAt;
    private bool _readingQueue;
    private bool _canSeek;

    internal readonly record struct State(Mode? Mode, NetEaseProgress.Sample? Progress,
        bool CanSeek, NetEaseProgress.Sample? QueueCandidate);

    // 诊断：最近一次后台采样未产出进度的原因（不参与判定）。
    internal string? ProgressIssue { get { lock (_gate) return _progressIssue; } }

    // UIA 可能阻塞。定期在 MTA 后台读取，不让每 300ms 的快照、切歌、音量等待它。
    internal State Snapshot(long generation, NetEaseProgress.Source? source)
    {
        lock (_gate)
        {
            RequestRefresh(generation, source);
            return Cached(generation, source);
        }
    }

    // 只有点歌确认会等待本次 UIA 实测，避免再隔一轮轮询才取回结果。等待时不持锁。
    internal async Task<State> QueueSnapshotAsync(long generation, NetEaseProgress.Source source, CancellationToken token)
    {
        Task pending;
        lock (_gate) pending = RequestRefresh(generation, source);
        await pending.WaitAsync(token).ConfigureAwait(false);
        lock (_gate) return Cached(generation, source);
    }

    // 两个入口共用同一项后台读取。以下方法在 _gate 内调用。
    private Task RequestRefresh(long generation, NetEaseProgress.Source? source)
    {
        // 切换模式也会刷新 _sampled，不能因此推迟进度采样。
        long progressAge = Environment.TickCount64 - _progressAt;
        var sentAt = _queueSentAt;
        bool fast = sentAt.HasValue && Environment.TickCount64 - sentAt.Value < 5500;
        int interval = fast ? 55 : source?.Playing == true ? 800 : 1500;
        if ((!_changing || _readingQueue) && _refresh.IsCompleted && (_generation != generation || _source != source ||
            progressAge >= interval))
        {
            _refresh = Task.Run(() =>
            {
                var reading = Read();
                NetEaseProgress.Sample? sample = null, candidate = null;
                string? issue = null;
                if (reading != null && source is { } track && _toolbar is { } bar)
                {
                    sample = _progress.Read(track, bar.Window, bar.Walker, bar.Raw, bar.Play, sentAt);
                    candidate = _progress.Candidate;
                    if (sample is null) issue = _progress.LastIssue ?? "no-sample";
                }
                else
                {
                    issue = reading is null ? "no-toolbar" : source is null ? "no-source" : "no-bar";
                }
                lock (_gate)
                {
                    Store(generation, reading);
                    _source = source;
                    _sample = sample;
                    _queueCandidate = candidate;
                    _canSeek = _toolbar?.SeekTarget != null;
                    _progressAt = _sampled;
                    _progressIssue = issue;
                }
            });
        }
        return _refresh;
    }

    private State Cached(long generation, NetEaseProgress.Source? source)
    {
        long now = Environment.TickCount64;
        if (generation != _generation || now - _sampled >= 4000) return default;
        bool fresh = source == _source && now - _progressAt < 3500;
        return new(_last?.Value, fresh ? _sample : null, _canSeek, fresh ? _queueCandidate : null);
    }

    internal void FinishQueueRead()
    {
        lock (_gate) _queueSentAt = null;
    }

    private void Store(long generation, Reading? value)
    {
        _generation = generation;
        _last = value;
        _sampled = Environment.TickCount64;
    }

    // 定位和点击阶段与 UIA 进度采样互斥。等待高亮时可读进度，仍禁止跳转和模式写入。
    internal async Task<NetEaseDirect.Delivery?> PlayQueueAsync(NetEaseQueueSession.View view, NetEaseQueue.Song target,
        bool insert, Windows.Media.Control.GlobalSystemMediaTransportControlsSession session,
        Func<bool> current, CancellationToken token, QueuePreview<NetEaseQueuePanel> preview, Action dispatched)
    {
        Task refresh;
        lock (_gate)
        {
            if (_changing)
            {
                AppService.Log("QueuePlay: mode-busy");
                return null;
            }
            _changing = true;
            refresh = _refresh;
        }
        try
        {
            await refresh.WaitAsync(token).ConfigureAwait(false);
            void AfterDispatch()
            {
                // 直达和面板路径都必须丢弃旧歌进度，重新采集播放器实际读数。
                lock (_gate)
                {
                    _sample = null;
                    _queueCandidate = null;
                    _source = null;
                    _progressAt = 0;
                    _readingQueue = true;
                    _queueSentAt = Environment.TickCount64;
                }
                dispatched();
            }
            Mode? mode = null;
            if (!insert && Math.Abs(target.Order - view.Current.Order) == 1)
                mode = await Task.Run(() => Read()?.Value, token).ConfigureAwait(false);
            var controls = session.GetPlaybackInfo().Controls;
            var route = NetEaseDirect.Plan(view, target, insert, mode, controls.IsNextEnabled, controls.IsPreviousEnabled);
            if (route == null)
            {
                AppService.Log($"QueuePlay: no-route order={target.Order - view.Current.Order} next={controls.IsNextEnabled} prev={controls.IsPreviousEnabled}");
                return null;
            }
            // 在派发前选定唯一通道。送出后即使拒绝、超时或无法确认，也绝不再补一次点击。
            if (route == NetEaseDirect.Route.Panel)
            {
                var warm = await preview.UseAsync(view.Descriptor.Token, view.Current.Id,
                    panel => panel.PlayPrepared(view.Songs, target, current, token, AfterDispatch)).ConfigureAwait(false);
                if (warm.Attempted)
                {
                    if (warm.Row == null || token.IsCancellationRequested)
                    {
                        AppService.Log($"QueuePlay: warm-row-missing cancelled={token.IsCancellationRequested}");
                        return null;
                    }
                    return new NetEaseDirect.Delivery(NetEaseDirect.Route.Panel, warm.Row);
                }
                var dispatchedPanel = await Task.Run(() =>
                    NetEaseQueueControl.Play(view.Songs, view.Current, target, current, token, out var row, AfterDispatch)
                        ? new NetEaseDirect.Delivery(NetEaseDirect.Route.Panel, row) : null, token).ConfigureAwait(false);
                if (dispatchedPanel == null) AppService.Log("QueuePlay: panel-dispatch-failed");
                return dispatchedPanel;
            }
            await preview.StopAsync().ConfigureAwait(false);
            if (!await NetEaseDirect.SendAsync(route.Value, session, view.Songs, target, current, token)
                .ConfigureAwait(false))
            {
                AppService.Log($"QueuePlay: direct-send-failed route={route.Value}");
                return null;
            }
            AfterDispatch();
            return new NetEaseDirect.Delivery(route.Value);
        }
        finally
        {
            lock (_gate)
            {
                _changing = false;
                _readingQueue = false;
            }
        }
    }

    internal async Task<bool> SeekAsync(NetEaseProgress.Source source, int seconds, string tokenId,
        Func<bool> current, CancellationToken token)
    {
        Task refresh;
        lock (_gate)
        {
            if (_changing || !_canSeek || _source != source || _sample?.Token != tokenId ||
                Environment.TickCount64 - _progressAt >= 3500) return false;
            _changing = true;
            refresh = _refresh;
        }
        try
        {
            await refresh.WaitAsync(token).ConfigureAwait(false);
            return await Task.Run(() =>
            {
                NetEaseProgress.Sample? Measure()
                {
                    if (token.IsCancellationRequested || Read() == null || _toolbar is not { } t) return null;
                    var sample = _progress.Read(source, t.Window, t.Walker, t.Raw, t.Play);
                    return sample?.Token == tokenId ? sample : null;
                }

                if (Read() == null || token.WaitHandle.WaitOne(125) || Measure() is not { } before ||
                    _toolbar is not { SeekTarget: { } target } bar || !current() ||
                    seconds < 0 || seconds >= before.Duration) return false;
                if (Math.Abs(seconds - before.Position) <= 0.35) return true;
                var clock = Stopwatch.StartNew();
                bool dispatched = target.Drag(bar.Window, bar.Root,
                    () => NetEaseProgress.FindLine(source, bar.Walker, bar.Raw, bar.Play),
                    seconds, before.Duration, current, token);
                if (!dispatched) return false;

                // 拖动中的预览和自然播放都不算执行成功。等待释放后同曲连续两次读回。
                int matches = 0;
                while (clock.ElapsedMilliseconds < 2900 && !token.WaitHandle.WaitOne(140))
                {
                    if (Measure() is not { } after || !NetEaseProgress.Confirmed(before, after,
                        seconds, source.Playing, clock.Elapsed.TotalSeconds))
                    {
                        matches = 0;
                        continue;
                    }
                    if (++matches < 2) continue;
                    if (!current()) return false;
                    lock (_gate)
                    {
                        _sampled = Environment.TickCount64;
                        _sample = after;
                        _progressAt = _sampled;
                    }
                    return true;
                }
                return false;
            }, token).ConfigureAwait(false);
        }
        finally
        {
            lock (_gate) _changing = false;
        }
    }

    internal async Task<bool> SetAsync(ControlCommand command, long generation,
        Func<bool> stillCurrent, CancellationToken token)
    {
        Task refresh;
        Reading baseline;
        lock (_gate)
        {
            if (_changing || generation != _generation || _last is not { } known ||
                Environment.TickCount64 - _sampled >= 4000) return false;
            baseline = known;
            _changing = true;
            refresh = _refresh;
        }
        try
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(token);
            timeout.CancelAfter(3700);
            await refresh.WaitAsync(timeout.Token).ConfigureAwait(false);
            var result = await Task.Run(() => Change(baseline, command, stillCurrent, timeout.Token),
                timeout.Token).ConfigureAwait(false);
            lock (_gate) Store(generation, result);
            return result.HasValue && stillCurrent();
        }
        catch (OperationCanceledException) { return false; }
        finally { lock (_gate) _changing = false; }
    }

    private Reading? Change(Reading baseline, ControlCommand command, Func<bool> current, CancellationToken token)
    {
        Mode target = Target(baseline.Value, command);
        var state = Read();
        if (state != baseline || token.WaitHandle.WaitOne(125)) return null;
        for (int i = 0; i < 3 && state is { } before && before.Value != target; i++)
        {
            if (Read(before, () => !token.IsCancellationRequested && current()) != before)
                return null;
            do
            {
                if (token.WaitHandle.WaitOne(90) || !current()) return null;
                state = Read();
            } while (state == null || state == before);
            if (state != (before with { Value = Next(before.Value) })) return null;
        }
        return state?.Value == target ? state : null;
    }

    private sealed record Toolbar(nint Window, int Pid, IUIAutomationTreeWalker Walker, IUIAutomationTreeWalker Raw, IUIAutomationElement Play, IUIAutomationElement Root, NetEaseSeek? SeekTarget);

    // 轮询与指令在 MTA 串行执行。只复用当前窗口的播放栏定位，不缓存模式按钮或其状态。
    private Toolbar? _toolbar;

    // CEF 有时返回零大小的 MSAA 客户区，但同一渲染窗口的 UIA 边界仍有效。
    // 只用中心点查询无障碍树，不发送鼠标事件，也不以查询结果推断播放状态。
    internal static (int X, int Y)? ProbePoint(int left, int top, int width, int height, tagRECT bounds)
    {
        if (width > 0 && height > 0) return (left + width / 2, top + height / 2);
        if (bounds.right <= bounds.left || bounds.bottom <= bounds.top) return null;
        return (bounds.left + (bounds.right - bounds.left) / 2, bounds.top + (bounds.bottom - bounds.top) / 2);
    }

    // 重启后 CEF 有时只返回一个 offscreen 的空根节点，连 MSAA 的尺寸也是 0。
    // 只读查询同一播放器的宿主层，再重新取得渲染器；不能据此推断播放状态。
    internal static void PrimeRenderer(CUIAutomation8 ui, nint renderer, int pid)
    {
        if (NetEaseSeek.Locate(pid) is { } window && window.Attached(renderer))
        {
            foreach (var handle in new[] { window.Host, window.Browser, window.Widget })
                _ = ui.ElementFromHandle(handle).CurrentBoundingRectangle;
        }
        var root = ui.ElementFromHandle(renderer);
        if (root.GetCurrentPattern(LegacyAccessiblePattern) is not IUIAutomationLegacyIAccessiblePattern client ||
            client.GetIAccessible() is not { } document) return;
        document.accLocation(out int left, out int top, out int w, out int h, client.CurrentChildId);
        var bounds = w > 0 && h > 0 ? default : root.CurrentBoundingRectangle;
        if (ProbePoint(left, top, w, h, bounds) is { } point)
            _ = document.accHitTest(point.X, point.Y);
    }

    private Reading? Read(Reading? expected = null, Func<bool>? allowInvoke = null)
    {
        var toolbar = _toolbar;
        _toolbar = null;
        try
        {
            if (FindRenderer() is not { } renderer) return null;
            if (toolbar == null || renderer != (toolbar.Window, toolbar.Pid))
            {
                var ui = new CUIAutomation8 { ConnectionTimeout = 650, TransactionTimeout = 950 };
                // 从末尾查找，避免正向遍历整个歌单。托盘状态从渲染窗口进入。
                var root = ui.ElementFromHandle(renderer.Window);
                if (root is not IUIAutomationElement7 element) return null;
                var condition = ui.CreatePropertyCondition(AutomationIdProperty, "btn_pc_minibar_play");
                var play = element.FindFirstWithOptions(TreeScope.TreeScope_Descendants,
                    condition, TreeTraversalOptions.TreeTraversalOptions_LastToFirstOrder, root);
                if (play == null)
                {
                    // 网易云冷启动或新版 CEF 可能只暴露 MSAA 根节点（且自带一个“调整框大小”子节点，
                    // accChildCount 常为 1），内容树尚未构建。用只读的命中查询促使 CEF 构建无障碍树，
                    // 等下一次常规轮询重新定位；不点击、不激活窗口。限频避免每轮都触发。
                    long probeNow = Environment.TickCount64;
                    if (probeNow - _probeAt >= 800)
                    {
                        _probeAt = probeNow;
                        PrimeRenderer(ui, renderer.Window, renderer.Pid);
                    }
                    return null;
                }
                toolbar = new Toolbar(renderer.Window, renderer.Pid, ui.ControlViewWalker, ui.RawViewWalker, play, root,
                    NetEaseSeek.Locate(renderer.Pid));
            }
            if (toolbar.Play.CurrentAutomationId != "btn_pc_minibar_play") return null;
            var walker = toolbar.Walker;
            var previous = walker.GetPreviousSiblingElement(toolbar.Play);
            if (previous?.CurrentName != "pre" || walker.GetNextSiblingElement(toolbar.Play)?.CurrentName != "next")
                return null;
            var button = walker.GetPreviousSiblingElement(previous);
            if (button == null || button.CurrentControlType != ButtonControlType || button.CurrentIsEnabled == 0 ||
                Parse(button.CurrentName) is not Mode value ||
                button.GetCurrentPattern(LegacyAccessiblePattern) is not IUIAutomationLegacyIAccessiblePattern legacy)
                return null;
            // UIA Invoke 会抢焦点，最小化时还可能拒绝执行。直接调用同一控件的
            // MSAA 默认操作，并在调用前交叉核对两个接口报告的模式。
            var accessible = legacy.GetIAccessible();
            int childId = legacy.CurrentChildId;
            if (accessible == null || Parse(accessible.get_accName(childId)) != value) return null;
            var result = new Reading(renderer.Window, renderer.Pid, value);
            if (expected.HasValue)
            {
                if (result != expected || allowInvoke?.Invoke() != true ||
                    Parse(button.CurrentName) != value) return null;
                accessible.accDoDefaultAction(childId);
            }
            else if (toolbar.SeekTarget?.NeedsRefresh != false)
            {
                // CEF 最小化后可能停留在上一次的无障碍树。向同一控件查询自身
                // 中心的命中对象，让后续读取能取得新状态。此调用不派发鼠标事件。
                accessible.accLocation(out int x, out int y, out int width, out int height, childId);
                if (width > 0 && height > 0)
                    _ = accessible.accHitTest(x + width / 2, y + height / 2);
            }
            _toolbar = toolbar;
            return result;
        }
        catch (Exception ex) when (ex is COMException or InvalidCastException or InvalidOperationException
            or ArgumentException or UnauthorizedAccessException or System.ComponentModel.Win32Exception
            or System.IO.IOException or NotSupportedException or TimeoutException)
        {
            return null;
        }
    }

    internal static (nint Window, int Pid)? FindRenderer()
    {
        var pids = new HashSet<int>();
        foreach (var process in Process.GetProcessesByName("cloudmusic"))
            using (process) pids.Add(process.Id);
        (nint Window, int Pid)? found = null;
        int? hostPid = null;
        bool ambiguous = false;
        bool completed = EnumWindows((window, _) =>
        {
            GetWindowThreadProcessId(window, out int pid);
            if (!pids.Contains(pid)) return true;
            // 最小化时 CEF 将渲染窗口移到独立的 Chrome_WidgetWin_0 下。
            // 仅接受与唯一网易云主窗口同进程、且唯一的渲染窗口。
            var kind = Class(window);
            if (kind == "OrpheusBrowserHost")
            {
                if (hostPid.HasValue) return false;
                hostPid = pid;
            }
            else if (kind != "Chrome_WidgetWin_0") return true;
            EnumChildWindows(window, (child, _) =>
            {
                if (Class(child) != "Chrome_RenderWidgetHostHWND") return true;
                GetWindowThreadProcessId(child, out int owner);
                if (found.HasValue || owner != pid) { ambiguous = true; return false; }
                found = (child, owner);
                return true;
            }, 0);
            return !ambiguous;
        }, 0);
        return completed && !ambiguous && hostPid.HasValue && found?.Pid == hostPid ? found : null;
    }

    internal static string Class(nint window)
    {
        var name = new StringBuilder(128);
        GetClassName(window, name, name.Capacity);
        return name.ToString();
    }

    private delegate bool Visitor(nint window, nint state);
    [DllImport("user32.dll")] private static extern bool EnumWindows(Visitor callback, nint state);
    [DllImport("user32.dll")] private static extern bool EnumChildWindows(nint parent, Visitor callback, nint state);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(nint window, out int pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassName(nint window, StringBuilder name, int length);
}
