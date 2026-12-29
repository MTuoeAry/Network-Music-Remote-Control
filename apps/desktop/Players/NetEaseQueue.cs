using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using System.Text.Json;

namespace Nmrc.Desktop.Players;

// playingList 是候选快照，不能代替播放器当前状态。
internal static class NetEaseQueue
{
    internal sealed record Song(string Id, int Order, string Title, string[] Artists, string Album, int DurationMs, long? RandomOrder = null)
    {
        internal bool Matches(string title, string artist) => title == Title &&
            (Artists.Contains(artist, StringComparer.Ordinal) ||
             new[] { "/", " / ", ", ", " & " }.Any(s => string.Join(s, Artists) == artist));

        internal bool MatchesRow(string label)
        {
            if (string.IsNullOrEmpty(label) || !label.StartsWith(Title, StringComparison.Ordinal)) return false;
            var seconds = DurationMs / 1000;
            var time = FormattableString.Invariant($"{seconds / 60:00}:{seconds % 60:00}");
            string suffix = " " + string.Join(" / ", Artists) + " " + time;
            if (label.Length < Title.Length + suffix.Length || !label.EndsWith(suffix, StringComparison.Ordinal))
                return false;
            // 只允许实测的别名和徽标。不能把“歌名 Remix”当成“歌名”。
            return Regex.IsMatch(label[Title.Length..^suffix.Length],
                @"\A(?:（[^\r\n]*）)?(?: (?:fromCloudDisk|clouddiskAndDownload|Tag: VIP|hires|jymaster|MV|tagsmall|sky|explicit|correct|sq))*\z",
                RegexOptions.CultureInvariant | RegexOptions.NonBacktracking);
        }
    }

