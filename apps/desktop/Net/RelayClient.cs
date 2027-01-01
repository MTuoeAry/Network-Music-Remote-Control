using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Channels;
using System.Threading.Tasks;
using System.Net.Sockets;
using System.Diagnostics;

namespace Nmrc.Desktop.Net;

/// <summary>服务端消息类型常量，与 packages/protocol 保持一致。</summary>
public static class MessageTypes
{
    public const string HelloAck = "hello.ack";
    public const string PairOffer = "pair.offer";
    public const string StateUpdate = "state.update";
    public const string QueuePreview = "queue.preview";
    public const string CommandRelay = "command.relay";
    public const string StateRequest = "state.request";
    public const string BindingsList = "bindings.list";
    public const string PresenceUpdate = "presence.update";
    public const string Revoked = "revoked";
    public const string BindingRevoked = "binding.revoked";
    public const string Ping = "ping";
    public const string Error = "error";
}

/// <summary>连接状态。</summary>
public enum ConnectionState
{
    Disconnected,
    Connecting,
    Connected,
    Reconnecting,
}

/// <summary>
/// 与中转后端的 WebSocket 连接。
/// </summary>
/// <remarks>
/// 桌面端主动出站连接，因此用户无需公网 IP、无需端口映射、无需 VPN。
/// 断线后按指数退避自动重连，恢复后由上层重新上报当前状态。
/// </remarks>
public sealed partial class RelayClient : IAsyncDisposable
{
    private const string SubProtocol = "nmrc.v1";
    internal const int MaxMessageBytes = 256 * 1024;

    private readonly Uri _serverUri;
    private readonly string _deviceId;
    private readonly string _deviceToken;
    private readonly string _deviceName;
    private readonly string _clientVersion;

    private ClientWebSocket? _socket;
    private CancellationTokenSource? _cts;
    private Task? _receiveTask;
    private Task? _heartbeatTask;
    private bool _disposed;
    private readonly SemaphoreSlim _sendGate = new(1, 1);
    // Cloud and LAN commands share one serial execution gate so AppService's timing
    // baseline and read-back state are never written by two commands at once.
    private readonly SemaphoreSlim _commandGate = new(1, 1);
    // Maps the currently executing command to the peer/connection that issued it.
    private readonly ConcurrentDictionary<string, CommandOrigin> _activeOrigins = new();
    private readonly Channel<CloudCommand> _cloudCommands = Channel.CreateBounded<CloudCommand>(
        new BoundedChannelOptions(32) { SingleReader = true, SingleWriter = true });
    private readonly CancellationTokenSource _workerCts = new();
    private readonly object _cloudWorkerGate = new();
    private Task? _cloudWorkerTask;
    private long _connectionSequence;
    private long _liveConnection;
    private readonly Dictionary<string, (bool Ok, string? Error, long At)> _cloudResults = new();
    private readonly Dictionary<string, TaskCompletionSource<(bool Ok, string? Error, long At)>> _cloudPending = new();
    // Revoked binding IDs apply to every build, not only the optional LAN build.
    private readonly ConcurrentDictionary<string, byte> _revokedBindings = new();
    private Task? _playQueueTask;
    internal CancellationToken ConnectionToken => _cts?.Token ?? new CancellationToken(true);
    private readonly HashSet<string> _cloudReceived = new();
    private readonly object _pairGate = new();
    private readonly Dictionary<string, TaskCompletionSource<bool>> _pairConfirmations = new();
    private readonly Stopwatch _cloudClock = new();
    private readonly Stopwatch _helloClock = new();
    private long _cloudServerTime;
    private long _cloudEpoch;
    private long _lastReceived;
    public bool IsCloud { get; private set; }
    public bool HasActiveSubscribers { get; private set; }

    // Binds a receipt to the connection (or LAN peer), epoch and command that produced it.
    private sealed class CommandOrigin
    {
        internal bool IsLan { get; init; }
        internal required string CommandId { get; init; }
        internal required long Epoch { get; init; }
        internal object? Peer { get; init; }
        internal ClientWebSocket? Socket { get; init; }
        internal string? BindingId { get; init; }
        internal long ConnectionGeneration { get; init; }
    }

    private sealed record CloudCommand(string Json, long Deadline, CommandOrigin Origin);

    private long CloudNow() => _cloudServerTime + _cloudClock.ElapsedMilliseconds;

