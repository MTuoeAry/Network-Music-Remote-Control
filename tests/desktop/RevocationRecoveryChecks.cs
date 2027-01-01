using System.Diagnostics;
using System.Text.Json;
using Nmrc.Desktop;
using Nmrc.Desktop.Players;

/// <summary>Isolated AppService process driven by tools/check-revocation-recovery.mjs.</summary>
internal static class RevocationRecoveryChecks
{
    private static void Emit(string prefix, object payload)
    {
        Console.WriteLine(prefix + JsonSerializer.Serialize(payload));
        Console.Out.Flush();
    }

    public static async Task RunAsync(string url, string stateDirectory)
    {
        var config = new ClientConfig
        {
            ServerUrl = url,
            DeviceId = "dev_revocation_recovery",
            DeviceToken = "recovery-test-token",
            DeviceName = "Recovery fixture",
        };
        AppService? service = null;
        await using (service = new AppService(config, new NoPlayerAdapter(), stateDirectory))
        {
            service.ConnectionChanged += (_, state) => Emit("EVENT ", new { kind = "connection", state = state.ToString() });
            service.RevocationsChanged += (_, _) => Emit("EVENT ", new
            {
                kind = "revocations", pending = service.PendingRevocations,
            });
            service.BindingsChanged += (_, bindings) => Emit("EVENT ", new
            {
                kind = "bindings", ids = bindings.Select(b => b.BindingId).ToArray(),
            });
            await service.StartAsync();
            while (Console.ReadLine() is { } line)
            {
                string command = line.Trim();
                if (command == "exit") break;
                if (command.StartsWith("revoke ", StringComparison.Ordinal))
                {
                    string id = command["revoke ".Length..].Trim();
                    var clock = Stopwatch.StartNew();
                    try
                    {
                        var outcome = await service.RevokeAsync(id);
                        Emit("RESULT ", new
                        {
                            id, outcome = outcome.ToString(), ms = clock.ElapsedMilliseconds,
                            pending = service.PendingRevocations,
                        });
                    }
                    catch (Exception ex)
                    {
                        Emit("RESULT ", new { id, error = ex.GetType().Name, ms = clock.ElapsedMilliseconds });
                    }
                }
                else if (command == "bindings")
                {
                    try
                    {
                        var list = await service.GetBindingsAsync();
                        Emit("LIST ", new { ids = list.Select(b => b.BindingId).ToArray() });
                    }
                    catch (Exception ex)
                    {
                        Emit("LISTERR ", new { error = ex.GetType().Name });
                    }
                }
                else if (command == "state")
                {
                    Emit("STATE ", new { pending = service.PendingRevocations });
                }
            }
        }
    }

    private sealed class NoPlayerAdapter : IPlayerAdapter
    {
        public string Id => "revocation-recovery-no-player";
        public string Name => "No player";
        public bool IsRunning => false;
        public PlayerCapabilities Capabilities { get; } = new() { PlayPause = false, Previous = false, Next = false };
        public event EventHandler<PlaybackSnapshot>? StateChanged { add { } remove { } }
        public Task StartAsync(CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task StopAsync() => Task.CompletedTask;
        public Task<PlaybackSnapshot?> GetSnapshotAsync(CancellationToken cancellationToken = default) =>
            Task.FromResult<PlaybackSnapshot?>(null);
        public Task<(byte[] Data, string MimeType)?> GetCoverAsync(CancellationToken cancellationToken = default) =>
            Task.FromResult<(byte[] Data, string MimeType)?>(null);
        public Task<(bool Ok, string? Error)> ExecuteAsync(ControlCommand command, int? volume = null,
            CancellationToken cancellationToken = default) => Task.FromResult<(bool Ok, string? Error)>((false, "No player"));
        public ValueTask DisposeAsync() => ValueTask.CompletedTask;
    }
}
