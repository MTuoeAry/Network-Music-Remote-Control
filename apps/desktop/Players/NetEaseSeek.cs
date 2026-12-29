using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;
using Interop.UIAutomationClient;

namespace Nmrc.Desktop.Players;

// 只向已确认的网易云播放栏派发一次本地拖动。协议只接受秒数，不接收坐标或窗口句柄。
internal sealed record NetEaseSeek(int Pid, nint Host, nint Browser, nint Widget)
{
    private const int Legacy = 10018;
    private const uint RetainPlacement = 0x0002 | 0x0004 | 0x0010 | 0x0200; // 不移动、激活或改变层级
    private const uint Down = 0x201, Move = 0x200, Up = 0x202;

    internal static NetEaseSeek? Locate(int pid)
    {
        try
        {
            // 未验证版本保留只读时间轴。
            using var process = Process.GetProcessById(pid);
            if (process.MainModule?.FileVersionInfo.FileVersion is not ("3.1.45.205680" or "3.1.46.205697")) return null;
            NetEaseSeek? result = null;
            bool ambiguous = false;
            EnumWindows((host, _) =>
            {
                if (!Matches(host, pid, "OrpheusBrowserHost")) return true;
                EnumChildWindows(host, (child, _) =>
                {
                    if (!Matches(child, pid, "Chrome_WidgetWin_0")) return true;
                    var browser = GetParent(child);
                    if (!Matches(browser, pid, "CefBrowserWindow") || GetParent(browser) != host) return true;
                    if (result != null) { ambiguous = true; return false; }
                    result = new(pid, host, browser, child);
                    return true;
                }, 0);
                return !ambiguous;
            }, 0);
            return ambiguous ? null : result;
        }
        catch (Exception ex) when (ex is ArgumentException or InvalidOperationException or
            System.ComponentModel.Win32Exception or System.IO.IOException or UnauthorizedAccessException)
        {
            return null;
        }
    }

    private static bool Matches(nint h, int pid, string kind) =>
        h != 0 && GetWindowThreadProcessId(h, out int owner) != 0 && owner == pid && NetEasePlayMode.Class(h) == kind;

    internal bool NeedsRefresh => IsIconic(Host) || !IsWindowVisible(Host);

    internal bool Attached(nint renderer) => Matches(Host, Pid, "OrpheusBrowserHost") &&
        Matches(Browser, Pid, "CefBrowserWindow") && GetParent(Browser) == Host &&
        Matches(Widget, Pid, "Chrome_WidgetWin_0") && GetParent(Widget) == Browser &&
        Matches(renderer, Pid, "Chrome_RenderWidgetHostHWND") && GetParent(renderer) == Widget;

    internal bool Surface(out tagRECT size)
    {
        nint surface = 0;
        bool ambiguous = false;
        EnumChildWindows(Widget, (h, _) =>
        {
            // 绘图表面可能由独立的 GPU 进程拥有，仅查询尺寸，不给它发送输入。
            if (GetParent(h) != Widget || NetEasePlayMode.Class(h) != "Intermediate D3D Window") return true;
            if (surface != 0) { ambiguous = true; return false; }
            surface = h;
            return true;
        }, 0);
        size = default;
        return surface != 0 && !ambiguous && GetClientRect(surface, out size);
    }

    // 窗口隐藏/最小化时，CEF 可能保留按显示缩放换算前的绘图表面，而渲染器仍是物理像素。
    // 仅在宽高同时符合该窗口实际 DPI、独立绘图表面也一致时接受，不能据此缩放点击坐标。
    internal static bool FitsSurface(tagRECT renderer, tagRECT surface, int dpi)
    {
        if (renderer.right is < 300 or > 30000 || renderer.bottom is < 150 or > 30000 ||
            surface.right is < 300 or > 30000 || surface.bottom is < 150 or > 30000) return false;
        bool Fits(double factor) => Math.Abs(renderer.right - surface.right * factor) <= 3 &&
            Math.Abs(renderer.bottom - surface.bottom * factor) <= 3;
        return Fits(1) || (dpi is > 96 and <= 384 && Fits(dpi / 96d));
    }

    internal bool FitsRenderer(nint renderer, tagRECT size, tagRECT box)
    {
        if (FitsSurface(size, box, 96)) return true;
        int dpi = GetDpiForWindow(Widget);
        return GetDpiForWindow(renderer) == dpi && FitsSurface(size, box, dpi) &&
            Surface(out var surface) && surface.right == box.right && surface.bottom == box.bottom;
    }

    private static IAccessible? Accessible(IUIAutomationElement node) =>
        (node.GetCurrentPattern(Legacy) as IUIAutomationLegacyIAccessiblePattern)?.GetIAccessible();

