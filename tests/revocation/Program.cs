// Isolated RelayClient fixture for queued-command revocation regression. No player or real credentials.
using System.Text.Json;
using Nmrc.Desktop.Net;

if (args.Length != 1 || !ushort.TryParse(args[0], out ushort port) || port == 0) return 2;

using var stop = new CancellationTokenSource(TimeSpan.FromSeconds(30));
await using var client = new RelayClient(new Uri($"ws://127.0.0.1:{port}/ws"), "revocation_fixture",
    "revocation-test-fixture-no-real-token", "Revocation fixture desktop", "0.0.0");
var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
client.MessageReceived += async json =>
{
    using var parsed = JsonDocument.Parse(json);
    var root = parsed.RootElement;
    if (root.GetProperty("type").GetString() != MessageTypes.CommandRelay) return;
    var command = root.GetProperty("command");
    string name = command.GetProperty("name").GetString()!;
    string id = command.GetProperty("commandId").GetString()!;
    long now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
    Console.WriteLine(JsonSerializer.Serialize(new
    {
        name,
        commandId = id,
        bindingId = root.TryGetProperty("bindingId", out var binding) ? binding.GetString() : null,
    }));
    if (name == "pause")
    {
        await release.Task.WaitAsync(stop.Token);
        return;
    }
    await client.ReportCommandResultAsync(id, true, null, now);
    if (name == "next" && Environment.GetEnvironmentVariable("NMRC_REVOCATION_BLOCK_NEXT") == "1")
    {
        await release.Task.WaitAsync(stop.Token);
        return;
    }
    if (name == "next" && int.TryParse(Environment.GetEnvironmentVariable("NMRC_LAN_TEST_READBACK_MS"),
        out int delay) && delay is > 0 and <= 3000)
        await Task.Delay(delay, stop.Token);
};
_ = Task.Run(async () =>
{
    while (Console.ReadLine() is { } line)
    {
        if (line == "release") release.TrySetResult();
        else if (line.StartsWith("revoke ", StringComparison.Ordinal))
            Console.WriteLine("sent " + await client.RevokeBindingAsync(line["revoke ".Length..].Trim()));
        else if (line == "inspect") Console.WriteLine("CHECK " + client.ProbeJson());
    }
    stop.Cancel();
});
await client.RunAsync(stop.Token);
return 0;