    /// <summary>重连退避上限。</summary>
    private static readonly TimeSpan MaxReconnectDelay = TimeSpan.FromSeconds(30);

    public ConnectionState State { get; private set; } = ConnectionState.Disconnected;
    public string? LastError { get; private set; }
    public DateTimeOffset? LastConnectedAt { get; private set; }

    /// <summary>收到需要上层处理的消息（JSON 文本）。</summary>
    public event Func<string, Task>? MessageReceived;

    /// <summary>连接状态变化。</summary>
    public event EventHandler<ConnectionState>? StateChanged;

    /// <summary>绑定凭证已签发。</summary>
    public event EventHandler<(string Code, string Url, long ExpiresAt)>? PairOfferReceived;
    public event EventHandler<(string RequestId, string ClientName, string VerifyCode, long ExpiresAt)>? PairConfirmationRequested;

    /// <summary>发生致命错误（凭证失效等），不应继续重连。</summary>
    public event EventHandler<string>? FatalError;

    public RelayClient(Uri serverUri, string deviceId, string deviceToken, string deviceName, string clientVersion)
    {
        _serverUri = serverUri;
        _deviceId = deviceId;
        _deviceToken = deviceToken;
        _deviceName = deviceName;
        _clientVersion = clientVersion;
    }

    // 一次已完成握手的连接结束时，又是新一轮重试；仅连续握手失败才累积退避。
    internal static int NextReconnectAttempt(int previous, ConnectionState state)
        => state == ConnectionState.Connected ? 1 : previous + 1;

    /// <summary>启动连接并保持重连，直到取消或遇到致命错误。</summary>
    public async Task RunAsync(CancellationToken cancellationToken)
    {
        int attempt = 0;

        while (!cancellationToken.IsCancellationRequested)
        {
            try
            {
                SetState(attempt == 0 ? ConnectionState.Connecting : ConnectionState.Reconnecting);
                await ConnectAndPumpAsync(cancellationToken);
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
            {
                break;
            }
            catch (FatalRelayException ex)
            {
                LastError = $"授权校验失败：{ex.Message}。请检查客户端配置。";
                SetState(ConnectionState.Disconnected);
                FatalError?.Invoke(this, ex.Message);
                return;
            }
            catch (Exception ex)
            {
                attempt = NextReconnectAttempt(attempt, State);
                LastError = DescribeFailure(ex);
                SetState(ConnectionState.Reconnecting);
                StateChanged?.Invoke(this, State);
            }

            if (cancellationToken.IsCancellationRequested) break;

            // 指数退避，避免服务端重启时雪崩
            var delay = TimeSpan.FromSeconds(Math.Min(Math.Pow(2, attempt), MaxReconnectDelay.TotalSeconds) * (0.8 + Random.Shared.NextDouble() * 0.4));
            try
            {
                await Task.Delay(delay, cancellationToken);
            }
            catch (OperationCanceledException)
            {
                break;
            }
        }

        SetState(ConnectionState.Disconnected);
    }

    private async Task ConnectAndPumpAsync(CancellationToken cancellationToken)
    {
        long generation = Interlocked.Increment(ref _connectionSequence);
        Volatile.Write(ref _liveConnection, generation);
        try { await ConnectAndPumpCoreAsync(generation, cancellationToken); }
        finally { Interlocked.CompareExchange(ref _liveConnection, 0, generation); }
    }

    private async Task ConnectAndPumpCoreAsync(long connectionGeneration, CancellationToken cancellationToken)
    {
        _socket = new ClientWebSocket();
        _socket.Options.AddSubProtocol(SubProtocol);
        _socket.Options.SetRequestHeader("Authorization", "Bearer " + _deviceToken);
        _socket.Options.SetRequestHeader("X-Nmrc-Device-Id", _deviceId);
        _socket.Options.KeepAliveInterval = TimeSpan.FromSeconds(30);
        _socket.Options.CollectHttpResponseDetails = true;
        IsCloud = false;
        HasActiveSubscribers = false;
        _lastReceived = Environment.TickCount64;

        using var connectTimeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        connectTimeout.CancelAfter(TimeSpan.FromSeconds(10));
        try { await _socket.ConnectAsync(_serverUri, connectTimeout.Token); }
        catch (WebSocketException) when (_socket.HttpStatusCode == System.Net.HttpStatusCode.Unauthorized)
        { await CloseSocketAsync(); throw new FatalRelayException("设备凭证无效或已被撤销"); }
        catch { await CloseSocketAsync(); throw; }

        // 握手
        _helloClock.Restart();
        try { await SendAsync(new
        {
            type = "desktop.hello",
            protocolVersion = 1,
            deviceId = _deviceId,
            deviceToken = _deviceToken,
            clientVersion = _clientVersion,
            deviceName = _deviceName,
        }, cancellationToken); }
        catch { await CloseSocketAsync(); throw; }

        _cts?.Dispose();
        _cts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);

        _receiveTask = ReceiveLoopAsync(_socket, HandleMessageAsync, _cts.Token);
        _heartbeatTask = HeartbeatLoopAsync(_cts.Token);

        try
        {
            // Observe the completed task before cleanup: swallowing its fatal
            // authorization exception would reconnect forever after revocation.
            var completed = await Task.WhenAny(_receiveTask, _heartbeatTask);
            await completed;
        }
        finally
        {
            // Invalidate queued commands and LAN peers before any cleanup await.
            Interlocked.CompareExchange(ref _liveConnection, 0, connectionGeneration);
            _cts.Cancel();
#if LAN_DIRECT
            _lanEnabled = false;
            CloseLan();
#endif
            await SafeAwait(_receiveTask);
            await SafeAwait(_playQueueTask);
            _playQueueTask = null;
            await SafeAwait(_heartbeatTask);
            await CloseSocketAsync();
        }

        throw new InvalidOperationException("连接已断开");
    }

