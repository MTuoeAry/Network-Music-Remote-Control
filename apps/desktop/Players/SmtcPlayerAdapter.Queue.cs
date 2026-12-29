using System;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using Nmrc.Desktop.Platform;
using Session = Windows.Media.Control.GlobalSystemMediaTransportControlsSession;
using Status = Windows.Media.Control.GlobalSystemMediaTransportControlsSessionPlaybackStatus;

namespace Nmrc.Desktop.Players;

public sealed partial class SmtcPlayerAdapter
{
    private readonly NetEaseQueueSession _queue = new();
    private CancellationTokenSource? _pendingQueue;

    private bool IsQueueSource(Session session)
    {
        try
        {
            return SystemVolume.SupportsSource(session.SourceAppUserModelId) &&
                _manager?.GetSessions().Count(s => SystemVolume.SupportsSource(s.SourceAppUserModelId)) == 1;
        }
        catch (Exception ex) when (ex is not OutOfMemoryException) { return false; }
    }

    private bool SameQueue(Session session, long revision, string queueToken, CancellationToken token) =>
        SameSession(session, revision, token) && _queue.IsCurrent(revision, queueToken);

    private bool SameSession(Session session, long revision, CancellationToken token)
    {
        if (token.IsCancellationRequested || _disposed || _pollCts?.IsCancellationRequested != false) return false;
        AttachCurrentSession();
        return ReferenceEquals(session, _session) && revision == Interlocked.Read(ref _selectionRevision) &&
            IsQueueSource(session);
    }

    private sealed record QueueContext(Session Session, long Revision, Status Status, NetEaseQueueSession.View View);

    private async Task<QueueContext?> ReadQueueAsync(string queueToken, CancellationToken token)
    {
        AttachCurrentSession();
        var session = _session;
        long revision = Interlocked.Read(ref _selectionRevision);
        if (session == null || !SameQueue(session, revision, queueToken, token)) return null;
        var media = await session.TryGetMediaPropertiesAsync().AsTask(token).ConfigureAwait(false);
        var status = session.GetPlaybackInfo().PlaybackStatus;
        if (media == null || status is not (Status.Playing or Status.Paused)) return null;
        var view = _queue.Read(revision, media.Title, media.Artist, force: true);
        if (view == null || !SameQueue(session, revision, queueToken, token)) return null;
        return new QueueContext(session, revision, status, view);
    }

    async Task<QueuePage?> IQueuePlayer.GetQueueAsync(string queueToken, int offset, CancellationToken token)
    {
        try
        {
            if (offset < 0 || offset >= 10000 || offset % NetEaseQueueSession.PageSize != 0) return null;
            var context = await Task.Run(() => ReadQueueAsync(queueToken, token), token).ConfigureAwait(false);
            return token.IsCancellationRequested ? null : context?.View.Page(queueToken, offset);
        }
        catch (Exception ex) when (ex is not OutOfMemoryException) { return null; }
    }

    Task<bool> IQueuePlayer.PlayQueueItemAsync(string queueToken, string itemId, CancellationToken token) =>
        RunQueueCommandAsync(queueToken, itemId, false, token);

    Task<bool> IQueuePlayer.InsertQueueItemAsync(string queueToken, string itemId, CancellationToken token) =>
        RunQueueCommandAsync(queueToken, itemId, true, token);

    private async Task<bool> RunQueueCommandAsync(string queueToken, string itemId, bool insert, CancellationToken token)
    {
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(token);
        deadline.CancelAfter(TimeSpan.FromSeconds(22));
        lock (_sessionGate)
        {
            if (_pendingQueue != null || token.IsCancellationRequested) return false;
            _pendingQueue = deadline;
        }
        try
        {
            return await Task.Run(() => PlayQueueAsync(queueToken, itemId, insert, deadline.Token), deadline.Token)
                .ConfigureAwait(false);
        }
        catch (Exception ex) when (ex is not OutOfMemoryException) { return false; }
        finally
        {
            lock (_sessionGate) _pendingQueue = null;
        }
    }

