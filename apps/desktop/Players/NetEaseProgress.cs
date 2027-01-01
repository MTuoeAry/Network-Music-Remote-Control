using System;
using System.IO;
using System.Text.Json;
using Interop.UIAutomationClient;

namespace Nmrc.Desktop.Players;

// 与播放模式共用同一个经过核对的播放栏，在同一个 MTA 任务内只读采样。
internal sealed class NetEaseProgress
{
    internal readonly record struct Source(long Generation, string Title, string Artist, bool Playing);
    internal readonly record struct Sample(double Position, double Duration, string Token, long ReadAt = 0);
    // 仅供同一次点歌的两次读数比较。首次读数不能单独作为播放中或可跳转的证据。
    internal Sample? Candidate { get; private set; }
    // 诊断：最近一次采样失败的原因代码，仅在排查日志中使用，不参与判定。
    internal string? LastIssue { get; private set; }
    private string _token = "";

    private readonly string _path = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        "Netease", "CloudMusic", "webdata", "file", "playingList");
    private (string Title, string Artist, DateTime Modified)? _cacheKey;
    private double? _duration;
    private (Source Source, nint Window, double Duration, int Filled, int Width)? _previous;
    private long _previousAt;
    private long _lastMovement;
    private bool _moving;

    internal static double? DurationSeconds(JsonElement root, string title, string artist)
    {
        int? ms = null;
        foreach (var track in NetEaseArtworkSource.MatchingTracks(root, title, artist))
        {
            if (!track.TryGetProperty("duration", out var duration) || duration.ValueKind != JsonValueKind.Number ||
                !duration.TryGetInt32(out var value) || value <= 0 || (ms.HasValue && ms != value)) return null;
            ms = value;
        }
        return ms / 1000d;
    }

    private double? ReadDuration(Source source)
    {
        var key = (source.Title, source.Artist, File.GetLastWriteTimeUtc(_path));
        if (key == _cacheKey) return _duration;
        using var file = new FileStream(_path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
        if (file.Length is 0 or > 8 * 1024 * 1024) return null;
        using var doc = JsonDocument.Parse(file);
        _duration = DurationSeconds(doc.RootElement, source.Title, source.Artist);
        _cacheKey = key;
        return _duration;
    }

    internal static IUIAutomationElement? FindLine(Source source, IUIAutomationTreeWalker control,
        IUIAutomationTreeWalker raw, IUIAutomationElement play)
    {
        var group = control.GetParentElement(play);
        var cover = control.GetFirstChildElement(group);
        // 悬停或拖动后网易云在封面之前插入滑块和时间提示，排列会随光标变化。
        if (cover?.CurrentControlType == 50015) cover = control.GetNextSiblingElement(cover);
        if (cover?.CurrentControlType == 50000) cover = control.GetNextSiblingElement(cover);
        if (cover?.CurrentControlType != 50006 || control.GetNextSiblingElement(cover)?.CurrentName != source.Title)
            return null;
        var bar = raw.GetParentElement(raw.GetParentElement(play));
        if (bar?.CurrentAutomationId != "page_pc_mini_bar") return null;
        var line = raw.GetFirstChildElement(bar);
        for (int i = 0; i < 5 && line != null && line.CurrentName != "播放进度调节"; i++)
            line = raw.GetNextSiblingElement(line);
        return line?.CurrentName == "播放进度调节" ? line : null;
    }

    // 第二层是缓冲进度，未缓存完时它可能只覆盖一部分。总长度使用播放栏与命中区域交叉核对。
    internal static bool Aligned(tagRECT line, tagRECT hit, tagRECT buffer, tagRECT played) =>
        line.right - line.left >= 200 && line.bottom > line.top &&
        hit.left == line.left && hit.right == line.right && hit.top <= line.top && hit.bottom >= line.bottom &&
        buffer.left == line.left && buffer.right > line.left && buffer.right <= line.right &&
        buffer.top == line.top && buffer.bottom == line.bottom &&
        played.left == line.left && played.top == line.top && played.bottom == line.bottom &&
        played.right >= line.left && played.right <= line.right;

    // 网易云可能先更新标题，再把上一首仍在走的进度条归零。仅用经过时间排除不可能的旧帧，
    // 允许双倍速和一秒的显示误差。确认和展示始终使用控件实测值。
    internal static bool PossibleQueueStart(double position, long elapsedMs) =>
        elapsedMs >= 0 && position >= 0 && position <= 1 + elapsedMs / 500d;

    internal Sample? Read(Source source, nint window, IUIAutomationTreeWalker control,
        IUIAutomationTreeWalker raw, IUIAutomationElement play, long? queueSentAt = null)
    {
        try
        {
            Candidate = null;
            LastIssue = null;
            var line = FindLine(source, control, raw, play);
            if (line == null) return Fail("no-line");
            // 前两层为命中区域和缓冲长度，第三层为已播长度。后续小标记不代表进度。
            var bounds = line.CurrentBoundingRectangle;
            int width = bounds.right - bounds.left;
            var hit = raw.GetFirstChildElement(line);
            if (hit == null) return Fail("no-hit");
            var rail = raw.GetNextSiblingElement(hit);
            if (rail == null) return Fail("no-rail");
            var fill = raw.GetNextSiblingElement(rail);
            if (fill == null) return Fail("no-fill");
            var background = rail.CurrentBoundingRectangle;
            var played = fill.CurrentBoundingRectangle;
            // 网易云 3.1.46 在起点返回空的 UIA 矩形。只接受同一控件由 MSAA 实测的
            // 零宽、与底轨严格对齐的矩形。缺失或隐藏的控件不能推断为零秒。
            if (queueSentAt.HasValue && played.left == 0 && played.top == 0 && played.right == 0 && played.bottom == 0)
            {
                var legacy = fill.GetCurrentPattern(10018) as IUIAutomationLegacyIAccessiblePattern;
                if (legacy?.GetIAccessible() is not { } accessible) return Fail("zero-unreadable");
                accessible.accLocation(out int x, out int y, out int w, out int h, legacy.CurrentChildId);
                if (w != 0 || h <= 0) return Fail("zero-bounds");
                played.left = played.right = x;
                played.top = y;
                played.bottom = y + h;
            }
            if (!Aligned(bounds, hit.CurrentBoundingRectangle, background, played) ||
                (!queueSentAt.HasValue && played.right == bounds.left)) return Fail("misaligned");
            if (ReadDuration(source) is not double duration) return Fail("no-duration");

            int filled = played.right - bounds.left;
            long now = Environment.TickCount64;
            if (queueSentAt is long sentAt && !PossibleQueueStart(duration * filled / width, now - sentAt))
                return Fail("implausible-start");
            var sample = Observe(source, window, duration, filled, width, now);
            if (sample is null)
            {
                LastIssue = "observe-null";
                return null;
            }
            LastIssue = null;
            return sample;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or JsonException or
            System.Runtime.InteropServices.COMException or InvalidOperationException or ArgumentException or
            InvalidCastException or NotSupportedException or TimeoutException)
        {
            // 时间轴读取失败不能影响模式识别。
            LastIssue = "exception-" + ex.GetType().Name;
            return null;
        }
    }

    private Sample? Fail(string issue)
    {
        LastIssue = issue;
        return null;
    }

    internal static bool Confirmed(Sample before, Sample after, int seconds, bool playing, double elapsed)
    {
        if (before.Token != after.Token || before.Duration != after.Duration ||
            seconds < 0 || seconds >= before.Duration || Math.Abs(after.Position - before.Position) < 0.1)
            return false;
        double delta = after.Position - seconds;
        if (delta < -0.55 || delta > (playing ? Math.Min(1.85, elapsed + 0.5) : 0.55)) return false;
        // 小幅向前跳转正好落在自然播放区间时无法区分，宁可提示未确认。
        return !playing || after.Position < before.Position || after.Position - before.Position > elapsed + 0.6;
    }

    // 最小化后首次读到的可能是旧帧。播放中须见到真实变化才显示，不在本地计时推算。
    internal Sample? Observe(Source source, nint window, double duration, int filled, int width, long now)
    {
        var old = _previous;
        long gap = now - _previousAt;
        _previousAt = now;
        _previous = (source, window, duration, filled, width);
        // 新歌、新播放器或不同长度均使在途拖动失效。暂停与换封面不换标识。
        if (old is not { } prior || prior.Window != window || prior.Duration != duration || prior.Width != width || gap > 3500 ||
            (prior.Source with { Playing = source.Playing }) != source)
            _token = Guid.NewGuid().ToString("N");
        Candidate = new Sample(Math.Round(duration * filled / width, 2), duration, _token, now);
        if (gap > 3500 || old is not { } last || last.Source != source || last.Window != window ||
            last.Duration != duration || last.Width != width)
        {
            _moving = false;
            return null;
        }
        if (filled != last.Filled)
        {
            _lastMovement = now;
            _moving = true;
        }
        if (source.Playing && (!_moving || now - _lastMovement >= 3000)) return null;
        return filled == 0 ? null : Candidate;
    }
}
