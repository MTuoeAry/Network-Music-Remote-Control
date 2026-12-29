using System;
using System.IO;
using System.Linq;
using Song = Nmrc.Desktop.Players.NetEaseQueue.Song;

namespace Nmrc.Desktop.Players;

// 版本只绑定 SMTC 会话和完整的有序曲目集合，单纯切歌、暂停或重写相同内容不换版本。
internal sealed class NetEaseQueueSession
{
    internal const int PageSize = 30;
    internal sealed record View(Song[] Songs, Song Current, QueueDescriptor Descriptor)
    {
        internal QueuePage? Page(string token, int offset)
        {
            if (token != Descriptor.Token || offset < 0 || offset >= Songs.Length || offset % PageSize != 0)
                return null;
            var items = Songs.Skip(offset).Take(PageSize).Select(s =>
                new QueueItem(s.Id, s.Title, string.Join(" / ", s.Artists),
                    s.Album.Length == 0 ? "未知专辑" : s.Album, s.DurationMs / 1000d)).ToArray();
            return new QueuePage(token, offset, Songs.Length, items);
        }

        internal Song? Target(string token, string id)
        {
            if (token != Descriptor.Token || !Descriptor.CanPlay || id == Current.Id) return null;
            var song = Songs.SingleOrDefault(s => s.Id == id);
            // SMTC 可能只给出一个歌手。同名曲如存在无法消歧的歌手，不能先点再试。
            if (song == null || Songs.Any(s => s != song && s.Title == song.Title &&
                (song.Artists.Any(a => s.Matches(song.Title, a)) || s.Artists.Any(a => song.Matches(s.Title, a)))))
                return null;
            return song;
        }
    }

    private readonly object _gate = new();
    private readonly Func<Song[]> _read;
    private readonly Func<DateTime> _modified;
    private readonly Func<(bool CanPlay, bool CanInsert)> _capabilities;
    private bool _insertAvailable;
    private long _revision = -1;
    private long _checkedAt;
    private long _retryAt;
    private DateTime _stamp;
    private Song[]? _songs;
    private string? _token;
    private bool _background;

    internal NetEaseQueueSession() : this(NetEaseQueue.Read,
        () => File.GetLastWriteTimeUtc(NetEaseQueue.FilePath), () =>
            NetEaseQueueControl.AvailablePid() is int pid ? (true, NetEaseDirect.CanInsert(pid)) : (false, false)) { }

    internal NetEaseQueueSession(Func<Song[]> read, Func<DateTime> modified,
        Func<(bool CanPlay, bool CanInsert)> capabilities) =>
        (_read, _modified, _capabilities) = (read, modified, capabilities);

    internal bool IsCurrent(long revision, string token)
    {
        lock (_gate) return revision == _revision && _token != null && token == _token;
    }

    internal bool MatchesInsertion(long revision, string token, Song[] expected)
    {
        lock (_gate) return revision == _revision && token == _token && _songs != null &&
            NetEaseQueue.Same(expected, _songs, allowShuffleChange: true);
    }

    // 仅在工作线程执行。每条指令重新读文件，即使时间戳粒度不足也不按旧序号执行。
    internal View? Read(long revision, string title, string artist, bool force = false)
    {
        lock (_gate)
        {
            if (revision < _revision) return null;
            if (revision != _revision)
            {
                _revision = revision;
                _retryAt = 0;
                _songs = null;
                _token = null;
            }
            try
            {
                if (!force && _songs == null && Environment.TickCount64 < _retryAt) return null;
                var modified = _modified();
                bool changed = _songs == null || _stamp != modified;
                if (force || changed)
                {
                    var songs = _read();
                    if (_modified() != modified || songs.Any(s => s.Title.Length > 256 ||
                        s.Album.Length > 256 || string.Join(" / ", s.Artists).Length > 256))
                        throw new InvalidDataException("队列正在变化或超出协议限制");
                    if (_songs == null || !NetEaseQueue.Same(_songs, songs))
                        _token = Guid.NewGuid().ToString("N");
                    _songs = songs;
                    _stamp = modified;
                }
                if (force || changed || Environment.TickCount64 - _checkedAt >= 1200)
                {
                    (_background, _insertAvailable) = _capabilities();
                    _checkedAt = Environment.TickCount64;
                }
                if (_songs == null || _token == null ||
                    NetEaseQueue.Resolve(_songs, title, artist) is not { } current) return null;
                return new View(_songs, current, new QueueDescriptor(_token, current.Id, current.Order,
                    _background && _songs.Length > 1, _songs.Length, _background && _insertAvailable && _songs.Length > 1));
            }
            catch (Exception ex) when (ex is not OutOfMemoryException)
            {
                _songs = null;
                _token = null;
                _retryAt = Environment.TickCount64 + 1200;
                return null;
            }
        }
    }
}
