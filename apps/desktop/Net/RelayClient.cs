using System;
using System.Collections.Generic;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using System.Net.Sockets;

namespace Nmrc.Desktop.Net;

/// <summary>服务端消息类型常量，与 packages/protocol 保持一致。</summary>
public static class MessageTypes
{
    public const string HelloAck = "hello.ack";
    public const string PairOffer = "pair.offer";
    public const string StateUpdate = "state.update";
    public const string CommandRelay = "command.relay";
    public const string StateRequest = "state.request";
    public const string BindingsList = "bindings.list";
    public const string PresenceUpdate = "presence.update";
    public const string Revoked = "revoked";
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
public sealed class RelayClient : IAsyncDisposable
{
    private const string SubProtocol = "nmrc.v1";
    private const int MaxMessageBytes = 256 * 1024;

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
                attempt = 0;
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
                LastError = DescribeFailure(ex);
                SetState(ConnectionState.Reconnecting);
                StateChanged?.Invoke(this, State);
                attempt++;
            }

            if (cancellationToken.IsCancellationRequested) break;

            // 指数退避，避免服务端重启时雪崩
            var delay = TimeSpan.FromSeconds(Math.Min(Math.Pow(2, attempt), MaxReconnectDelay.TotalSeconds));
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
        _socket = new ClientWebSocket();
        _socket.Options.AddSubProtocol(SubProtocol);
        _socket.Options.KeepAliveInterval = TimeSpan.FromSeconds(30);

        await _socket.ConnectAsync(_serverUri, cancellationToken);

        // 握手
        await SendAsync(new
        {
            type = "desktop.hello",
            protocolVersion = 1,
            deviceId = _deviceId,
            deviceToken = _deviceToken,
            clientVersion = _clientVersion,
            deviceName = _deviceName,
        }, cancellationToken);

        _cts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);

        _receiveTask = ReceiveLoopAsync(_cts.Token);
        _heartbeatTask = HeartbeatLoopAsync(_cts.Token);

        await Task.WhenAny(_receiveTask, _heartbeatTask);

        // 任一循环结束即视为连接中断，触发重连
        _cts.Cancel();
        await SafeAwait(_receiveTask);
        await SafeAwait(_heartbeatTask);
        await CloseSocketAsync();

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

    private async Task ReceiveLoopAsync(CancellationToken token)
    {
        var buffer = new byte[MaxMessageBytes];
        var socket = _socket!;

        while (!token.IsCancellationRequested && socket.State == WebSocketState.Open)
        {
            var builder = new StringBuilder();
            WebSocketReceiveResult result;

            do
            {
                result = await socket.ReceiveAsync(new ArraySegment<byte>(buffer), token);

                if (result.MessageType == WebSocketMessageType.Close)
                {
                    return;
                }

                if (builder.Length + result.Count > MaxMessageBytes)
                {
                    throw new InvalidOperationException("服务端消息过大");
                }

                builder.Append(Encoding.UTF8.GetString(buffer, 0, result.Count));
            }
            while (!result.EndOfMessage);

            await HandleMessageAsync(builder.ToString());
        }
    }

    private async Task HandleMessageAsync(string json)
    {
        string? type = TryReadType(json);

        switch (type)
        {
            case MessageTypes.HelloAck:
                LastError = null;
                LastConnectedAt = DateTimeOffset.Now;
                SetState(ConnectionState.Connected);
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
        if (receiver is not null) await receiver(json);
    }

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
        // 服务端每 25 秒发 ping；此处仅监控连接存活，不主动发送
        while (!token.IsCancellationRequested)
        {
            await Task.Delay(TimeSpan.FromSeconds(35), token);
            if (_socket?.State != WebSocketState.Open)
            {
                throw new InvalidOperationException("连接已关闭");
            }
        }
    }

    /// <summary>发送消息。连接不可用时静默丢弃（由重连机制兜底）。</summary>
    public async Task<bool> TrySendAsync(object message)
    {
        if (_socket?.State != WebSocketState.Open) return false;
        try
        {
            await SendAsync(message, CancellationToken.None);
            return true;
        }
        catch
        {
            return false;
        }
    }

    private async Task SendAsync(object message, CancellationToken token)
    {
        var socket = _socket ?? throw new InvalidOperationException("尚未连接");
        byte[] bytes = JsonSerializer.SerializeToUtf8Bytes(message);
        await socket.SendAsync(new ArraySegment<byte>(bytes), WebSocketMessageType.Text, true, token);
    }

    /// <summary>申请绑定二维码凭证。</summary>
    public Task<bool> RequestPairingAsync() => TrySendAsync(new { type = "desktop.pair.request" });

    /// <summary>上报播放状态。</summary>
    public Task<bool> ReportStateAsync(object state) => TrySendAsync(new { type = "desktop.state", state });

    /// <summary>回传指令执行结果。</summary>
    public Task<bool> ReportCommandResultAsync(string commandId, bool ok, string? error, long executedAt)
        => TrySendAsync(new
        {
            type = "desktop.command.result",
            result = new { commandId, ok, error, executedAt },
        });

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
        => TrySendAsync(new { type = "desktop.revoke", bindingId });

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
        await SafeAwait(_receiveTask);
        await SafeAwait(_heartbeatTask);
        await CloseSocketAsync();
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
