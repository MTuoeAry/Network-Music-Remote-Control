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
    private readonly QueuePreview<NetEaseQueuePanel> _preview = new();
    private int _otherPanelCommands;

    void IQueuePreviewPlayer.PreviewQueue(string queueToken, int? index, CancellationToken connection)
    {
        if (index == null)
        {
            _ = _preview.StopAsync(queueToken);
            return;
        }
        lock (_sessionGate)
        {
            if (_disposed || _pendingQueue != null || _otherPanelCommands != 0 || connection.IsCancellationRequested) return;
            _preview.Offer(queueToken, index.Value, connection, async (token, serve) =>
            {
                var context = await ReadQueueAsync(queueToken, token).ConfigureAwait(false);
                if (context == null || !context.View.Descriptor.CanPlay ||
                    (uint)index.Value >= context.View.Songs.Length) return;
                var (session, revision, _, view) = context;
                NetEaseQueueControl.WithPanel(view.Songs, token, panel =>
                {
                    panel.CheckActive(view.Current);
                    bool first = true;
                    serve(panel, view.Current.Id, scroll =>
                    {
                        if (!SameQueue(session, revision, queueToken, token)) throw new OperationCanceledException();
                        if (!first || scroll.Start.Index != view.Current.Order) panel.Preview(scroll);
                        first = false;
                    });
                });
            });
        }
    }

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
        long started = Environment.TickCount64;
        lock (_sessionGate)
        {
            if (_pendingQueue != null || _otherPanelCommands != 0 || token.IsCancellationRequested)
            {
                AppService.Log($"QueuePlay: rejected pending={_pendingQueue != null} panel={_otherPanelCommands} cancelled={token.IsCancellationRequested} item={itemId} insert={insert}");
                return false;
            }
            _pendingQueue = deadline;
        }
        bool ok = false;
        try
        {
            ok = await Task.Run(() => PlayQueueAsync(queueToken, itemId, insert, deadline.Token), deadline.Token)
                .ConfigureAwait(false);
            return ok;
        }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
            AppService.Log($"QueuePlay: exception {ex.GetType().Name} item={itemId}");
            return false;
        }
        finally
        {
            _modes.FinishQueueRead();
            await _preview.StopAsync().ConfigureAwait(false);
            lock (_sessionGate) _pendingQueue = null;
            AppService.Log($"QueuePlay: {(ok ? "ok" : "failed")} item={itemId} insert={insert} elapsedMs={Environment.TickCount64 - started}");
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
        var observed = await _modes.QueueSnapshotAsync(revision, source, token).ConfigureAwait(false);
        if (!observed.CanSeek || observed.QueueCandidate is not { } meter) return (queue, null);
        return (queue, new NetEaseQueue.Observation(media.Title, media.Artist, queue, meter, observed.Progress == meter));
    }

    private async Task<bool> PlayQueueAsync(string queueToken, string itemId, bool insert, CancellationToken token)
    {
        if (insert) await _preview.StopAsync();
        else await _preview.PauseAsync(queueToken).WaitAsync(token);
        var context = await ReadQueueAsync(queueToken, token);
        if (context == null)
        {
            AppService.Log("QueuePlay: no-context");
            return false;
        }
        if (context.View.Target(queueToken, itemId) is not { } target)
        {
            AppService.Log("QueuePlay: no-target");
            return false;
        }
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
        // 高亮刷新、收起列表和真实进度采样可重叠。即使提前失败也必须等待面板清理完成。
        var dispatched = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var sending = _modes.PlayQueueAsync(view, target, insert, session, Current, dispatch.Token, _preview,
            () => dispatched.TrySetResult());
        await Task.WhenAny(sending, dispatched.Task);
        try { return await ConfirmQueueAsync(context, target, insert, sending, token); }
        finally { await sending; }
    }

    private async Task<bool> ConfirmQueueAsync(QueueContext context, NetEaseQueue.Song target, bool insert,
        Task<NetEaseDirect.Delivery?> sending, CancellationToken token)
    {
        var (session, revision, _, view) = context;
        string queueToken = view.Descriptor.Token;
        var expected = insert ? NetEaseDirect.InsertAfter(view, target) : view.Songs;
        string confirmedToken = queueToken;
        long fastUntil = Environment.TickCount64 + 4200;
        long started = Environment.TickCount64;
        var check = new NetEaseQueue.PlaybackCheck(view.Songs, target.Id);
        while (SameSession(session, revision, token))
        {
            var (descriptor, sample) = await ObserveQueueAsync(session, revision, target.Id, token);
            NetEaseDirect.Delivery? delivery = null;
            if (sending.IsCompleted)
            {
                delivery = await sending;
                if (delivery == null)
                {
                    AppService.Log("QueueConfirm: delivery-null");
                    return false;
                }
            }
            if (descriptor is { } queue)
            {
                if (queue.CurrentId != view.Current.Id && queue.CurrentId != target.Id)
                {
                    AppService.Log("QueueConfirm: current-moved");
                    return false;
                }
                if (queue.Token != confirmedToken)
                {
                    // 插播只允许一次版本迁移，且必须精确匹配“把目标移到原曲之后”。
                    if (!insert || confirmedToken != queueToken || !_queue.MatchesInsertion(revision, queue.Token, expected))
                    {
                        AppService.Log("QueueConfirm: token-changed");
                        return false;
                    }
                    confirmedToken = queue.Token;
                }
            }
            if (!insert && !_queue.IsCurrent(revision, queueToken))
            {
                AppService.Log("QueueConfirm: queue-replaced");
                return false;
            }
            if (check.Observe(descriptor?.Token == confirmedToken ? sample : null, delivery))
            {
                var final = await ReadQueueAsync(confirmedToken, token);
                bool done = final != null && final.Status == Status.Playing && final.View.Current.Id == target.Id &&
                    SameQueue(session, revision, confirmedToken, token) &&
                    NetEaseQueue.Same(confirmedToken == queueToken ? view.Songs : expected, final.View.Songs, allowShuffleChange: insert);
                if (!done) AppService.Log("QueueConfirm: final-state-mismatch");
                return done;
            }
            var delay = Task.Delay(Environment.TickCount64 < fastUntil ? 60 : 350, token);
            if (delivery == null) await Task.WhenAny(sending, delay);
            else await delay;
        }
        AppService.Log($"QueueConfirm: ended-without-confirm elapsedMs={Environment.TickCount64 - started}");
        return false;
    }
}
