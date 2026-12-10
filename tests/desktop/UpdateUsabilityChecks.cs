using System.Collections.Concurrent;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Nmrc.Desktop;
using Nmrc.Desktop.Updates;

public static class UpdateUsabilityChecks
{
    public static async Task RunAsync()
    {
        string checksRoot = Path.GetFullPath(Path.Combine(".temp", "updater-usability-checks"));
        string directory = Path.Combine(checksRoot, Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(directory);
        byte[] package = { 8, 7, 6, 5, 4 };
        var release = new DesktopRelease("0.1.6", Convert.ToHexString(SHA256.HashData(package)), package.Length);
        var progress = new ImmediateProgress();
        ClientConfig Config(int port) => new() { ServerUrl = $"ws://127.0.0.1:{port}/ws", DeviceId = "dev_checks", DeviceToken = "isolated-token" };
        try
        {
            await using (var fixture = new HttpFixture(async (stream, request, number, token) =>
            {
                if (!request.Contains("/download?")) await Task.Delay(Timeout.Infinite, token);
                await Task.Delay(180, token);
                await SendAsync(stream, package, token);
            }))
            using (var updater = new ClientUpdater(Config(fixture.Port), timeouts: new(TimeSpan.FromMilliseconds(80), TimeSpan.FromSeconds(3), TimeSpan.FromSeconds(2)), updateRoot: Path.Combine(directory, "no-jobs")))
            {
                await ExpectCanceled(() => updater.CheckAsync());
                string payload = Path.Combine(directory, "slow-headers.exe");
                await updater.DownloadPackageAsync(release, payload, progress);
                Require(File.ReadAllBytes(payload).SequenceEqual(package), "download must use its own longer budget after metadata timeout");
                Console.WriteLine("PASS: metadata has a short deadline while downloads retain a separate budget");
            }

            await using (var fixture = new HttpFixture(async (stream, request, number, token) =>
            {
                await SendPartialAsync(stream, package, token);
                await Task.Delay(Timeout.Infinite, token);
            }))
            using (var updater = new ClientUpdater(Config(fixture.Port), timeouts: new(TimeSpan.FromSeconds(2), TimeSpan.FromSeconds(3), TimeSpan.FromMilliseconds(150)), updateRoot: Path.Combine(directory, "no-jobs")))
            {
                string payload = Path.Combine(directory, "stalled.exe");
                await ExpectCanceled(() => updater.DownloadPackageAsync(release, payload, progress));
                Require(!File.Exists(payload), "body timeout must remove partial file after headers already arrived");
                Console.WriteLine("PASS: stalled response body times out and its partial package is removed");
            }

            await using (var fixture = new HttpFixture(async (stream, request, number, token) =>
            {
                if (number == 1)
                {
                    await SendPartialAsync(stream, package, token);
                    await Task.Delay(Timeout.Infinite, token);
                }
                else await SendAsync(stream, package, token);
            }))
            using (var updater = new ClientUpdater(Config(fixture.Port), timeouts: new(TimeSpan.FromSeconds(2), TimeSpan.FromSeconds(3), TimeSpan.FromSeconds(2)), updateRoot: Path.Combine(directory, "no-jobs")))
            {
                string payload = Path.Combine(directory, "retry.exe");
                using var cancel = new CancellationTokenSource(180);
                await ExpectCanceled(() => updater.DownloadPackageAsync(release, payload, progress, cancel.Token));
                Require(!File.Exists(payload), "user cancellation must remove the unfinished package");
                await updater.DownloadPackageAsync(release, payload, progress);
                Require(File.ReadAllBytes(payload).SequenceEqual(package), "canceled operation must leave same updater usable for retry");
                Console.WriteLine("PASS: cancel after response headers removes partial file and retry succeeds");
            }

            await using (var fixture = new HttpFixture(async (stream, request, number, token) =>
            {
                await SendPartialAsync(stream, package, token);
                await Task.Delay(Timeout.Infinite, token);
            }))
            {
                using var updater = new ClientUpdater(Config(fixture.Port), updateRoot: Path.Combine(directory, "no-jobs"));
                string payload = Path.Combine(directory, "disposed.exe");
                Task download = updater.DownloadPackageAsync(release, payload, progress);
                await fixture.Accepted.Task.WaitAsync(TimeSpan.FromSeconds(2));
                updater.Dispose();
                await ExpectCanceled(() => download);
                Require(!File.Exists(payload), "app shutdown must cancel pending streaming download");
                Console.WriteLine("PASS: updater disposal cancels the response stream without replacing the application");
            }

            string root = Path.Combine(directory, "updates");
            Directory.CreateDirectory(root);
            string MakeJob(bool completed, bool old = false)
            {
                string job = Path.Combine(root, Guid.NewGuid().ToString("N"));
                Directory.CreateDirectory(job);
                File.WriteAllText(Path.Combine(job, "update.json"), JsonSerializer.Serialize(new UpdateJob(Path.Combine(directory, "Nmrc.Desktop.exe"), 0, "0.1.6", release.Sha256)));
                File.WriteAllBytes(Path.Combine(job, "payload.exe"), package);
                File.WriteAllBytes(Path.Combine(job, "updater.exe"), package);
                if (completed) File.WriteAllText(Path.Combine(job, "completed.json"), "{}");
                if (old) Directory.SetLastWriteTimeUtc(job, DateTime.UtcNow.AddDays(-2));
                return job;
            }
            string finished = MakeJob(true);
            string stale = MakeJob(false, true);
            string fresh = MakeJob(false);
            string active = MakeJob(true, true);
            string unknown = MakeJob(true);
            File.WriteAllText(Path.Combine(unknown, "user-note.txt"), "preserve me");
            string unrelated = Path.Combine(root, Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(unrelated);
            File.WriteAllText(Path.Combine(unrelated, "payload.exe"), "unowned file");
            string outside = Path.Combine(directory, Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(outside);
            File.WriteAllText(Path.Combine(outside, "payload.exe"), "outside root");
            using (var held = File.Open(Path.Combine(active, "active.lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None))
            {
                UpdateCleanup.CleanupJobs(root);
                UpdateCleanup.DeleteJob(root, outside);
                Require(!Directory.Exists(finished) && !Directory.Exists(stale), "finished and abandoned jobs must be reclaimed");
                Require(File.Exists(Path.Combine(active, "payload.exe")), "active lease must protect package and helper");
                Require(File.Exists(Path.Combine(fresh, "payload.exe")), "fresh incomplete job must survive handoff gap");
                Require(File.Exists(Path.Combine(unrelated, "payload.exe")) && File.Exists(Path.Combine(outside, "payload.exe")), "unowned and outside files must survive cleanup");
                Require(File.Exists(Path.Combine(unknown, "user-note.txt")), "unknown contents in owned directory must never be recursively removed");
            }
            Console.WriteLine("PASS: cleanup reclaims completed/old jobs and preserves active, fresh, unknown and outside files");

            string target = Path.Combine(directory, "Nmrc.Desktop.exe");
            string retained = target + ".previous-" + Guid.NewGuid().ToString("N");
            string older = target + ".previous-" + Guid.NewGuid().ToString("N");
            string userBackup = target + ".previous-user-note";
            File.WriteAllBytes(target, package);
            File.WriteAllBytes(retained, package);
            File.WriteAllBytes(older, package);
            File.WriteAllText(userBackup, "do not remove");
            UpdateCleanup.CleanupBackups(target, retained);
            Require(File.Exists(target) && File.Exists(retained) && !File.Exists(older) && File.Exists(userBackup), "only old recognized backups may be removed, retaining latest rollback bytes");
            Console.WriteLine("PASS: backup cleanup retains the newest rollback copy and unrelated files");
        }
        finally
        {
            string resolved = Path.GetFullPath(directory);
            Require(resolved.StartsWith(checksRoot + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase), "cleanup must stay within this test workspace");
            Directory.Delete(resolved, true);
        }
    }

    private static async Task ExpectCanceled(Func<Task> action)
    {
        try { await action(); throw new Exception("Operation unexpectedly completed"); }
        catch (OperationCanceledException) { }
    }
    private static void Require(bool condition, string message) { if (!condition) throw new Exception(message); }
    private sealed class ImmediateProgress : IProgress<int> { public void Report(int value) { } }

    private static async Task SendAsync(NetworkStream stream, byte[] bytes, CancellationToken token)
    {
        await stream.WriteAsync(Encoding.ASCII.GetBytes($"HTTP/1.1 200 OK\r\nContent-Length: {bytes.Length}\r\nConnection: close\r\n\r\n"), token);
        await stream.WriteAsync(bytes, token);
    }
    private static async Task SendPartialAsync(NetworkStream stream, byte[] bytes, CancellationToken token)
    {
        await stream.WriteAsync(Encoding.ASCII.GetBytes($"HTTP/1.1 200 OK\r\nContent-Length: {bytes.Length}\r\nConnection: close\r\n\r\n"), token);
        await stream.WriteAsync(bytes.AsMemory(0, 2), token);
    }

    private sealed class HttpFixture : IAsyncDisposable
    {
        private readonly TcpListener _listener = new(IPAddress.Loopback, 0);
        private readonly CancellationTokenSource _stop = new();
        private readonly ConcurrentBag<Task> _clients = new();
        private readonly Task _accept;
        private int _number;
        public int Port { get; }
        public TaskCompletionSource Accepted { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public HttpFixture(Func<NetworkStream, string, int, CancellationToken, Task> respond)
        {
            _listener.Start();
            Port = ((IPEndPoint)_listener.LocalEndpoint).Port;
            _accept = Task.Run(async () =>
            {
                try
                {
                    while (!_stop.IsCancellationRequested)
                    {
                        var client = await _listener.AcceptTcpClientAsync(_stop.Token);
                        int number = Interlocked.Increment(ref _number);
                        _clients.Add(Task.Run(async () =>
                        {
                            using (client)
                            {
                                try
                                {
                                    var stream = client.GetStream();
                                    var buffer = new byte[4096];
                                    string request = "";
                                    while (!request.Contains("\r\n\r\n"))
                                    {
                                        int count = await stream.ReadAsync(buffer, _stop.Token);
                                        if (count == 0) return;
                                        request += Encoding.ASCII.GetString(buffer, 0, count);
                                    }
                                    Accepted.TrySetResult();
                                    await respond(stream, request, number, _stop.Token);
                                }
                                catch (Exception ex) when (ex is IOException or OperationCanceledException or SocketException) { }
                            }
                        }));
                    }
                }
                catch (Exception ex) when (ex is OperationCanceledException or SocketException) { }
            });
        }
        public async ValueTask DisposeAsync()
        {
            _stop.Cancel();
            _listener.Stop();
            await _accept;
            await Task.WhenAll(_clients);
            _stop.Dispose();
        }
    }
}