    private static bool HitLine(IAccessible document, int x, int y, int left, int top, int width, int height)
    {
        var hit = document.accHitTest(x, y) as IAccessible;
        for (int i = 0; i < 4 && hit != null; i++, hit = hit.accParent as IAccessible)
        {
            if (hit.get_accName(0) != "播放进度调节") continue;
            hit.accLocation(out int l, out int t, out int w, out int h, 0);
            return l == left && t == top && w == width && h == height;
        }
        return false;
    }

    internal bool Drag(nint renderer, IUIAutomationElement root, Func<IUIAutomationElement?> findLine,
        int seconds, double duration, Func<bool> current, CancellationToken token)
    {
        if (seconds < 0 || !(duration > seconds && duration <= 86400) || token.IsCancellationRequested) return false;
        // MSAA 给出物理像素。限定在本次工作线程，避免改变整个应用的缩放设置。
        nint dpi = SetThreadDpiAwarenessContext(-4);
        if (dpi == 0) return false;
        bool sized = false;
        try
        {
            if (!Matches(renderer, Pid, "Chrome_RenderWidgetHostHWND") ||
                !GetClientRect(renderer, out var size) || size.right is < 300 or > 30000 ||
                size.bottom is < 150 or > 30000 || !GetClientRect(Widget, out var box)) return false;
            // 最小化时 Chromium 把渲染器挂到独立窗口，原来的子窗口变成 0×0。
            // 仅临时调整该子窗口，保持主窗口最小化。可见时绝不调整大小。
            if (box.right == 0 && box.bottom == 0)
            {
                if (!IsIconic(Host) || !Matches(Widget, Pid, "Chrome_WidgetWin_0") ||
                    GetParent(Widget) != Browser || GetParent(Browser) != Host || !current()) return false;
                // 渲染器宽度可能因缩放向上取整，用该控件仍保留的绘图表面尺寸避免反复增宽。
                if (!Surface(out var surface) || !FitsRenderer(renderer, size, surface)) return false;
                sized = SetWindowPos(Widget, 0, 0, 0, surface.right, surface.bottom, RetainPlacement);
                if (!sized || token.WaitHandle.WaitOne(150) || !IsIconic(Host)) return false;
            }
            if (!Attached(renderer) || !GetClientRect(Widget, out box) ||
                !FitsRenderer(renderer, size, box) ||
                findLine() is not { } node || Accessible(node) is not { } line ||
                Accessible(root) is not { } document) return false;
            line.accLocation(out int left, out int top, out int width, out int height, 0);
            if (Math.Abs(width - box.right) > 3 || height is < 1 or > 32) return false;
            // 落在整秒分界线时，CEF 的坐标取整可能得到前一秒。
            // 向该秒内偏移少量像素，保留原有读回误差阈值。
            double target = seconds + Math.Min(.35, 2.5 * duration / width);
            int x = left + Math.Clamp((int)Math.Round(target * width / duration), 2, width - 3);
            int y = top + height / 2;
            // 先让 CEF 更新命中缓存，再排除遮挡、对话框及已经切换的曲目。
            _ = document.accHitTest(x, y);
            if (token.WaitHandle.WaitOne(90) || !HitLine(document, x, y, left, top, width, height) ||
                !current() || !Attached(renderer) || token.IsCancellationRequested) return false;
            var point = new tagPOINT { x = x, y = y };
            if (!ScreenToClient(Widget, ref point) || point.x < 1 || point.x >= box.right - 1 ||
                point.y < box.bottom / 2 || point.y >= box.bottom || Math.Abs(point.x - (x - left)) > 3 ||
                (sized && !IsIconic(Host)) || !GetClientRect(Widget, out var latest) ||
                latest.right != box.right || latest.bottom != box.bottom ||
                !GetClientRect(renderer, out var live) || !FitsRenderer(renderer, live, latest)) return false;

            // CEF 单击时可能采用当前系统指针位置。显式完成短拖动，全程不移动系统光标。
            int end = (point.y << 16) | point.x;
            int start = end + (point.x > box.right / 2 ? -4 : 4);
            if (!SendDrag(renderer, start, end, token)) return false;
            Thread.Sleep(360);
            return true;
        }
        finally
        {
            // 若用户同时还原窗口，让网易云接管新布局。
            if (sized && IsIconic(Host) && Matches(Widget, Pid, "Chrome_WidgetWin_0") &&
                GetParent(Widget) == Browser && GetClientRect(Browser, out var parent) &&
                parent.right == 0 && parent.bottom == 0)
                SetWindowPos(Widget, 0, 0, 0, 0, 0, RetainPlacement);
            SetThreadDpiAwarenessContext(dpi);
        }
    }

