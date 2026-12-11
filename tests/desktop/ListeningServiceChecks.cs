using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using Nmrc.Desktop;
using Nmrc.Desktop.Net;
using Nmrc.Desktop.Players;

internal static class ListeningServiceChecks
{
    public static async Task RunAsync(string url)
    {
        var endpoint = new Uri(url);
        Require(endpoint.IsLoopback && endpoint.Port != 8787 && endpoint.Scheme == "ws", "isolated loopback server required");
        string root = Path.GetFullPath(Path.Combine(".temp", "listening-service-state"));
        string directory = Path.Combine(root, Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(directory);
        string timerPath = Path.Combine(directory, "sleep-timer.txt");
        var config = new ClientConfig { ServerUrl = url, DeviceId = "dev_listening", DeviceToken = "listening-desktop-fixture" };
        var player = new TimerPlayer();
        await using var service = new AppService(config, player, directory);
        try
        {
            File.WriteAllText(timerPath, DateTimeOffset.UtcNow.AddSeconds(2).ToString("O"));
            await Connect(service);
            await player.Paused.Task.WaitAsync(TimeSpan.FromSeconds(5));
            Require(player.PauseCount == 1 && !File.Exists(timerPath), "restored short timer must pause exactly once and remove its deadline");
            Console.WriteLine("PASS: restored deadline expires into one exact pause through the real desktop service");

            using var mobile = new ClientWebSocket();
            mobile.Options.AddSubProtocol("nmrc.v1");
            await mobile.ConnectAsync(endpoint, CancellationToken.None);
            await Send(mobile, new { type = "mobile.hello", protocolVersion = 1, bindingToken = "listening-mobile-fixture" });
            await Receive(mobile, message => message.GetProperty("type").GetString() == "hello.ack");

            async Task<JsonElement> Command(string name, int? minutes = null)
            {
                string id = Guid.NewGuid().ToString("N");
                var command = new Dictionary<string, object> { ["commandId"] = id, ["name"] = name, ["issuedAt"] = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() };
                if (minutes is not null) command["minutes"] = minutes.Value;
                await Send(mobile, new { type = "mobile.command", command });
                var result = await Receive(mobile, m => m.GetProperty("type").GetString() == "command.result"
                    && m.GetProperty("result").GetProperty("commandId").GetString() == id);
                return result.GetProperty("result");
            }
            DateTimeOffset Deadline() => DateTimeOffset.Parse(File.ReadAllText(timerPath));
            Require((await Command("setSleepTimer", 37)).GetProperty("ok").GetBoolean(), "custom duration accepted");
            var original = Deadline();
            Require((original - DateTimeOffset.UtcNow).TotalMinutes is > 36.8 and <= 37, "37 minutes must be scheduled on the desktop");
            var firstTick = await Receive(mobile, m => TimerSeconds(m) is > 36 * 60 and <= 37 * 60);
            int initialRemaining = TimerSeconds(firstTick)!.Value;
            await Receive(mobile, m => TimerSeconds(m) is { } remaining && remaining < initialRemaining && remaining > 36 * 60);
            Console.WriteLine("PASS: real desktop countdown decreases without player state events or a phone-side estimated clock");
            Require((await Command("extendSleepTimer", 10)).GetProperty("ok").GetBoolean(), "extension accepted");
            Require(Deadline() == original.AddMinutes(10), "extension must add exactly ten minutes to the persisted deadline");
            Require((await Command("extendSleepTimer", 10)).GetProperty("ok").GetBoolean() && Deadline() == original.AddMinutes(20), "repeated extensions accumulate without rounding");
            var snapshot = await Receive(mobile, m => m.GetProperty("type").GetString() == "state.update"
                && m.GetProperty("state").TryGetProperty("sleepTimerCanExtend", out var enabled) && enabled.GetBoolean());
            Require(snapshot.GetProperty("state").GetProperty("sleepTimerRemainingSec").GetInt32() > 0, "real reported countdown and feature flag survive the hub validator");
            Console.WriteLine("PASS: custom and repeated timer extensions travel through the real hub and preserve exact desktop deadlines");

            Require((await Command("setSleepTimer", 180)).GetProperty("ok").GetBoolean(), "maximum custom duration accepted");
            var maximum = Deadline();
            Require(!(await Command("extendSleepTimer", 10)).GetProperty("ok").GetBoolean() && Deadline() == maximum, "overflow rejected without resetting timer");
            Require((await Command("cancelSleepTimer")).GetProperty("ok").GetBoolean() && !File.Exists(timerPath), "cancellation removes persisted deadline");
            Require(!(await Command("extendSleepTimer", 10)).GetProperty("ok").GetBoolean() && !File.Exists(timerPath), "extension cannot silently start an inactive timer");
            Console.WriteLine("PASS: overflow, cancellation and missing-timer extension report confirmed outcomes without starting a new timer");

            Require((await Command("setSleepTimer", 20)).GetProperty("ok").GetBoolean(), "set before restart");
            var beforeRestart = Deadline();
            await mobile.CloseAsync(WebSocketCloseStatus.NormalClosure, "test complete", CancellationToken.None);
            await service.DisposeAsync();
            await using var restarted = new AppService(config, new TimerPlayer(), directory);
            await Connect(restarted);
            Require(Deadline() == beforeRestart, "desktop restart preserves the exact deadline rather than restarting the duration");
            Console.WriteLine("PASS: normal desktop service shutdown and restart retain the original timer deadline");
        }
        finally
        {
            await service.DisposeAsync();
            Require(Path.GetDirectoryName(Path.GetFullPath(directory)) == root, "cleanup must stay in the isolated fixture directory");
            Directory.Delete(directory, true);
        }
    }

    private static async Task Connect(AppService service)
    {
        var connected = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        service.ConnectionChanged += (_, state) => { if (state == ConnectionState.Connected) connected.TrySetResult(); };
        await service.StartAsync();
        await connected.Task.WaitAsync(TimeSpan.FromSeconds(5));
    }

    private static async Task Send(ClientWebSocket socket, object message)
        => await socket.SendAsync(Encoding.UTF8.GetBytes(JsonSerializer.Serialize(message)), WebSocketMessageType.Text, true, CancellationToken.None);

    private static int? TimerSeconds(JsonElement message)
        => message.GetProperty("type").GetString() == "state.update"
            && message.GetProperty("state").TryGetProperty("sleepTimerRemainingSec", out var value) && value.ValueKind == JsonValueKind.Number
            ? value.GetInt32() : null;

    private static async Task<JsonElement> Receive(ClientWebSocket socket, Func<JsonElement, bool> predicate)
    {
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(8));
        var buffer = new byte[32 * 1024];
        while (true)
        {
            using var text = new MemoryStream();
            WebSocketReceiveResult part;
            do
            {
                part = await socket.ReceiveAsync(new ArraySegment<byte>(buffer), timeout.Token);
                if (part.MessageType == WebSocketMessageType.Close) throw new IOException("fixture socket closed");
                text.Write(buffer, 0, part.Count);
            } while (!part.EndOfMessage);
            using var parsed = JsonDocument.Parse(text.ToArray());
            var message = parsed.RootElement;
            if (message.GetProperty("type").GetString() == "ping")
                await Send(socket, new { type = "pong", ts = message.GetProperty("ts").GetInt64() });
            if (predicate(message)) return message.Clone();
        }
    }

