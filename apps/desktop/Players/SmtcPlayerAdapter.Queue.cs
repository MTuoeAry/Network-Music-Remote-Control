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

    private bool SameQueue(Session session, long revision, string queueToken, CancellationToken token)
    {
        if (token.IsCancellationRequested || _disposed || _pollCts?.IsCancellationRequested != false) return false;
        AttachCurrentSession();
        return ReferenceEquals(session, _session) && revision == Interlocked.Read(ref _selectionRevision) &&
            IsQueueSource(session) && _queue.IsCurrent(revision, queueToken);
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

    async Task<bool> IQueuePlayer.PlayQueueItemAsync(string queueToken, string itemId, CancellationToken token)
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
            return await Task.Run(() => PlayQueueAsync(queueToken, itemId, deadline.Token), deadline.Token)
                .ConfigureAwait(false);
        }
        catch (Exception ex) when (ex is not OutOfMemoryException) { return false; }
        finally
        {
            lock (_sessionGate) _pendingQueue = null;
        }
    }

    private async Task<bool> PlayQueueAsync(string queueToken, string itemId, CancellationToken token)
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
        var row = await _modes.PlayQueueAsync(view, target, Current, dispatch.Token);
        if (row == null) return false;

        long fastUntil = Environment.TickCount64 + 4200;
        PlaybackSnapshot? first = null;
        while (SameQueue(session, revision, queueToken, token))
        {
            var sample = await GetSnapshotAsync(token).WaitAsync(token);
            if (sample?.Queue is { } queue && (queue.Token != queueToken ||
                (queue.CurrentId != view.Current.Id && queue.CurrentId != target.Id))) return false;
            if (sample?.Queue?.Token != queueToken || sample.Queue.CurrentId != target.Id ||
                sample.Status != "playing" || sample.SeekToken == null || sample.Position == null)
                first = null;
            else if (first == null || first.SeekToken != sample.SeekToken)
                first = sample;
            else if (NetEaseQueue.Confirmed(view.Songs, target.Id, first, sample, row))
            {
                var final = await ReadQueueAsync(queueToken, token);
                return final != null && final.Status == Status.Playing && final.View.Current.Id == target.Id &&
                    SameQueue(session, revision, queueToken, token);
            }
            await Task.Delay(Environment.TickCount64 < fastUntil ? 75 : 350, token);
        }
        return false;
    }
}
