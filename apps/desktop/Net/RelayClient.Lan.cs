#if LAN_DIRECT
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Net.WebSockets;
using System.Text.Json;
using System.Threading;
using System.Threading.Channels;
using System.Threading.Tasks;

namespace Nmrc.Desktop.Net;

public sealed partial class RelayClient
{
    // A peer belongs to one authenticated mobile socket, not just to an IP address.
    private readonly ConcurrentDictionary<string, LanSession> _lan = new();
    private bool _lanEnabled;

    private sealed class LanSession
    {
        internal readonly string Id;
        internal readonly string Binding;
        internal readonly long Epoch;
        internal readonly CancellationToken Token;
        internal readonly TaskCompletionSource<string?> Answer = new(TaskCreationOptions.RunContinuationsAsynchronously);
        // Normal commands wait here in order; the receive/send loop never blocks on them.
        internal readonly Channel<LanCommand> Commands = Channel.CreateBounded<LanCommand>(
            new BoundedChannelOptions(8) { SingleReader = true, SingleWriter = true });
        private readonly CancellationTokenSource _lifetime;
        private readonly ConcurrentQueue<string> _receipts = new();
        private readonly SemaphoreSlim _wake = new(0, 1);
        private int _receiptCount;
        private string? _pendingState;
        private volatile bool _closed;
        internal volatile bool Paired;

        internal LanSession(string id, string binding, long epoch, CancellationToken connection)
        {
            Id = id;
            Binding = binding;
            Epoch = epoch;
            _lifetime = CancellationTokenSource.CreateLinkedTokenSource(connection);
            Token = _lifetime.Token;
        }

        // Closed is set before disposal so later checks never touch a disposed token source.
        internal bool Closed => _closed || Token.IsCancellationRequested;

        internal void Cancel()
        {
            _closed = true;
            try { _lifetime.Cancel(); } catch (ObjectDisposedException) { }
            Commands.Writer.TryComplete();
            Interlocked.Exchange(ref _pendingState, null);
        }

        internal void Dispose()
        {
            _lifetime.Dispose();
            _wake.Dispose();
        }

        internal bool EnqueueReceipt(string text, out bool full)
        {
            full = false;
            if (!Paired || Closed) return false;
            if (Interlocked.Increment(ref _receiptCount) > 32)
            {
                Interlocked.Decrement(ref _receiptCount);
                full = true;
                return false;
            }
            _receipts.Enqueue(text);
            Signal();
            return true;
        }

        internal bool TryDequeueReceipt(out string text)
        {
            if (_receipts.TryDequeue(out text!))
            {
                Interlocked.Decrement(ref _receiptCount);
                return true;
            }
            text = string.Empty;
            return false;
        }

        internal bool EnqueueState(string text)
        {
            if (!Paired || Closed) return false;
            Interlocked.Exchange(ref _pendingState, text);
            Signal();
            return true;
        }

        internal string? TakeState() => Interlocked.Exchange(ref _pendingState, null);

        internal void Signal()
        {
            try
            {
                if (_wake.CurrentCount == 0) _wake.Release();
            }
            catch (SemaphoreFullException) { }
            catch (ObjectDisposedException) { }
        }

        internal Task<bool> WaitWakeAsync(int timeoutMs, CancellationToken token)
            => _wake.WaitAsync(timeoutMs, token);
    }

    private sealed record LanCommand(string WireJson, string CommandId, long IssuedAt, CommandOrigin Origin);

    private bool IsBound(LanSession peer) =>
        !peer.Closed && _lanEnabled && IsCloud && _cloudEpoch == peer.Epoch &&
        Volatile.Read(ref _liveConnection) != 0 &&
        _socket?.State == WebSocketState.Open && State == ConnectionState.Connected &&
        _lan.TryGetValue(peer.Id, out var active) && active == peer;

    // Direct control also requires fresh cloud contact: a blocked/revoked cloud session cannot
    // keep authorizing LAN commands just because the two hosts share a network.
    private bool IsCurrent(LanSession peer) =>
        IsBound(peer) && Environment.TickCount64 - Interlocked.Read(ref _lastReceived) <= 35000;