    private sealed class TimerPlayer : IPlayerAdapter
    {
        public string Id => "isolated-timer";
        public string Name => "Timer fixture";
        public bool IsRunning => true;
        public PlayerCapabilities Capabilities { get; } = new() { Previous = false, Next = false };
        public event EventHandler<PlaybackSnapshot>? StateChanged { add { } remove { } }
        public int PauseCount;
        private long _seq;
        public TaskCompletionSource Paused { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public Task StartAsync(CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task StopAsync() => Task.CompletedTask;
        public Task<PlaybackSnapshot?> GetSnapshotAsync(CancellationToken cancellationToken = default)
            => Task.FromResult<PlaybackSnapshot?>(new() { Status = "paused", Player = new(Id, Name), Capabilities = Capabilities,
                Muted = true, Seq = Interlocked.Increment(ref _seq), UpdatedAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() });
        public Task<(bool Ok, string? Error)> ExecuteAsync(ControlCommand command, int? volume = null, CancellationToken cancellationToken = default)
        {
            Require(command == ControlCommand.Pause, "timer fixture only accepts exact pause");
            Interlocked.Increment(ref PauseCount);
            Paused.TrySetResult();
            return Task.FromResult<(bool, string?)>((true, null));
        }
        public Task<(byte[] Data, string MimeType)?> GetCoverAsync(CancellationToken cancellationToken = default)
            => Task.FromResult<(byte[], string)?>(null);
        public ValueTask DisposeAsync() => ValueTask.CompletedTask;
    }
    private static void Require(bool condition, string message) { if (!condition) throw new Exception(message); }
}
