using System.Net.WebSockets;
using System.Text;
using Nmrc.Desktop.Net;

internal static class RelayRecoveryChecks
{
    public static async Task RunAsync()
    {
        int attempt = RelayClient.NextReconnectAttempt(0, ConnectionState.Connecting);
        if (attempt != 1 || RelayClient.NextReconnectAttempt(attempt, ConnectionState.Reconnecting) != 2 ||
            RelayClient.NextReconnectAttempt(7, ConnectionState.Connected) != 1)
            throw new Exception("Relay backoff must count only consecutive failed handshakes");
        Console.WriteLine("PASS: a successful relay handshake resets previous reconnect failures");

        // 用 .NET 自己的 WebSocket 实现生成分帧，读写都在内存中，不访问中转服务。
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        using var wire = new MemoryStream();
        using var sender = WebSocket.CreateFromStream(wire, true, null, Timeout.InfiniteTimeSpan);
        const string text = "云端🎵";
        var bytes = Encoding.UTF8.GetBytes(text);
        await sender.SendAsync(bytes.AsMemory(0, 1), WebSocketMessageType.Text, false, timeout.Token);
        await sender.SendAsync(bytes.AsMemory(1, 7), WebSocketMessageType.Text, false, timeout.Token);
        await sender.SendAsync(bytes.AsMemory(8), WebSocketMessageType.Text, true, timeout.Token);
        var limit = new byte[RelayClient.MaxMessageBytes];
        await sender.SendAsync(limit.AsMemory(), WebSocketMessageType.Text, true, timeout.Token);
        var chunk = Encoding.UTF8.GetBytes(new string('云', 30_000));
        for (int i = 0; i < 3; i++)
            await sender.SendAsync(chunk.AsMemory(), WebSocketMessageType.Text, i == 2, timeout.Token);
        await sender.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, "", timeout.Token);
        wire.Position = 0;
        using var receiver = WebSocket.CreateFromStream(wire, false, null, Timeout.InfiniteTimeSpan);
        var received = new List<string>();
        try
        {
            await RelayClient.ReceiveLoopAsync(receiver, message =>
            {
                received.Add(message);
                return Task.CompletedTask;
            }, timeout.Token);
            throw new Exception("Relay accepted a fragmented message larger than the byte limit");
        }
        catch (InvalidOperationException ex) when (ex.Message == "服务端消息过大") { }
        if (received.Count != 2 || received[0] != text || received[1].Length != limit.Length)
            throw new Exception("Fragmented Unicode or a message exactly at the byte limit failed");
        Console.WriteLine("PASS: split Chinese and emoji decode once per message and UTF-8 byte limits hold across frames");
    }
}
