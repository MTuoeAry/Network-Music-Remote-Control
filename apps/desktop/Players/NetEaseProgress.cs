using System;
using System.IO;
using System.Text.Json;
using Interop.UIAutomationClient;

namespace Nmrc.Desktop.Players;

// 与播放模式共用同一个经过核对的播放栏，在同一个 MTA 任务内只读采样。
internal sealed class NetEaseProgress
{
    internal readonly record struct Source(long Generation, string Title, string Artist, bool Playing);
    internal readonly record struct Sample(double Position, double Duration);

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

    internal Sample? Read(Source source, nint window, IUIAutomationTreeWalker control,
        IUIAutomationTreeWalker raw, IUIAutomationElement play)
    {
        try
        {
            var group = control.GetParentElement(play);
            var cover = control.GetFirstChildElement(group);
            if (cover?.CurrentControlType != 50006 || control.GetNextSiblingElement(cover)?.CurrentName != source.Title)
                return null;
            var bar = raw.GetParentElement(raw.GetParentElement(play));
            if (bar?.CurrentAutomationId != "page_pc_mini_bar") return null;
            var line = raw.GetFirstChildElement(bar);
            for (int i = 0; i < 5 && line != null && line.CurrentName != "播放进度调节"; i++)
                line = raw.GetNextSiblingElement(line);
            if (line?.CurrentName != "播放进度调节") return null;
            // 3.1.45 的前两层为命中区域和底轨，第三层为已播长度。后续小标记不代表进度。
            var bounds = line.CurrentBoundingRectangle;
            int width = bounds.right - bounds.left;
            var hit = raw.GetFirstChildElement(line);
            if (hit == null) return null;
            var rail = raw.GetNextSiblingElement(hit);
            if (rail == null) return null;
            var fill = raw.GetNextSiblingElement(rail);
            if (fill == null) return null;
            var background = rail.CurrentBoundingRectangle;
            var played = fill.CurrentBoundingRectangle;
            if (width < 200 || bounds.bottom <= bounds.top || background.left != bounds.left ||
                background.right != bounds.right || background.top != bounds.top || played.left != bounds.left ||
                played.top != bounds.top || played.bottom != bounds.bottom || played.right > bounds.right ||
                played.right <= bounds.left || ReadDuration(source) is not double duration) return null;

            return Observe(source, window, duration, played.right - bounds.left, width, Environment.TickCount64);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or JsonException or
            System.Runtime.InteropServices.COMException or InvalidOperationException or ArgumentException or
            InvalidCastException or NotSupportedException or TimeoutException)
        {
            // 时间轴读取失败不能影响模式识别。
            return null;
        }
    }

    // 最小化后首次读到的可能是旧帧。播放中须见到真实变化才显示，不在本地计时推算。
    internal Sample? Observe(Source source, nint window, double duration, int filled, int width, long now)
    {
        var old = _previous;
        long gap = now - _previousAt;
        _previousAt = now;
        _previous = (source, window, duration, filled, width);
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
        return new Sample(Math.Round(duration * filled / width, 2), duration);
    }
}