    private void CloseLan(string? bindingId = null)
    {
        foreach (var peer in _lan.Values)
            if (bindingId == null || peer.Binding == bindingId) DropLan(peer.Id);
    }

    private void DropLan(string id)
    {
        if (!_lan.TryRemove(id, out var peer)) return;
        AppService.Log($"LAN: drop peer={id} paired={peer.Paired}");
        peer.Paired = false;
        peer.Answer.TrySetResult(null);
        peer.Cancel();
        CancelPendingForSession(peer, IsBindingRevoked(peer.Binding) ? "授权已撤销" : "直连已关闭");
        while (peer.Commands.Reader.TryRead(out _)) { }
    }

    private void SignalLan(string json)
    {
        if (!IsCloud || !_lanEnabled || ConnectionToken.IsCancellationRequested) return;
        using var doc = JsonDocument.Parse(json);
        var root = doc.RootElement;
        if (!root.TryGetProperty("peerId", out var p) || p.GetString() is not { Length: > 0 and <= 128 } id) return;
        switch (root.GetProperty("type").GetString())
        {
            case "lan.open" when _lan.Count < 4:
                var binding = root.GetProperty("bindingId").GetString();
                AppService.Log($"LAN: open peer={id} binding={(binding is { Length: > 0 } b ? b[..Math.Min(8, b.Length)] : "-")} active={_lan.Count}");
                if (string.IsNullOrEmpty(binding) || _revokedBindings.ContainsKey(binding)) return;
                var peer = new LanSession(id, binding, _cloudEpoch, ConnectionToken);
                if (_lan.TryAdd(id, peer)) _ = Task.Run(() => RunLanAsync(peer));
                else peer.Dispose();
                break;
            case "lan.answer":
                AppService.Log($"LAN: answer peer={id} found={_lan.ContainsKey(id)}");
                if (_lan.TryGetValue(id, out var target))
                    target.Answer.TrySetResult(root.GetProperty("sdp").GetString());
                break;
            case "lan.close":
                AppService.Log($"LAN: remote-close peer={id}");
                DropLan(id);
                break;
        }
    }

    private async Task RunLanAsync(LanSession session)
    {
        try { await RunLanCoreAsync(session); }
        catch (Exception ex) { Debug.WriteLine("LAN task failed: " + ex.GetType().Name); }
    }