    internal static readonly string FilePath = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        "Netease", "CloudMusic", "webdata", "file", "playingList");

    private static FileStream Open() => new(FilePath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);

    internal static Song[] Read()
    {
        using var file = Open();
        if (file.Length is 0 or > 8 * 1024 * 1024) throw new InvalidDataException("播放队列文件大小异常");
        using var doc = JsonDocument.Parse(file);
        return Parse(doc.RootElement);
    }

    // 仅在一次面板操作内复用。每次都重新打开并逐字节检查，文件时间戳不作为授权依据。
    internal sealed class PanelGuard(Song[] expected)
    {
        private byte[]? _verified;
        private byte[]? _scratch;

        internal bool Matches()
        {
            using var file = Open();
            return Matches(file);
        }

        internal bool Matches(Stream file)
        {
            long length = file.Length;
            if (length is 0 or > 8 * 1024 * 1024) return false;
            if (_scratch?.Length != length) _scratch = new byte[length];
            for (int n = 0; n < length;)
            {
                int read = file.Read(_scratch, n, _scratch.Length - n);
                if (read == 0) return false;
                n += read;
            }
            if (file.Length != length) return false;
            if (_verified != null && _verified.AsSpan().SequenceEqual(_scratch)) return true;
            using var doc = JsonDocument.Parse(_scratch);
            if (!Same(expected, Parse(doc.RootElement))) return false;
            (_verified, _scratch) = (_scratch, _verified);
            return true;
        }
    }

    internal static Song[] Parse(JsonElement root)
    {
        static string Text(JsonElement obj, string name)
        {
            var s = obj.GetProperty(name).GetString();
            if (string.IsNullOrWhiteSpace(s) || s.Length > 1024) throw new InvalidDataException("无效的曲目信息");
            return s;
        }

        // 网易云的部分曲目没有专辑名。专辑只用于展示，不参与目标曲识别。
        static string Album(JsonElement track)
        {
            if (!track.TryGetProperty("album", out var album) || album.ValueKind == JsonValueKind.Null ||
                !album.TryGetProperty("name", out var name)) return "";
            var value = name.GetString();
            return string.IsNullOrWhiteSpace(value) ? "" : Text(album, "name");
        }

        var list = root.GetProperty("list");
        if (list.GetArrayLength() is 0 or > 10000) throw new InvalidDataException("播放队列不可用");
        var songs = new Song[list.GetArrayLength()];
        var ids = new HashSet<string>(StringComparer.Ordinal);
        foreach (var entry in list.EnumerateArray())
        {
            var track = entry.GetProperty("track");
            var id = Text(track, "id");
            int order = entry.GetProperty("displayOrder").GetInt32();
            int duration = track.GetProperty("duration").GetInt32();
            var artists = track.GetProperty("artists").EnumerateArray().Select(a => Text(a, "name")).ToArray();
            if (entry.GetProperty("resourceType").GetString() != "track" ||
                !long.TryParse(id, NumberStyles.None, CultureInfo.InvariantCulture, out long value) ||
                value <= 0 || value.ToString(CultureInfo.InvariantCulture) != id || !ids.Add(id) ||
                id != Text(entry, "trackId") || id != Text(entry, "resourceId") ||
                order < 0 || order >= songs.Length || songs[order] != null ||
                duration is <= 0 or > 86400000 || artists.Length == 0)
                throw new InvalidDataException("队列存在不支持的条目、重复标识或顺序冲突");
            songs[order] = new Song(id, order, Text(track, "name"), artists,
                Album(track), duration, entry.TryGetProperty("randomOrder", out var random) &&
                    random.ValueKind != JsonValueKind.Null ? random.GetInt64() : null);
        }
        return songs;
    }

    // 只接受整段可见行在队列中的唯一连续位置。无关的同名重复曲目不应拦截点歌。
    internal static int? FindRows(Song[] songs, string[] labels)
    {
        if (labels.Length == 0) return null;
        int? start = null;
        for (int i = 0; i <= songs.Length - labels.Length; i++)
        {
            int n = 0;
            while (n < labels.Length && songs[i + n].MatchesRow(labels[n])) n++;
            if (n != labels.Length) continue;
            if (start != null) return null;
            start = i;
        }
        return start;
    }

    // 普通点歌同时保护显示顺序与随机顺序。仅显式插播的结果允许重新分配随机序号。
    internal static bool Same(Song[] a, Song[] b, bool allowShuffleChange = false) =>
        a.Length == b.Length && a.Zip(b).All(pair =>
            (allowShuffleChange || pair.First.RandomOrder == pair.Second.RandomOrder) &&
            pair.First with { Artists = pair.Second.Artists, RandomOrder = pair.Second.RandomOrder } == pair.Second &&
            pair.First.Artists.SequenceEqual(pair.Second.Artists));

    internal static bool Confirmed(Song[] songs, string targetId, PlaybackSnapshot first,
        PlaybackSnapshot second, string activeRow)
        => Confirmed(songs, targetId, first, second,
            new NetEaseDirect.Delivery(NetEaseDirect.Route.Panel, activeRow));

    internal static bool Confirmed(Song[] songs, string targetId, PlaybackSnapshot first,
        PlaybackSnapshot second, NetEaseDirect.Delivery delivery)
    {
        static Observation? Read(PlaybackSnapshot snap) =>
            snap.Status == "playing" && snap.Track is { } track && snap.Duration is double duration &&
            snap.Position is double position && !string.IsNullOrEmpty(snap.SeekToken)
                ? new(track.Title, track.Artist, snap.Queue, new(position, duration, snap.SeekToken), true)
                : null;
        return first.Player != null && first.Player == second.Player &&
            Read(first) is { } a && Read(second) is { } b && Confirmed(songs, targetId, a, b, delivery);
    }

    internal sealed record Observation(string Title, string Artist, QueueDescriptor? Queue,
        NetEaseProgress.Sample Meter, bool Moving);

    // 点击后即可记录真实进度起点。只有完整派发结果（面板路径含目标高亮）到达才能确认。
    internal sealed class PlaybackCheck(Song[] songs, string targetId)
    {
        private Observation? _first;

        internal bool Observe(Observation? sample, NetEaseDirect.Delivery? delivery)
        {
            if (sample == null || _first == null || _first.Queue?.Token != sample.Queue?.Token ||
                _first.Meter.Token != sample.Meter.Token || sample.Meter.Position < _first.Meter.Position ||
                sample.Meter.ReadAt - _first.Meter.ReadAt > 3500)
                _first = sample;
            else if (delivery != null)
            {
                if (Confirmed(songs, targetId, _first, sample, delivery)) return true;
                if (sample.Moving && !_first.Moving && sample.Meter.Position > _first.Meter.Position)
                    _first = sample;
            }
            return false;
        }
    }

    internal static bool Confirmed(Song[] songs, string targetId, Observation first,
        Observation second, NetEaseDirect.Delivery delivery)
    {
        bool panel = delivery.Via == NetEaseDirect.Route.Panel;
        if ((!panel || first.Queue != null || second.Queue != null) &&
            (first.Queue == null || second.Queue == null || first.Queue.Token != second.Queue.Token ||
             first.Queue.CurrentId != targetId || second.Queue.CurrentId != targetId)) return false;
        if (!panel && songs.Count(s => s.Title == first.Title) != 1) return false;
        bool Matches(Observation sample) => Resolve(songs, sample.Title, sample.Artist) is { } song &&
            song.Id == targetId && sample.Meter.Duration == song.DurationMs / 1000d &&
            sample.Meter.Position >= 0 && sample.Meter.Position < sample.Meter.Duration &&
            (!panel || (delivery.ActiveRow is { } row && row.StartsWith("pause ", StringComparison.Ordinal) &&
                song.MatchesRow(row[6..])));

        if (!second.Moving || first.Meter.Token != second.Meter.Token) return false;
        double advance = second.Meter.Position - first.Meter.Position;
        // 第一帧可能仍在重绘。仅接受同一播放栏的连续、合理推进，拒绝旧画面的大幅跳变。
        long gap = second.Meter.ReadAt - first.Meter.ReadAt;
        if (!first.Moving && (gap is < 250 or > 3500 || advance > 1 + gap / 500d)) return false;
        return advance >= 0.5 && Matches(first) && Matches(second);
    }

    internal static Song? Resolve(IEnumerable<Song> songs, string title, string artist)
    {
        var matches = songs.Where(song => song.Matches(title, artist)).Take(2).ToArray();
        return matches.Length == 1 ? matches[0] : null;
    }
}