    private static async Task SafeAwait(Task? task)
    {
        if (task is null) return;
        try
        {
            await task;
        }
        catch
        {
            // 忽略关闭过程中的异常
        }
    }

    internal static async Task ReceiveLoopAsync(WebSocket socket, Func<string, Task> handleMessage, CancellationToken token)
    {
        // 一个 UTF-8 字符可以跨多帧。保留一个额外字节，区分刚好达到上限的空尾帧与越界。
        var buffer = new byte[MaxMessageBytes + 1];
        while (!token.IsCancellationRequested && socket.State == WebSocketState.Open)
        {
            int count = 0;
            ValueWebSocketReceiveResult result;
            do
            {
                result = await socket.ReceiveAsync(buffer.AsMemory(count), token);
                if (result.MessageType == WebSocketMessageType.Close) return;
                count += result.Count;
                if (count > MaxMessageBytes) throw new InvalidOperationException("服务端消息过大");
            }
            while (!result.EndOfMessage);

            await handleMessage(Encoding.UTF8.GetString(buffer, 0, count));
        }
    }

    private Task HandleMessageAsync(string json)
    {
        Interlocked.Exchange(ref _lastReceived, Environment.TickCount64);
#if LAN_DIRECT
        if (TryReadType(json) is "lan.open" or "lan.answer" or "lan.close")
        {
            SignalLan(json);
            return Task.CompletedTask;
        }
#endif
        return HandleMessageCoreAsync(json);
    }