    private bool SendDrag(nint renderer, int start, int end, CancellationToken token)
    {
        if (!IsWindowEnabled(Host) || !IsWindowEnabled(Browser) || !IsWindowEnabled(Widget)) return false;
        // 阻止 CEF 在按下时把主窗口置顶。只临时禁用这个已核实的渲染子窗口。
        bool guarded = false;
        try
        {
            if (GetForegroundWindow() != Host)
            {
                if (token.IsCancellationRequested || !Attached(renderer)) return false;
                if (EnableWindow(Widget, false)) return false; // 已经被其他操作禁用，不接管
                guarded = true;
                if (IsWindowEnabled(Widget)) return false;
            }

            nint front = GetForegroundWindow();
            uint thread = GetWindowThreadProcessId(front, out int owner);
            if (!guarded && front != Host) return false;
            if (guarded && (thread == 0 || owner == Pid || !IsWindowVisible(front) ||
                !IsWindowEnabled(front) || IsIconic(front))) return false;
            if (token.IsCancellationRequested || !Attached(renderer) || GetForegroundWindow() != front ||
                !PostMessageW(Widget, Down, 1, end)) return false;
            bool moved;
            bool released;
            try
            {
                // 避免 CEF 合并同一帧内的两次移动。利用这段等待时间检查按下事件。
                if (guarded) WaitForPress(renderer, front, thread, owner);
                else Thread.Sleep(40);
                moved = Attached(renderer) && PostMessageW(Widget, Move, 1, start);
                Thread.Sleep(50);
                moved = moved && Attached(renderer) && PostMessageW(Widget, Move, 1, end);
                Thread.Sleep(50);
            }
            finally
            {
                released = Matches(Widget, Pid, "Chrome_WidgetWin_0") && PostMessageW(Widget, Up, 0, end);
            }
            if (!released || !moved) return false;
            Thread.Sleep(50);
            if (Attached(renderer)) PostMessageW(Widget, 0x02A3, 0, 0); // WM_MOUSELEAVE
            return true;
        }
        finally
        {
            if (guarded && Matches(Widget, Pid, "Chrome_WidgetWin_0")) EnableWindow(Widget, true);
        }
    }

    // CEF 可能临时激活已禁用的渲染子窗口，托盘下也如此。只在按下后的短等待内
    // 归还给同一个前台窗口。检测到用户切换应用或目标已变化就不再干预。
    internal void WaitForPress(nint renderer, nint front, uint thread, int owner)
    {
        var timer = Stopwatch.StartNew();
        int attempts = 0;
        while (timer.ElapsedMilliseconds < 40)
        {
            var active = GetForegroundWindow();
            if (active == Widget)
            {
                if (IsWindowEnabled(Widget) || !Attached(renderer) ||
                    GetWindowThreadProcessId(front, out int pid) != thread || pid != owner ||
                    !IsWindowVisible(front) || !IsWindowEnabled(front) || IsIconic(front) ||
                    GetForegroundWindow() != Widget) break;
                if (SetForegroundWindow(front) || ++attempts == 3) break;
            }
            else if (active != 0 && active != front) break;
            // Sleep(1) 在低分辨率计时器上可能跨过一整帧。按下后的短窗口内优先观察焦点。
            if (attempts == 0 && timer.ElapsedMilliseconds < 12) Thread.SpinWait(1500);
            else Thread.Sleep(1);
        }
        int remaining = 40 - (int)timer.ElapsedMilliseconds;
        if (remaining > 0) Thread.Sleep(remaining);
    }

    [DllImport("user32.dll")] private static extern bool EnableWindow(nint h, bool enable);
    [DllImport("user32.dll")] private static extern bool IsWindowEnabled(nint h);
    [DllImport("user32.dll")] private static extern nint GetForegroundWindow();
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(nint h);
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(nint h);
    private delegate bool Visitor(nint h, nint state);
    [DllImport("user32.dll")] private static extern bool EnumWindows(Visitor callback, nint state);
    [DllImport("user32.dll")] private static extern bool EnumChildWindows(nint parent, Visitor callback, nint state);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(nint window, out int pid);
    [DllImport("user32.dll")] private static extern nint GetParent(nint h);
    [DllImport("user32.dll")] private static extern bool IsIconic(nint h);
    [DllImport("user32.dll")] private static extern int GetDpiForWindow(nint h);
    [DllImport("user32.dll")] private static extern bool GetClientRect(nint h, out tagRECT rect);
    [DllImport("user32.dll")] private static extern bool ScreenToClient(nint h, ref tagPOINT point);
    [DllImport("user32.dll")] private static extern bool PostMessageW(nint h, uint message, nint wp, nint lp);
    [DllImport("user32.dll")] private static extern nint SetThreadDpiAwarenessContext(nint dpi);
    [DllImport("user32.dll")] private static extern bool SetWindowPos(nint h, nint after, int x, int y, int width, int height, uint flags);
}