    // 点歌期间只核对当前会话、队列和播放栏。封面解码、音量和其他能力由正常状态推送处理。
    private async Task<(QueueDescriptor? Queue, NetEaseQueue.Observation? Reading)> ObserveQueueAsync(
        Session session, long revision, string targetId, CancellationToken token)
    {
        var media = await session.TryGetMediaPropertiesAsync().AsTask(token).ConfigureAwait(false);
        var info = session.GetPlaybackInfo();
        if (media == null || info.PlaybackStatus is not (Status.Playing or Status.Paused)) return default;
        var queue = _queue.Read(revision, media.Title, media.Artist)?.Descriptor;
        if (queue?.CurrentId != targetId || info.PlaybackStatus != Status.Playing || !UseNetEaseModes(session, info))
            return (queue, null);
        var source = new NetEaseProgress.Source(revision, media.Title, media.Artist, true);
        var observed = _modes.Snapshot(revision, source);
        if (!observed.CanSeek || observed.QueueCandidate is not { } meter) return (queue, null);
        return (queue, new NetEaseQueue.Observation(media.Title, media.Artist, queue, meter, observed.Progress == meter));
    }

    private async Task<bool> PlayQueueAsync(string queueToken, string itemId, bool insert, CancellationToken token)
    {
        var context = await ReadQueueAsync(queueToken, token);
        if (context == null || context.View.Target(queueToken, itemId) is not { } target) return false;
        var (session, revision, status, view) = context;
        // 为播放器实际推进和二次确认留出时间。超时、取消后仅清理面板。
        using var dispatch = CancellationTokenSource.CreateLinkedTokenSource(token);
        dispatch.CancelAfter(TimeSpan.FromSeconds(16));
        bool Current()
        {
            if (!SameQueue(session, revision, queueToken, dispatch.Token)) return false;
            var media = session.TryGetMediaPropertiesAsync().AsTask(dispatch.Token).GetAwaiter().GetResult();
            return media != null && NetEaseQueue.Resolve(view.Songs, media.Title, media.Artist) == view.Current &&
                session.GetPlaybackInfo().PlaybackStatus == status && SameQueue(session, revision, queueToken, dispatch.Token);
        }
        var delivery = await _modes.PlayQueueAsync(view, target, insert, session, Current, dispatch.Token);
        if (delivery == null) return false;

        var expected = insert ? NetEaseDirect.InsertAfter(view, target) : view.Songs;
        string confirmedToken = queueToken;
        long fastUntil = Environment.TickCount64 + 4200;
        NetEaseQueue.Observation? first = null;
        while (SameSession(session, revision, token))
        {
            var (descriptor, sample) = await ObserveQueueAsync(session, revision, target.Id, token);
            if (descriptor is { } queue)
            {
                if (queue.CurrentId != view.Current.Id && queue.CurrentId != target.Id) return false;
                if (queue.Token != confirmedToken)
                {
                    // 插播只允许一次版本迁移，且必须精确匹配“把目标移到原曲之后”。
                    if (!insert || confirmedToken != queueToken || !_queue.Matches(revision, queue.Token, expected))
                        return false;
                    confirmedToken = queue.Token;
                    first = null;
                }
            }
            if (!insert && !_queue.IsCurrent(revision, queueToken)) return false;
            if (sample == null || descriptor?.Token != confirmedToken)
                first = null;
            else if (first == null || first.Meter.Token != sample.Meter.Token ||
                sample.Meter.Position < first.Meter.Position || sample.Meter.ReadAt - first.Meter.ReadAt > 3500)
                first = sample;
            else if (NetEaseQueue.Confirmed(view.Songs, target.Id, first, sample, delivery))
            {
                var final = await ReadQueueAsync(confirmedToken, token);
                return final != null && final.Status == Status.Playing && final.View.Current.Id == target.Id &&
                    SameQueue(session, revision, confirmedToken, token) &&
                    NetEaseQueue.Same(confirmedToken == queueToken ? view.Songs : expected, final.View.Songs);
            }
            else if (sample.Moving && !first.Moving && sample.Meter.Position > first.Meter.Position)
                first = sample;
            await Task.Delay(Environment.TickCount64 < fastUntil ? 75 : 350, token);
        }
        return false;
    }
}