    private async Task RunLanCoreAsync(LanSession session)
    {
        var token = session.Token;
        LanPeer? peer = null;
        Task? consumer = null;
        try
        {
            peer = new LanPeer();
            string? offer = null;
            for (int attempt = 0; attempt < 15 && IsCurrent(session); ++attempt)
            {
                await Task.Delay(100, token);
                offer = peer.Offer();
                if (offer != null) break;
            }
            if (offer == null || !IsCurrent(session) ||
                !await TrySendAsync(new { type = "desktop.lan.offer", peerId = session.Id, sdp = offer }))
            {
                AppService.Log($"LAN: offer-failed peer={session.Id} hasOffer={offer != null} current={IsCurrent(session)}");
                return;
            }
            AppService.Log($"LAN: offer-sent peer={session.Id} bytes={offer.Length} candidates={offer.Split("a=candidate:").Length - 1}");
            string? answer;
            try { answer = await session.Answer.Task.WaitAsync(TimeSpan.FromSeconds(10), token); }
            catch (TimeoutException) { AppService.Log($"LAN: answer-timeout peer={session.Id}"); throw; }
            if (answer == null || !IsCurrent(session) || !peer.Answer(answer))
            {
                AppService.Log($"LAN: answer-rejected peer={session.Id} null={answer == null} current={IsCurrent(session)}");
                return;
            }
            AppService.Log($"LAN: answer-applied peer={session.Id}");

            // Native peer handle stays exclusive to this loop. Commands run on a separate consumer.
            consumer = RunLanConsumerAsync(session);

            long lastPing = Environment.TickCount64, window = lastPing;
            int commands = 0;
            long connectStarted = Environment.TickCount64;
            while (IsCurrent(session) && Environment.TickCount64 - lastPing < 8000)
            {
                if (peer.Closed)
                {
                    AppService.Log($"LAN: peer-closed peer={session.Id} paired={session.Paired} elapsedMs={Environment.TickCount64 - connectStarted}");
                    return;
                }
                if (!peer.Open)
                {
                    await session.WaitWakeAsync(25, token);
                    continue;
                }
                if (!session.Paired)
                    AppService.Log($"LAN: peer-open peer={session.Id} elapsedMs={Environment.TickCount64 - connectStarted} private={peer.PrivatePeer()}");
                if (!peer.PrivatePeer())
                {
                    AppService.Log($"LAN: non-private-peer peer={session.Id}");
                    return;
                }
                // Network addresses only establish reachability. No control during a stale cloud session.
                if (Environment.TickCount64 - Interlocked.Read(ref _lastReceived) > 35000) return;

                // Receipts go before at-most-one pending snapshot; neither waits for command execution.
                while (session.TryDequeueReceipt(out var receipt))
                    if (!peer.Send(receipt)) return;
                if (session.TakeState() is { } state && !peer.Send(state)) return;

                int drained = 0;
                while (drained++ < 32 && peer.Read() is { } message)
                {
                    if (message == "ping")
                    {
                        lastPing = Environment.TickCount64;
                        session.Paired = true;
                        if (!peer.Send("pong")) return;
                        continue;
                    }
                    if (Environment.TickCount64 - window > 1000)
                    {
                        window = Environment.TickCount64;
                        commands = 0;
                    }
                    if (!session.Paired || ++commands > 10) return;
                    if (!await HandleLanCommandAsync(session, message)) return;
                }
                await session.WaitWakeAsync(25, token);
            }
        }
        catch (OperationCanceledException) { }
        catch (Exception ex)
        {
            // An unavailable native library or an unsupported network must never tear down cloud control.
            AppService.Log($"LAN: task-error peer={session.Id} {ex.GetType().Name}: {ex.Message}");
            Debug.WriteLine("LAN unavailable: " + ex.GetType().Name);
        }
        finally
        {
            bool notify = IsBound(session);
            if (notify)
            {
                DropLan(session.Id);
            }
            else if (_lan.TryGetValue(session.Id, out var active) && ReferenceEquals(active, session))
            {
                DropLan(session.Id);
            }
            session.Cancel();
            CancelPendingForSession(session, IsBindingRevoked(session.Binding) ? "授权已撤销" : "直连已关闭");
            while (session.Commands.Reader.TryRead(out _)) { }
            // Dispose only on the owning loop, before waiting for an in-flight slow command to finish.
            peer?.Dispose();
            Task? closeTask = notify
                ? TrySendAsync(new { type = "desktop.lan.close", peerId = session.Id }) : null;
            if (consumer is not null) await SafeAwait(consumer);
            if (closeTask is not null) await SafeAwait(closeTask);
            session.Dispose();
        }
    }

