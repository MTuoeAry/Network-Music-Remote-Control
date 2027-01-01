// Isolated desktop fixture. No player, installed client, persisted state or real credentials.
using System.Text.Json;
using Nmrc.Desktop.Net;

if (args.Length != 1 || !ushort.TryParse(args[0], out ushort port) || port == 0) return 2;

using var stop = new CancellationTokenSource(TimeSpan.FromSeconds(90));
await using var client = new RelayClient(new Uri($"ws://127.0.0.1:{port}/ws"), "test_desktop",
    "lan-test-fixture-no-real-token", "Test desktop", "0.0.0");
var releaseCommand = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
int count = 0;
client.MessageReceived += async json =>
{
    using var parsed = JsonDocument.Parse(json);
    var root = parsed.RootElement;
    if (root.GetProperty("type").GetString() != MessageTypes.CommandRelay) return;
    var command = root.GetProperty("command");
    string name = command.GetProperty("name").GetString()!;
    string id = command.GetProperty("commandId").GetString()!;
    int current = Interlocked.Increment(ref count);
    long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
    Console.WriteLine(JsonSerializer.Serialize(new { name, commandId = id, command, executedAt = now }));
    if (name == "setVolume") return; // Simulate a missing read-back and receipt.
    if (name == "pause")
    {
        // Delay teardown while the browser attempts one more send on this revoked peer.
        await client.RevokeBindingAsync("binding_fixture");
        await releaseCommand.Task.WaitAsync(TimeSpan.FromSeconds(5), stop.Token);
        return;
    }
    await client.ReportCommandResultAsync(id, true, null, now);
    // Optional diagnostic: approximate the wait for AppService's slow player read-back.
    if (name == "next" && int.TryParse(Environment.GetEnvironmentVariable("NMRC_LAN_TEST_READBACK_MS"),
        out int delay) && delay is > 0 and <= 3000)
        await Task.Delay(delay, stop.Token);
    await client.ReportStateAsync(new
    {
        seq = current + 1, status = "playing", updatedAt = now, volume = 61, muted = false,
        position = 1, duration = 180,
        player = new { id = "fixture", name = "Fixture" },
        track = new { id = current.ToString(), title = $"Fixture {current}", artist = "Test",
            album = "Example", duration = 180, coverId = (string?)null },
        capabilities = new { playPause = true, previous = true, next = true, seek = false, playMode = false,
            playerVolume = false, cover = false, metadata = true, album = true },
    });
};
_ = Task.Run(() =>
{
    while (Console.ReadLine() is { } line)
    {
        if (line == "release") releaseCommand.TrySetResult();
        else if (line == "inspect") Console.WriteLine("CHECK " + client.ProbeJson());
    }
    stop.Cancel();
});
await client.RunAsync(stop.Token);
return 0;
