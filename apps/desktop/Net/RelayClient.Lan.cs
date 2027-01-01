#if LAN_DIRECT
using System;
using System.Collections.Concurrent;
using System.Diagnostics;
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
    private readonly AsyncLocal<LanSession?> _lanSender = new();
    private readonly SemaphoreSlim _lanCommands = new(1, 1);
    private bool _lanEnabled;

    private sealed class LanSession(string id, string binding, long epoch, CancellationToken lifetime)
    {
        internal readonly string Id = id;
        internal readonly string Binding = binding;
        internal readonly long Epoch = epoch;
        internal readonly CancellationToken Lifetime = lifetime;
        internal readonly TaskCompletionSource<string?> Answer = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal readonly Channel<string> Outgoing = Channel.CreateBounded<string>(32);
        internal volatile bool Paired;

        internal bool Enqueue(string text) => Paired && !Lifetime.IsCancellationRequested && Outgoing.Writer.TryWrite(text);
    }

    private bool IsCurrent(LanSession peer) =>
        !peer.Lifetime.IsCancellationRequested && _lanEnabled && _cloudEpoch == peer.Epoch &&
        _socket?.State == WebSocketState.Open && State == ConnectionState.Connected &&
        _lan.TryGetValue(peer.Id, out var active) && active == peer;

    private void CloseLan(string? bindingId = null)
    {
        foreach (var peer in _lan.Values)
            if (bindingId == null || peer.Binding == bindingId) DropLan(peer.Id);
    }

    private void DropLan(string id)
    {
        if (!_lan.TryRemove(id, out var peer)) return;
        peer.Paired = false;
        peer.Answer.TrySetResult(null);
        peer.Outgoing.Writer.TryComplete();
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
                if (string.IsNullOrEmpty(binding)) return;
                var peer = new LanSession(id, binding, _cloudEpoch, ConnectionToken);
                if (_lan.TryAdd(id, peer)) _ = Task.Run(() => RunLanAsync(peer));
                break;
            case "lan.answer":
                if (_lan.TryGetValue(id, out var target))
                    target.Answer.TrySetResult(root.GetProperty("sdp").GetString());
                break;
            case "lan.close":
                DropLan(id);
                break;
        }
    }

    private async Task RunLanAsync(LanSession session)
    {
        var token = session.Lifetime;
        try
        {
            using var peer = new LanPeer();
            string? offer = null;
            for (int attempt = 0; attempt < 15 && IsCurrent(session); ++attempt)
            {
                await Task.Delay(100, token);
                offer = peer.Offer();
                if (offer != null) break;
            }
            if (offer == null || !IsCurrent(session) ||
                !await TrySendAsync(new { type = "desktop.lan.offer", peerId = session.Id, sdp = offer })) return;
            var answer = await session.Answer.Task.WaitAsync(TimeSpan.FromSeconds(10), token);
            if (answer == null || !IsCurrent(session) || !peer.Answer(answer)) return;

            long lastPing = Environment.TickCount64, window = lastPing;
            int commands = 0;
            while (IsCurrent(session) && Environment.TickCount64 - lastPing < 8000)
            {
                await Task.Delay(25, token);
                if (!IsCurrent(session) || peer.Closed) return;
                if (!peer.Open) continue;
                if (!peer.PrivatePeer()) return;
                // Network addresses only establish reachability. No control during a stale cloud session.
                if (Environment.TickCount64 - Interlocked.Read(ref _lastReceived) > 35000) return;
                while (session.Outgoing.Reader.TryRead(out var outgoing))
                    if (!IsCurrent(session) || !peer.Send(outgoing)) return;

                if (peer.Read() is not { } message) continue;
                if (message == "ping")
                {
                    lastPing = Environment.TickCount64;
                    session.Paired = true;
                    if (!peer.Send("pong")) return;
                    continue;
                }
                if (Environment.TickCount64 - window > 1000) { window = Environment.TickCount64; commands = 0; }
                if (!session.Paired || ++commands > 10) return;
                await DispatchLanAsync(session, message);
            }
        }
        catch (OperationCanceledException) { }
        catch (Exception ex)
        {
            // An unavailable native library or an unsupported network must never tear down cloud control.
            Debug.WriteLine("LAN unavailable: " + ex.GetType().Name);
        }
        finally
        {
            if (IsCurrent(session))
            {
                DropLan(session.Id);
                await TrySendAsync(new { type = "desktop.lan.close", peerId = session.Id });
            }
        }
    }

    private async Task DispatchLanAsync(LanSession session, string message)
    {
        using var doc = JsonDocument.Parse(message, new JsonDocumentOptions { MaxDepth = 4 });
        var root = doc.RootElement;
        if (root.GetProperty("type").GetString() != "mobile.command") return;
        var input = root.GetProperty("command");
        var name = input.GetProperty("name").GetString();
        if (name is not ("play" or "pause" or "playPause" or "next" or "previous" or "toggleMute" or "setVolume")) return;
        string? id = input.GetProperty("commandId").GetString();
        if (!Guid.TryParseExact(id, "D", out _) && !Guid.TryParseExact(id, "N", out _)) return;
        long issuedAt = input.GetProperty("issuedAt").GetInt64();
        int? volume = name == "setVolume" ? input.GetProperty("volume").GetInt32() : null;
        if (volume is < 0 or > 100) return;

        await _lanCommands.WaitAsync(session.Lifetime);
        try
        {
            long now = _cloudServerTime + _cloudClock.ElapsedMilliseconds;
            if (!IsCurrent(session) || issuedAt < now - 5000 || issuedAt > now + 5000) return;
            // Never forward arbitrary peer messages into the desktop command router.
            var relay = JsonSerializer.Serialize(new {
                type = MessageTypes.CommandRelay, epoch = session.Epoch, deadline = now + 5000,
                command = new { commandId = id, name, issuedAt, volume }
            });
            _lanSender.Value = session;
            await HandleMessageCoreAsync(relay);
        }
        finally { _lanSender.Value = null; _lanCommands.Release(); }
    }

    private void PublishLanState(object state)
    {
        if (_lan.IsEmpty) return;
        var update = JsonSerializer.Serialize(new { type = "state.update", state, epoch = _cloudEpoch });
        foreach (var session in _lan.Values)
            if (IsCurrent(session) && session.Paired && !session.Enqueue(update)) DropLan(session.Id);
    }
}
#endif