    private async Task HandleMessageCoreAsync(string json)
    {
        string? type = TryReadType(json);
        if (type == "cloud.pong") return;
        if (type == MessageTypes.BindingRevoked)
        {
            try
            {
                using var revoked = JsonDocument.Parse(json);
                if (revoked.RootElement.TryGetProperty("bindingId", out var bindingElement) &&
                    bindingElement.ValueKind == JsonValueKind.String &&
                    bindingElement.GetString() is { Length: > 0 and <= 64 } bindingId)
                {
                    _revokedBindings[bindingId] = 0;
#if LAN_DIRECT
                    CloseLan(bindingId);
#endif
                }
            }
            catch (JsonException) { }
            return;
        }
        if (type == "pair.confirmed")
        {
            using var confirmation = JsonDocument.Parse(json);
            var root = confirmation.RootElement;
            lock (_pairGate)
                if (_pairConfirmations.TryGetValue(root.GetProperty("requestId").GetString()!, out var pending))
                    pending.TrySetResult(root.GetProperty("ok").GetBoolean());
            return;
        }
        if (type == "cloud.subscription")
        {
            using var subscription = JsonDocument.Parse(json);
            HasActiveSubscribers = subscription.RootElement.GetProperty("active").GetBoolean();
            return;
        }
        if (type == "pair.pending")
        {
            using var pending = JsonDocument.Parse(json);
            var p = pending.RootElement;
            PairConfirmationRequested?.Invoke(this, (p.GetProperty("requestId").GetString()!, p.GetProperty("clientName").GetString()!, p.GetProperty("verifyCode").GetString()!, p.GetProperty("expiresAt").GetInt64()));
            return;
        }
        if (type == MessageTypes.QueuePreview)
        {
            using var hint = JsonDocument.Parse(json);
            var root = hint.RootElement;
            long now = IsCloud ? _cloudServerTime + _cloudClock.ElapsedMilliseconds : DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            if (IsCloud && (!root.TryGetProperty("epoch", out var epoch) || epoch.ValueKind != JsonValueKind.Number ||
                !epoch.TryGetInt64(out var id) || id != _cloudEpoch)) return;
            if (!root.TryGetProperty("deadline", out var until) || until.ValueKind != JsonValueKind.Number ||
                !until.TryGetInt64(out var deadline) || deadline < now || deadline > now + 5000) return;
        }
        if (type == MessageTypes.CommandRelay && IsCloud)
        {
            using var relay = JsonDocument.Parse(json);
            var r = relay.RootElement;
            var commandElement = r.GetProperty("command");
            string id = commandElement.GetProperty("commandId").GetString()!;
            string? commandName = commandElement.TryGetProperty("name", out var nameElement) ? nameElement.GetString() : null;
            string? bindingId = r.TryGetProperty("bindingId", out var bindingElement) &&
                bindingElement.ValueKind == JsonValueKind.String && bindingElement.GetString() is { Length: > 0 and <= 64 } bound
                ? bound : null;
            var origin = new CommandOrigin
            {
                IsLan = false, CommandId = id, Epoch = _cloudEpoch, Socket = _socket, BindingId = bindingId,
                ConnectionGeneration = Volatile.Read(ref _liveConnection),
            };
            long now = CloudNow();
            if (!r.TryGetProperty("epoch", out var epoch) || epoch.ValueKind != JsonValueKind.Number ||
                !epoch.TryGetInt64(out var epochValue) || epochValue != _cloudEpoch ||
                !r.TryGetProperty("deadline", out var deadlineElement) || deadlineElement.ValueKind != JsonValueKind.Number ||
                !deadlineElement.TryGetInt64(out var deadline) || deadline < now)
            {
                await ReportBoundResultAsync(origin, id, false, "指令已过期或连接已变更", DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
                return;
            }
            (bool Ok, string? Error, long At) completed = default;
            bool duplicate, hasResult = false;
            TaskCompletionSource<(bool Ok, string? Error, long At)>? pending = null;
            lock (_cloudResults)
            {
                duplicate = !_cloudReceived.Add(id);
                if (duplicate)
                {
                    hasResult = _cloudResults.TryGetValue(id, out completed);
                    if (!hasResult) _cloudPending.TryGetValue(id, out pending);
                }
            }
            if (duplicate)
            {
                if (pending is not null) ReportDuplicateWhenReady(origin, id, pending);
                else if (hasResult)
                    await ReportBoundResultAsync(origin, id, completed.Ok, completed.Error, completed.At);
                return;
            }
            lock (_cloudResults)
                _cloudPending[id] = new TaskCompletionSource<(bool Ok, string? Error, long At)>(
                    TaskCreationOptions.RunContinuationsAsynchronously);
            if (commandName is "playQueueItem" or "insertQueueItem")
            {
                if (_playQueueTask is { IsCompleted: false })
                {
                    await ReportBoundResultAsync(origin, id, false, "上一次点歌仍在确认中", DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
                    return;
                }
                _playQueueTask = RunCloudQueuePlayAsync(json, origin);
                return;
            }
            StartCloudWorker();
            if (!_cloudCommands.Writer.TryWrite(new CloudCommand(json, deadline, origin)))
            {
                await ReportBoundResultAsync(origin, id, false, "桌面执行队列已满，请稍后重试", DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
            }
            return;
        }

        switch (type)
        {
            case MessageTypes.HelloAck:
                using (var hello = JsonDocument.Parse(json))
                {
                    IsCloud = hello.RootElement.TryGetProperty("cloudVersion", out var version) && version.GetInt32() == 1;
                    if (IsCloud)
                    {
                        _cloudEpoch = hello.RootElement.GetProperty("epoch").GetInt64();
                        // Use a conservative RTT bound, not an untrusted local UTC clock.
                        _cloudServerTime = hello.RootElement.GetProperty("serverTime").GetInt64() + _helloClock.ElapsedMilliseconds;
                        _cloudClock.Restart();
                        lock (_cloudResults)
                        {
                            _cloudReceived.Clear();
                            _cloudResults.Clear();
                            foreach (var waiting in _cloudPending.Values)
                                waiting.TrySetCanceled();
                            _cloudPending.Clear();
                        }
#if LAN_DIRECT
                        _lanEnabled = hello.RootElement.TryGetProperty("lanVersion", out var lan) && lan.GetInt32() == 1 &&
                            LanPeer.Available;
#endif
                    }
                }
                LastError = null;
                LastConnectedAt = DateTimeOffset.Now;
                SetState(ConnectionState.Connected);
#if LAN_DIRECT
                if (IsCloud && _lanEnabled) await TrySendAsync(new { type = "desktop.lan.ready" });
#endif
                break;
            case MessageTypes.Ping:
                await TrySendAsync(new { type = "pong", ts = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() });
                return;

            case MessageTypes.PairOffer:
            {
                using var doc = JsonDocument.Parse(json);
                var root = doc.RootElement;
                string code = root.GetProperty("pairingCode").GetString() ?? string.Empty;
                string url = root.GetProperty("pairingUrl").GetString() ?? string.Empty;
                long expiresAt = root.GetProperty("expiresAt").GetInt64();
                PairOfferReceived?.Invoke(this, (code, url, expiresAt));
                return;
            }

            case MessageTypes.Error:
            {
                using var doc = JsonDocument.Parse(json);
                var root = doc.RootElement;
                bool fatal = root.TryGetProperty("fatal", out var fatalProp) && fatalProp.GetBoolean();
                string message = root.TryGetProperty("message", out var msgProp)
                    ? msgProp.GetString() ?? "未知错误"
                    : "未知错误";

                if (fatal)
                {
                    throw new FatalRelayException(message);
                }

                var handler = MessageReceived;
                if (handler is not null) await handler(json);
                return;
            }
        }

        var receiver = MessageReceived;
        if (receiver is null) return;
        // 后台点歌需等待播放器读回进度。保持接收循环可用，并在本次连接结束时取消和收尾。
        if (type == MessageTypes.CommandRelay)
        {
            using var relay = JsonDocument.Parse(json);
            var command = relay.RootElement.GetProperty("command");
            if (command.GetProperty("name").GetString() is "playQueueItem" or "insertQueueItem")
            {
                if (_playQueueTask is { IsCompleted: false })
                    await ReportCommandResultAsync(command.GetProperty("commandId").GetString()!, false,
                        "上一次点歌仍在确认中", DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
                else _playQueueTask = receiver(json);
                return;
            }
        }
        await receiver(json);
    }

    private void StartCloudWorker()
    {
        lock (_cloudWorkerGate)
        {
            if (_disposed || _workerCts.IsCancellationRequested || _cloudWorkerTask is { IsCompleted: false }) return;
            _cloudWorkerTask = Task.Run(RunCloudWorkerAsync);
        }
    }

    private async Task RunCloudWorkerAsync()
    {
        var token = _workerCts.Token;
        try
        {
            while (await _cloudCommands.Reader.WaitToReadAsync(token))
            {
                while (_cloudCommands.Reader.TryRead(out var work))
                {
                    try { await ExecuteCloudCommandAsync(work, token); }
                    catch (OperationCanceledException) when (token.IsCancellationRequested) { return; }
                    catch (Exception ex) { Debug.WriteLine("Cloud command failed: " + ex.GetType().Name); }
                }
            }
        }
        catch (OperationCanceledException) { }
    }

    private void ReportDuplicateWhenReady(CommandOrigin origin, string commandId,
        TaskCompletionSource<(bool Ok, string? Error, long At)> pending)
    {
        // Never block the receive loop on a slow command; the duplicate answers once its result exists.
        _ = Task.Run(async () =>
        {
            try
            {
                var completed = await pending.Task.WaitAsync(_workerCts.Token);
                await ReportBoundResultAsync(origin, commandId, completed.Ok, completed.Error, completed.At);
            }
            catch (OperationCanceledException) { }
            catch (Exception ex) { Debug.WriteLine("Duplicate receipt failed: " + ex.GetType().Name); }
        });
    }

    private async Task ExecuteCloudCommandAsync(CloudCommand work, CancellationToken token)
    {
        await _commandGate.WaitAsync(token);
        try
        {
            var origin = work.Origin;
            bool sameConnection = IsCloud && State == ConnectionState.Connected && _cloudEpoch == origin.Epoch &&
                origin.ConnectionGeneration != 0 &&
                origin.ConnectionGeneration == Volatile.Read(ref _liveConnection) &&
                ReferenceEquals(_socket, origin.Socket);
            if (!sameConnection) return;
            if (IsBindingRevoked(origin.BindingId))
            {
                CompleteSkippedCommand(origin);
                return;
            }
            if (work.Deadline < CloudNow())
            {
                await ReportBoundResultAsync(origin, origin.CommandId, false, "指令已过期或连接已变更", DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
                return;
            }
            await ExecuteWithOriginAsync(origin, work.Json);
        }
        finally { _commandGate.Release(); }
    }

    private async Task RunCloudQueuePlayAsync(string json, CommandOrigin origin)
    {
        try
        {
            if (!IsCloud || State != ConnectionState.Connected || _cloudEpoch != origin.Epoch ||
                origin.ConnectionGeneration == 0 ||
                origin.ConnectionGeneration != Volatile.Read(ref _liveConnection) ||
                !ReferenceEquals(_socket, origin.Socket)) return;
            await ExecuteWithOriginAsync(origin, json);
        }
        catch (OperationCanceledException) { }
        catch (Exception ex) { Debug.WriteLine("Cloud queue play failed: " + ex.GetType().Name); }
    }

    private bool IsBindingRevoked(string? bindingId) =>
        bindingId is { Length: > 0 } id && _revokedBindings.ContainsKey(id);

    private void CompleteSkippedCommand(CommandOrigin origin)
    {
        var skipped = (false, (string?)"授权已撤销", DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
        lock (_cloudResults)
        {
            _cloudResults[origin.CommandId] = skipped;
            if (_cloudPending.Remove(origin.CommandId, out var waiting)) waiting.TrySetResult(skipped);
        }
    }

    // 只把回执路由到发起该指令的原始连接/直连对端，迟到回执不能流入新连接。
    private async Task ExecuteWithOriginAsync(CommandOrigin origin, string json)
    {
        var receiver = MessageReceived;
        if (receiver is null) return;
        // Re-check right before execution; queued and queue-play shortcuts share this gate.
        if (IsBindingRevoked(origin.BindingId))
        {
            CompleteSkippedCommand(origin);
            return;
        }
        if (!_activeOrigins.TryAdd(origin.CommandId, origin)) return;
        try { await receiver(json); }
        finally
        {
            if (_activeOrigins.TryGetValue(origin.CommandId, out var current) && ReferenceEquals(current, origin))
                _activeOrigins.TryRemove(origin.CommandId, out _);
        }
    }

    private Task<bool> ReportBoundResultAsync(CommandOrigin origin, string commandId, bool ok, string? error, long executedAt, object? queue = null)
        => ReportCommandResultCoreAsync(origin, commandId, ok, error, executedAt, queue);

    /// <summary>读取消息 type 字段，解析失败时返回 null。</summary>
    private static string? TryReadType(string json)
    {
        try
        {
            using var doc = JsonDocument.Parse(json);
            return doc.RootElement.TryGetProperty("type", out var typeProp)
                ? typeProp.GetString()
                : null;
        }
        catch (JsonException)
        {
            return null;
        }
    }

    private static string DescribeFailure(Exception error)
    {
        for (Exception? current = error; current is not null; current = current.InnerException)
        {
            if (current is SocketException socket)
            {
                if (socket.SocketErrorCode is SocketError.HostNotFound or SocketError.NoData)
                    return "服务器地址无法解析。请检查电脑网络及服务器地址。";
                if (socket.SocketErrorCode == SocketError.ConnectionRefused)
                    return "中转服务未响应。请检查后端是否运行，或服务器地址、端口是否正确。";
            }
        }
        return "与中转服务的连接已中断，正在自动重试。请检查电脑网络及中转服务。";
    }

    private async Task HeartbeatLoopAsync(CancellationToken token)
    {
        // Legacy relays initiate pings. Cloud relays auto-respond without waking
        // a hibernating object, so clients initiate their application heartbeat.
        await Task.Delay(TimeSpan.FromSeconds(10), token);
        if (State != ConnectionState.Connected) throw new InvalidOperationException("中转授权握手超时");
        // Confirm the cloud session early so the 35s LAN freshness gate is never
        // crossed while waiting for the first periodic heartbeat.
        if (IsCloud && !await TrySendAsync(new { type = "cloud.ping" }))
            throw new InvalidOperationException("云端心跳发送失败");
        while (!token.IsCancellationRequested)
        {
            await Task.Delay(TimeSpan.FromSeconds(25), token);
            if (IsCloud)
            {
                if (Environment.TickCount64 - _lastReceived > 75_000) throw new InvalidOperationException("云端心跳超时");
                if (!await TrySendAsync(new { type = "cloud.ping" })) throw new InvalidOperationException("云端心跳发送失败");
            }
            if (_socket?.State != WebSocketState.Open)
            {
                throw new InvalidOperationException("连接已关闭");
            }
        }
    }

    /// <summary>发送消息。连接不可用时静默丢弃（由重连机制兜底）。</summary>
    public async Task<bool> TrySendAsync(object message)
    {
        // WebSocket 已打开时 hello 可能还没发出。握手确认后 AppService 会补报完整快照。
        var socket = _socket;
        if (socket?.State != WebSocketState.Open || State != ConnectionState.Connected) return false;
        try
        {
            await SendAsync(message, CancellationToken.None, socket);
            return true;
        }
        catch
        {
            return false;
        }
    }

    private async Task SendAsync(object message, CancellationToken token, ClientWebSocket? connection = null)
    {
        var socket = connection ?? _socket ?? throw new InvalidOperationException("尚未连接");
        byte[] bytes = JsonSerializer.SerializeToUtf8Bytes(message);
        using var sendTimeout = CancellationTokenSource.CreateLinkedTokenSource(token);
        sendTimeout.CancelAfter(TimeSpan.FromSeconds(8));
        await _sendGate.WaitAsync(sendTimeout.Token);
        try { await socket.SendAsync(new ArraySegment<byte>(bytes), WebSocketMessageType.Text, true, sendTimeout.Token); }
        catch (OperationCanceledException) { socket.Abort(); throw; }
        finally { _sendGate.Release(); }
    }

    /// <summary>申请绑定二维码凭证。</summary>
    public Task<bool> RequestPairingAsync() => TrySendAsync(new { type = "desktop.pair.request" });

    /// <summary>上报播放状态。</summary>
    public Task<bool> ReportStateAsync(object state)
    {
#if LAN_DIRECT
        PublishLanState(state);
#endif
        return TrySendAsync(new { type = "desktop.state", state });
    }

    /// <summary>回传指令执行结果。</summary>
    public Task<bool> ReportCommandResultAsync(string commandId, bool ok, string? error, long executedAt, object? queue = null)
    {
        CommandOrigin? bound = _activeOrigins.TryGetValue(commandId, out var origin) ? origin : null;
        return ReportCommandResultCoreAsync(bound, commandId, ok, error, executedAt, queue);
    }

    private Task<bool> ReportCommandResultCoreAsync(CommandOrigin? bound, string commandId, bool ok, string? error, long executedAt, object? queue = null)
    {
        if (IsCloud)
        {
            lock (_cloudResults)
            {
                if (_cloudResults.Count > 4096) { _cloudResults.Clear(); _cloudReceived.Clear(); }
                // 去重表只保存指令结果，不保留用户的歌单。
                var stored = queue is null ? (ok, error, executedAt) : (false, "请重新读取队列", executedAt);
                _cloudResults[commandId] = stored;
                if (_cloudPending.Remove(commandId, out var waiting)) waiting.TrySetResult(stored);
            }
        }
        object result = queue is null ? new { commandId, ok, error, executedAt }
            : new { commandId, ok, error, executedAt, queue };
#if LAN_DIRECT
        if (bound is { IsLan: true })
        {
            // Only the originating LAN peer, epoch and command may receive this receipt.
            if (bound.CommandId != commandId || bound.Peer is not LanSession peer || bound.Epoch != peer.Epoch ||
                !IsCurrent(peer) || !peer.Paired) return Task.FromResult(false);
            string receipt = JsonSerializer.Serialize(new { type = "command.result", result, epoch = bound.Epoch });
            if (peer.EnqueueReceipt(receipt, out bool full)) return Task.FromResult(true);
            if (full) DropLan(peer.Id);
            return Task.FromResult(false);
        }
#endif
        if (bound is not null)
        {
            // A late receipt must not be sent on a replaced connection or a newer epoch.
            if (bound.CommandId != commandId || IsCloud == false || bound.Epoch != _cloudEpoch ||
                bound.ConnectionGeneration == 0 ||
                bound.ConnectionGeneration != Volatile.Read(ref _liveConnection) ||
                State != ConnectionState.Connected || !ReferenceEquals(bound.Socket, _socket))
                return Task.FromResult(false);
        }
        return TrySendAsync(new { type = "desktop.command.result", result });
    }

    public async Task<bool> ConfirmPairingAsync(string requestId, bool approve)
    {
        var confirmation = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        lock (_pairGate)
        {
            if (_pairConfirmations.ContainsKey(requestId)) return false;
            _pairConfirmations.Add(requestId, confirmation);
        }
        try
        {
            if (!await TrySendAsync(new { type = "desktop.pair.confirm", requestId, approve })) return false;
            return await confirmation.Task.WaitAsync(TimeSpan.FromSeconds(8));
        }
        catch (TimeoutException) { return false; }
        finally { lock (_pairGate) _pairConfirmations.Remove(requestId); }
    }

    /// <summary>
    /// 上报指令本地耗时（诊断用）。
    /// 只发耗时，不发时间戳，避免与手机/服务端时钟不一致时得到错误结论。
    /// </summary>
    public Task<bool> ReportCommandTimingAsync(string commandId, long execMs, long? changeMs)
        => TrySendAsync(new
        {
            type = "desktop.command.timing",
            commandId,
            execMs,
            changeMs,
        });

    /// <summary>查询已绑定的移动端列表。</summary>
    public Task<bool> RequestBindingsAsync()
        => TrySendAsync(new { type = "desktop.bindings.list" });

    /// <summary>撤销某个移动端授权。</summary>
    public Task<bool> RevokeBindingAsync(string bindingId)
    {
        // Record in all builds; only closing active LAN peers is build-specific.
        if (!string.IsNullOrEmpty(bindingId)) _revokedBindings[bindingId] = 0;
#if LAN_DIRECT
        // Reject renegotiation for a revoked binding even before the phone learns about revocation.
        CloseLan(bindingId);
#endif
        return TrySendAsync(new { type = "desktop.revoke", bindingId });
    }

    /// <summary>上传封面（base64）。服务端按内容寻址去重。</summary>
    public Task<bool> UploadCoverAsync(string coverId, string mimeType, byte[] data)
        => TrySendAsync(new
        {
            type = "desktop.cover",
            coverId,
            mimeType,
            data = Convert.ToBase64String(data),
        });

    private void SetState(ConnectionState state)
    {
        if (State == state) return;
        State = state;
        StateChanged?.Invoke(this, state);
    }

    private async Task CloseSocketAsync()
    {
        var socket = _socket;
        if (socket is null) return;
        try
        {
            if (socket.State == WebSocketState.Open)
            {
                using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(2));
                await socket.CloseAsync(WebSocketCloseStatus.NormalClosure, "closing", cts.Token);
            }
        }
        catch
        {
            // 忽略关闭异常
        }
        finally
        {
            socket.Dispose();
            _socket = null;
        }
    }

    public async ValueTask DisposeAsync()
    {
        if (_disposed) return;
        _disposed = true;

        _cts?.Cancel();
        _workerCts.Cancel();
        _cloudCommands.Writer.TryComplete();
        await SafeAwait(_playQueueTask);
        await SafeAwait(_cloudWorkerTask);
        await SafeAwait(_receiveTask);
        await SafeAwait(_heartbeatTask);
        await CloseSocketAsync();
        _workerCts.Dispose();
        _cts?.Dispose();
    }
}

/// <summary>致命错误：凭证失效等，不应继续重连。</summary>
public sealed class FatalRelayException : Exception
{
    public FatalRelayException(string message) : base(message)
    {
    }
}
