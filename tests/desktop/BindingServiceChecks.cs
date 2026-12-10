using System.Collections.Concurrent;
using System.Diagnostics;
using Nmrc.Desktop;
using Nmrc.Desktop.Net;
using Nmrc.Desktop.Players;

public static class BindingServiceChecks
{
    public static async Task RunAsync(string url)
    {
        var endpoint = new Uri(url);
        Require(endpoint.IsLoopback && endpoint.Scheme == "ws" && endpoint.AbsolutePath == "/ws" && endpoint.Port != 8787,
            "binding checks require the isolated loopback test server, never the live backend");
        string stateRoot = Path.GetFullPath(Path.Combine(".temp", "binding-service-state"));
        string stateDirectory = Path.Combine(stateRoot, Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(stateDirectory);
        var adapter = new NoPlayerAdapter();
        var config = new ClientConfig
        {
            ServerUrl = url,
            DeviceId = "dev_binding_service",
            DeviceToken = "service-test-token",
            DeviceName = "Isolated binding service",
        };
        try
        {
            await using var service = new AppService(config, adapter, stateDirectory: stateDirectory);
            var connected = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            var received = new ConcurrentQueue<IReadOnlyList<BoundClient>>();
            service.ConnectionChanged += (_, state) => { if (state == ConnectionState.Connected) connected.TrySetResult(); };
            service.BindingsChanged += (_, bindings) => received.Enqueue(bindings);
            await service.StartAsync();
            await connected.Task.WaitAsync(TimeSpan.FromSeconds(5));

            // 多个查询调用同时发起，服务必须串行等待各自真实的 bindings.list。
            var replies = await Task.WhenAll(service.GetBindingsAsync(), service.GetBindingsAsync());
            foreach (var bindings in replies)
            {
                Require(bindings.Count == 2 && bindings.All((binding) => binding.ClientName == "iPhone"),
                    "distinct authorizations with the same display name must remain distinct");
                Require(bindings.All((binding) => binding.Connected), "server must confirm both fixture authorizations online");
                Require(bindings.Select((binding) => binding.BindingId).ToHashSet().SetEquals(new[] { "bnd_binding_service_old", "bnd_binding_service_keep" }),
                    "query must return the server's exact authorization identities");
            }
            Console.WriteLine("PASS: concurrent desktop list requests receive confirmed distinct same-name authorizations");

            var revokeClock = Stopwatch.StartNew();
            await service.RevokeAsync("bnd_binding_service_old");
            Require(revokeClock.ElapsedMilliseconds >= 150,
                "revoke must wait for the fixture's delayed confirmation, not just enqueue requests");
            Require(received.TryPeek(out _), "the confirmed server list must also reach the desktop view");
            var after = await service.GetBindingsAsync();
            Require(after.Count == 1 && after[0].BindingId == "bnd_binding_service_keep" && after[0].Connected,
                "revoke must return only after the real server list confirms removal and preserves the keeper");
            Require(received.Last().Count == 1 && received.Last()[0].BindingId == "bnd_binding_service_keep",
                "desktop list notifications must reflect the server-confirmed final result");
            Require(adapter.CommandsExecuted == 0, "authorization checks must not issue playback or volume commands");
            Console.WriteLine("PASS: desktop revoke waits for server list absence while keeper stays authorized and online");
        }
        finally
        {
            string resolved = Path.GetFullPath(stateDirectory);
            Require(string.Equals(Path.GetDirectoryName(resolved), stateRoot, StringComparison.OrdinalIgnoreCase),
                "test cleanup must remain in its isolated state directory");
            Directory.Delete(resolved, true);
        }
    }

    private static void Require(bool condition, string message) { if (!condition) throw new Exception(message); }

    private sealed class NoPlayerAdapter : IPlayerAdapter
    {
        public string Id => "no-player-binding-check";
        public string Name => "No player";
        public bool IsRunning => false;
        public int CommandsExecuted { get; private set; }
        public PlayerCapabilities Capabilities { get; } = new() { PlayPause = false, Previous = false, Next = false };
        public event EventHandler<PlaybackSnapshot>? StateChanged { add { } remove { } }
        public Task StartAsync(CancellationToken cancellationToken = default) => Task.CompletedTask;
        public Task StopAsync() => Task.CompletedTask;
        public Task<PlaybackSnapshot?> GetSnapshotAsync(CancellationToken cancellationToken = default) => Task.FromResult<PlaybackSnapshot?>(null);
        public Task<(byte[] Data, string MimeType)?> GetCoverAsync(CancellationToken cancellationToken = default)
            => Task.FromResult<(byte[] Data, string MimeType)?>(null);
        public Task<(bool Ok, string? Error)> ExecuteAsync(ControlCommand command, int? volume = null, CancellationToken cancellationToken = default)
        {
            CommandsExecuted++;
            throw new InvalidOperationException("Binding-service checks must never execute playback commands.");
        }
        public ValueTask DisposeAsync() => ValueTask.CompletedTask;
    }
}