    private async Task<bool> HandleLanCommandAsync(LanSession session, string message)
    {
        string id;
        string name;
        long issuedAt;
        int? volume;
        try
        {
            using var doc = JsonDocument.Parse(message, new JsonDocumentOptions { MaxDepth = 4 });
            var root = doc.RootElement;
            if (root.GetProperty("type").GetString() != "mobile.command") return true;
            var input = root.GetProperty("command");
            string? parsedName = input.GetProperty("name").GetString();
            if (parsedName is not ("play" or "pause" or "playPause" or "next" or "previous" or "toggleMute" or "setVolume"))
                return true;
            name = parsedName;
            string? candidate = input.GetProperty("commandId").GetString();
            if (candidate is null || (!Guid.TryParseExact(candidate, "D", out _) && !Guid.TryParseExact(candidate, "N", out _)))
                return true;
            id = candidate;
            issuedAt = input.GetProperty("issuedAt").GetInt64();
            volume = name == "setVolume" ? input.GetProperty("volume").GetInt32() : null;
            if (volume is < 0 or > 100) return true;
        }
        catch (Exception ex) when (ex is JsonException or InvalidOperationException or KeyNotFoundException or FormatException)
        {
            return false; // Malformed peer payload closes the channel.
        }

        (bool Ok, string? Error, long At) completed = default;
        bool duplicate, hasResult = false;
        TaskCompletionSource<(bool Ok, string? Error, long At)>? pending = null;
        var origin = new CommandOrigin { IsLan = true, Peer = session, Epoch = session.Epoch, CommandId = id, BindingId = session.Binding };
        lock (_cloudResults)
        {
            duplicate = !_cloudReceived.Add(id);
            if (duplicate)
            {
                hasResult = _cloudResults.TryGetValue(id, out completed);
                if (!hasResult && _cloudPending.TryGetValue(id, out var pendingEntry))
                    pending = pendingEntry.Completion;
            }
            else
            {
                if (_cloudPending.TryGetValue(id, out var stalePending))
                    FinalizePendingLocked(id, stalePending,
                        (false, "指令已取消", DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()));
                _cloudPending[id] = new PendingCommand
                {
                    CommandId = id, Origin = origin,
                    DeadlineTick = Environment.TickCount64 + 5000 + PendingCommandGraceMs,
                };
            }
        }
        if (!duplicate) EnsureMaintenance();
        if (duplicate)
        {
            if (pending is not null) ReportDuplicateWhenReady(origin, id, pending);
            else if (hasResult)
                await ReportBoundResultAsync(origin, id, completed.Ok, completed.Error, completed.At);
            return true;
        }

        long now = CloudNow();
        // Never forward arbitrary peer messages into the desktop command router.
        string wire = JsonSerializer.Serialize(new
        {
            type = MessageTypes.CommandRelay, epoch = session.Epoch, deadline = now + 5000,
            command = new { commandId = id, name, issuedAt, volume }
        });
        if (!session.Commands.Writer.TryWrite(new LanCommand(wire, id, issuedAt, origin)))
        {
            await ReportBoundResultAsync(origin, id, false, "桌面执行队列已满，请稍后重试",
                DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
        }
        return true;
    }

    private async Task RunLanConsumerAsync(LanSession session)
    {
        var token = session.Token;
        try
        {
            while (await session.Commands.Reader.WaitToReadAsync(token))
            {
                while (session.Commands.Reader.TryRead(out var command))
                {
                    await ExecuteLanCommandAsync(session, command, token);
                }
            }
        }
        catch (OperationCanceledException) { }
        catch (Exception ex)
        {
            Debug.WriteLine("LAN command failed: " + ex.GetType().Name);
            DropLan(session.Id);
        }
    }

    private async Task ExecuteLanCommandAsync(LanSession session, LanCommand command, CancellationToken token)
    {
        // Share one serial entry with cloud commands; a revoked peer cancels while waiting.
        await _commandGate.WaitAsync(token);
        try
        {
            if (!IsCurrent(session) || session.Closed || !session.Paired)
            {
                CompletePendingFailure(command.Origin, "授权已失效");
                return;
            }
            if (Environment.TickCount64 - Interlocked.Read(ref _lastReceived) > 35000)
            {
                CompletePendingFailure(command.Origin, "云端连接已失效");
                return;
            }
            long now = CloudNow();
            if (command.IssuedAt < now - 5000 || command.IssuedAt > now + 5000)
            {
                await ReportBoundResultAsync(command.Origin, command.CommandId, false, "指令已过期或连接已变更",
                    DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
                return;
            }
            await ExecuteWithOriginAsync(command.Origin, command.WireJson);
        }
        finally { _commandGate.Release(); }
    }

    private void CancelPendingForSession(LanSession session, string reason)
    {
        long nowMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        lock (_cloudResults)
        {
            foreach (var pair in _cloudPending.ToArray())
            {
                var entry = pair.Value;
                if (entry.Started || entry.Origin is not { IsLan: true } origin ||
                    !ReferenceEquals(origin.Peer, session)) continue;
                FinalizePendingLocked(pair.Key, entry, (false, reason, nowMs));
            }
        }
    }

    private void PublishLanState(object state)
    {
        if (_lan.IsEmpty) return;
        var update = JsonSerializer.Serialize(new { type = "state.update", state, epoch = _cloudEpoch });
        foreach (var session in _lan.Values)
            if (IsCurrent(session) && session.Paired) session.EnqueueState(update);
    }
}
#endif
