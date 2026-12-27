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
    private const int InvokePattern = 10000;
    private readonly object _gate = new();
    private Task _refresh = Task.CompletedTask;
    private bool _changing;
    private long _generation = -1;
    private long _sampled;
    private Reading? _last;

    // UIA 可能阻塞。定期在 MTA 后台读取，不让每 300ms 的快照、切歌、音量等待它。
    internal Mode? Snapshot(long generation)
    {
        lock (_gate)
        {
            long age = Environment.TickCount64 - _sampled;
            if (!_changing && _refresh.IsCompleted && (_generation != generation || age >= 1500))
            {
                _refresh = Task.Run(() =>
                {
                    var reading = Read();
                    lock (_gate) Store(generation, reading);
                });
            }
            return generation == _generation && age < 4000 ? _last?.Value : null;
        }
    }

    private void Store(long generation, Reading? value)
    {
        _generation = generation;
        _last = value;
        _sampled = Environment.TickCount64;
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

    private static Reading? Change(Reading baseline, ControlCommand command, Func<bool> current, CancellationToken token)
    {
        Mode target = Target(baseline.Value, command);
        // 只在本次命令的后台线程上复用播放栏锚点。按钮和当前模式每次都要重新读取。
        Toolbar? toolbar = null;
        var state = Read(ref toolbar);
        if (state != baseline) return null;
        for (int i = 0; i < 3 && state is { } before && before.Value != target; i++)
        {
            if (Read(ref toolbar, before, () => !token.IsCancellationRequested && current()) != before)
                return null;
            do
            {
                if (token.WaitHandle.WaitOne(90) || !current()) return null;
                state = Read(ref toolbar);
            } while (state == null || state == before);
            if (state != (before with { Value = Next(before.Value) })) return null;
        }
        return state?.Value == target ? state : null;
    }

    private sealed record Toolbar(nint Window, int Pid, IUIAutomationTreeWalker Walker, IUIAutomationElement Play);

    private static Reading? Read()
    {
        Toolbar? toolbar = null;
        return Read(ref toolbar);
    }

    private static Reading? Read(ref Toolbar? toolbar, Reading? expected = null, Func<bool>? allowInvoke = null)
    {
        try
        {
            if (FindRenderer() is not { } renderer) return null;
            if (toolbar == null)
            {
                var ui = new CUIAutomation8 { ConnectionTimeout = 350, TransactionTimeout = 500 };
                // 从末尾查找，避免正向遍历整个歌单。托盘状态从渲染窗口进入。
                var root = ui.ElementFromHandle(renderer.Window);
                if (root is not IUIAutomationElement7 element) return null;
                var condition = ui.CreatePropertyCondition(AutomationIdProperty, "btn_pc_minibar_play");
                var play = element.FindFirstWithOptions(TreeScope.TreeScope_Descendants,
                    condition, TreeTraversalOptions.TreeTraversalOptions_LastToFirstOrder, root);
                if (play == null) return null;
                toolbar = new Toolbar(renderer.Window, renderer.Pid, ui.ControlViewWalker, play);
            }
            if (renderer != (toolbar.Window, toolbar.Pid)) return null;
            var walker = toolbar.Walker;
            var previous = walker.GetPreviousSiblingElement(toolbar.Play);
            if (previous?.CurrentName != "pre" || walker.GetNextSiblingElement(toolbar.Play)?.CurrentName != "next")
                return null;
            var button = walker.GetPreviousSiblingElement(previous);
            if (button == null || button.CurrentControlType != ButtonControlType || button.CurrentIsEnabled == 0 ||
                Parse(button.CurrentName) is not Mode value ||
                button.GetCurrentPattern(InvokePattern) is not IUIAutomationInvokePattern invoke) return null;
            var result = new Reading(renderer.Window, renderer.Pid, value);
            if (expected.HasValue)
            {
                if (result != expected || allowInvoke?.Invoke() != true ||
                    Parse(button.CurrentName) != value) return null;
                invoke.Invoke();
            }
            return result;
        }
        catch (Exception ex) when (ex is COMException or InvalidCastException or InvalidOperationException
            or ArgumentException or UnauthorizedAccessException or System.ComponentModel.Win32Exception
            or System.IO.IOException or NotSupportedException or TimeoutException)
        {
            toolbar = null;
            return null;
        }
    }

    private static (nint Window, int Pid)? FindRenderer()
    {
        var pids = new HashSet<int>();
        foreach (var process in Process.GetProcessesByName("cloudmusic"))
            using (process) pids.Add(process.Id);
        (nint Window, int Pid)? found = null;
        bool hostFound = false;
        bool ambiguous = false;
        bool completed = EnumWindows((window, _) =>
        {
            GetWindowThreadProcessId(window, out int pid);
            if (!pids.Contains(pid) || Class(window) != "OrpheusBrowserHost") return true;
            // 最小化时 CEF 会分离渲染窗口，旧的按钮读数可能停滞。不要激活窗口。
            if (hostFound || IsIconic(window)) return false;
            hostFound = true;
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
        return completed && !ambiguous ? found : null;
    }

    private static string Class(nint window)
    {
        var name = new StringBuilder(128);
        GetClassName(window, name, name.Capacity);
        return name.ToString();
    }

    [DllImport("user32.dll")] private static extern bool IsIconic(nint window);
    private delegate bool Visitor(nint window, nint state);
    [DllImport("user32.dll")] private static extern bool EnumWindows(Visitor callback, nint state);
    [DllImport("user32.dll")] private static extern bool EnumChildWindows(nint parent, Visitor callback, nint state);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(nint window, out int pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassName(nint window, StringBuilder name, int length);
}
