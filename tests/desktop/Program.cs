using System.Security.Cryptography;
using Nmrc.Desktop.Net;
using Nmrc.Desktop.Platform;
using Nmrc.Desktop.Players;
using Nmrc.Desktop.Updates;
using QRCoder;

if (args.Length == 3 && args[0] == "--automatic-enrollment")
{
    await AutomaticEnrollmentChecks.ConnectActualAsync(args[1], args[2]);
    return;
}

if (args.Length == 3 && args[0] == "--enrollment-file")
{
    Nmrc.Desktop.ClientConfig.ImportEnrollment(args[1], args[2]);
    Console.WriteLine("PASS: actual enrollment file imported into the isolated profile");
    return;
}

if (args.Length == 2 && args[0] == "--artwork-probe")
{
    await ArtworkChecks.ProbeAsync(args[1]);
    return;
}

if (args.Length == 2 && args[0] == "--binding-service")
{
    await BindingServiceChecks.RunAsync(args[1]);
    return;
}

if (args.Length == 3 && args[0] == "--revocation-recovery")
{
    await RevocationRecoveryChecks.RunAsync(args[1], args[2]);
    return;
}

if (args.Length == 2 && args[0] == "--queue-preview")
{
    await QueuePreviewService.RunAsync(args[1]);
    return;
}

if (args.Length == 2 && args[0] == "--listening-service")
{
    await ListeningServiceChecks.RunAsync(args[1]);
    return;
}

if (args.Length == 2 && args[0] == "--cloud-transport")
{
    await CloudTransportChecks.RunAsync(args[1]);
    return;
}

if (args.Length is 2 or 3 && args[0] == "--cloud-update")
{
    await CloudUpdateChecks.RunAsync(args[1], args.Length == 3 ? args[2] : null);
    return;
}

if (args.Length == 3 && args[0] == "--qr")
{
    using var generator = new QRCodeGenerator();
    using var data = generator.CreateQrCode(args[1], QRCodeGenerator.ECCLevel.Q);
    using var code = new PngByteQRCode(data);
    File.WriteAllBytes(args[2], code.GetGraphic(12));
    return;
}

if (args.Length == 3 && args[0] == "--local-package-update")
{
    var job = Path.GetFullPath(Path.Combine(".temp", "release-hardening", "update-regression", Guid.NewGuid().ToString("N")));
    Directory.CreateDirectory(job);
    using var package = File.OpenRead(args[2]);
    var digest = Convert.ToHexString(await SHA256.HashDataAsync(package));
    await CloudUpdateChecks.CheckReplacementAsync(job, args[1], args[2], digest);
    return;
}

var checksRoot = Path.GetFullPath(Path.Combine(".temp", "desktop-checks"));
var directory = Path.Combine(checksRoot, Guid.NewGuid().ToString("N"));
Directory.CreateDirectory(directory);
var target = Path.Combine(directory, "Nmrc.Desktop.exe");
var payload = Path.Combine(directory, "payload.exe");
byte[] original = { 1, 2, 3, 4 };
byte[] updated = { 8, 7, 6, 5, 4 };
var hash = Convert.ToHexString(SHA256.HashData(updated));
try
{
    var notices = Nmrc.Desktop.Licenses.Read();
    var appVersion = typeof(Nmrc.Desktop.Licenses).Assembly.GetName().Version!;
    Require(notices.Contains($"Orange Remote {appVersion.Major}.{appVersion.Minor}.{appVersion.Build}") && notices.Contains("Copyright (c) 2026 MTuoeAry")
        && notices.Contains("Interop.UIAutomationClient/10.19041.0") && notices.Contains("QRCoder/1.6.0") && notices.Contains($"Microsoft.NETCore.App.Runtime.win-x64/{Environment.Version.Major}.")
        && notices.Contains("MICROSOFT WINDOWS SOFTWARE DEVELOPMENT KIT") && notices.Length > 10000,
        "the application embeds its own MIT and the resolved runtime, QR and Windows SDK notices");
    Require(!notices.Contains("System.Data.SqlClient.sni"), "unused proprietary SNI is absent from the new distribution");
    Console.WriteLine("PASS: complete versioned licenses are embedded with the application and available without sidecars");
    LicenseViewChecks.Run();
    PlaybackPresentationChecks.Run();
    ClientStatusPresentationChecks.Run();
    ListeningChecks.Run(directory);
    QueueChecks.Run();
    await QueuePreviewChecks.RunAsync();
    await RelayRecoveryChecks.RunAsync();
    using (var tracks = System.Text.Json.JsonDocument.Parse("""
        {"list":[{"track":{"name":"A","artists":[{"name":"B"}],"duration":113108}},
                 {"track":{"name":"C","artists":[{"name":"B"}],"duration":90000}},
                 {"track":{"name":"C","artists":[{"name":"B"}],"duration":91000}}]}
        """))
    {
        Require(NetEaseProgress.DurationSeconds(tracks.RootElement, "A", "B") == 113.108 &&
            NetEaseProgress.DurationSeconds(tracks.RootElement, "A", "C") == null &&
            NetEaseProgress.DurationSeconds(tracks.RootElement, "C", "B") == null,
            "match title and artist and reject conflicting durations");
    }
    var meter = new NetEaseProgress();
    var source = new NetEaseProgress.Source(1, "A", "B", true);
    Require(meter.Observe(source, 1, 100, 100, 1000, 0) == null &&
        meter.Observe(source, 1, 100, 100, 1000, 900) == null &&
        meter.Observe(source, 1, 100, 120, 1000, 1800)?.Position == 12 &&
        meter.Observe(source, 1, 100, 120, 1000, 4900) == null &&
        meter.Observe(source with { Title = "C" }, 1, 100, 20, 1000, 5100) == null,
        "unconfirmed, frozen and different tracks must not reuse a playing position");
    var paused = source with { Playing = false };
    Require(meter.Observe(paused, 1, 100, 200, 1000, 6000) == null &&
        meter.Observe(paused, 1, 100, 200, 1000, 9000)?.Position == 20 &&
        meter.Observe(paused, 2, 100, 300, 1000, 12000) == null, "pause must not drift or cross windows");
    var seekMeter = new NetEaseProgress();
    seekMeter.Observe(source, 1, 200, 100, 1000, 0);
    var prior = seekMeter.Observe(source, 1, 200, 120, 1000, 1000)!.Value;
    var tick = seekMeter.Observe(source, 1, 200, 125, 1000, 2000)!.Value;
    Require(prior.Token.Length == 32 && prior.Token == tick.Token &&
        !NetEaseProgress.Confirmed(prior, tick, 25, true, 1) &&
        !NetEaseProgress.Confirmed(prior, prior, 24, false, 1) &&
        NetEaseProgress.Confirmed(prior, tick with { Position = 80.4 }, 80, true, 1) &&
        NetEaseProgress.Confirmed(prior, tick with { Position = 0.3 }, 0, false, 1) &&
        !NetEaseProgress.Confirmed(prior, tick with { Position = 80.9 }, 80, false, 1) &&
        !NetEaseProgress.Confirmed(prior, tick with { Position = 200 }, 200, false, 1),
        "readback must match the requested position, not natural playback, end of track or a static sample");
    seekMeter.Observe(paused, 1, 200, 125, 1000, 3000);
    Require(seekMeter.Observe(paused, 1, 200, 125, 1000, 4000)?.Token == prior.Token,
        "pause must not replace the track token");
    var changedSong = paused with { Title = "B" };
    seekMeter.Observe(changedSong, 1, 200, 400, 1000, 5000);
    var otherTrack = seekMeter.Observe(changedSong, 1, 200, 400, 1000, 6000)!.Value;
    Require(otherTrack.Token != prior.Token && !NetEaseProgress.Confirmed(prior, otherTrack, 80, false, 1),
        "a delayed seek must never affect another track of equal duration");
    Console.WriteLine("PASS: seek identity and readback reject stale targets and natural time ticks");
    var sample = new PlaybackSnapshot { Status = "playing", Position = 10, Duration = 100, Capabilities = new() };
    Require(Nmrc.Desktop.AppService.OnlyProgressChanged(sample, sample with { Position = 11, Seq = 2, UpdatedAt = 3 }) &&
        !Nmrc.Desktop.AppService.OnlyProgressChanged(sample, sample with { Position = null }) &&
        !Nmrc.Desktop.AppService.OnlyProgressChanged(sample, sample with { Position = 11, Volume = 1 }),
        "only a pure time tick can skip inactive cloud subscribers");
    Console.WriteLine("PASS: read-only track progress, freshness, cache matching and subscriber updates");
    var rendererBounds = new Interop.UIAutomationClient.tagRECT { left = 240, top = 36, right = 1298, bottom = 788 };
    Require(NetEasePlayMode.ProbePoint(240, 36, 0, 0, rendererBounds) == (769, 412) &&
        NetEasePlayMode.ProbePoint(-1200, -50, 800, 600, rendererBounds) == (-800, 250) &&
        NetEasePlayMode.ProbePoint(0, 0, 0, 0, default) == null,
        "an empty MSAA client needs a valid renderer rectangle to probe the toolbar");
    Console.WriteLine("PASS: empty NetEase client uses the renderer bounds for a read-only probe");
    var ring = new[] { "singleloop", "shuffle", "order", "loop" };
    for (int i = 0; i < ring.Length; i++)
    {
        var parsed = NetEasePlayMode.Parse(ring[i]);
        Require(parsed != null && NetEasePlayMode.Next(parsed.Value) == NetEasePlayMode.Parse(ring[(i + 1) % 4]),
            "modes must match the verified NetEase order");
    }
    Require(NetEasePlayMode.Parse(null) == null && NetEasePlayMode.Parse("unknown") == null &&
        NetEasePlayMode.Target(NetEasePlayMode.Mode.List, ControlCommand.SetShuffleOff) == NetEasePlayMode.Mode.List &&
        NetEasePlayMode.Target(NetEasePlayMode.Mode.Shuffle, ControlCommand.SetRepeatOff) == NetEasePlayMode.Mode.Order,
        "unknown or unrelated modes must not be guessed");
    Console.WriteLine("PASS: exclusive player mode order and idempotent commands");
    var app = new SystemVolume.Channel(1, true, false, .68f, false, "app");
    var other = new SystemVolume.Channel(2, false, true, 1f, false, "other");
    Require(SystemVolume.SupportsSource("CloudMusic.exe") && !SystemVolume.SupportsSource("notcloudmusic.exe") &&
        !SystemVolume.SupportsSource(null), "only the exact verified source can select the mixer");
    Require(SystemVolume.SelectChannel([other, app]) == 1 && app.Percent == 68 &&
        SystemVolume.SelectChannel([other]) is null &&
        SystemVolume.SelectChannel([app, app with { Active = true, Key = "second" }]) is null,
        "no fallback to a different, shared or ambiguous session");
    await using (var unbound = new SmtcPlayerAdapter("cloudmusic.exe"))
    {
        foreach (int? level in new int?[] { null, -1, 101, 50 })
            Require(!(await unbound.ExecuteAsync(ControlCommand.SetPlayerVolume, level)).Ok,
                "invalid or unbound player volume must fail");
    }
    Console.WriteLine("PASS: player volume requires a unique session and never falls back to system volume");
    await ArtworkChecks.RunAsync(directory);
    ConfigChecks.Run(directory);
    EnrollmentChecks.Run(directory);
    await AutomaticEnrollmentChecks.RunAsync(directory);
    BindingManagementChecks.Run();
    await UpdateUsabilityChecks.RunAsync();
    await File.WriteAllBytesAsync(target, original);
    await File.WriteAllBytesAsync(payload, updated);
    await UpdateInstaller.ReplaceAsync(target, payload, hash, () => Task.CompletedTask);
    Require(File.ReadAllBytes(target).SequenceEqual(updated), "successful install must preserve new payload");
    Console.WriteLine("PASS: verified update replaces target");

    await File.WriteAllBytesAsync(target, original);
    bool invoked = false;
    try { await UpdateInstaller.ReplaceAsync(target, payload, new string('0', 64), () => { invoked = true; return Task.CompletedTask; }); throw new Exception("accepted bad hash"); }
    catch (InvalidDataException) { }
    Require(!invoked && File.ReadAllBytes(target).SequenceEqual(original), "invalid hash must not replace or launch");
    Console.WriteLine("PASS: corrupt package cannot replace original");

    try { await UpdateInstaller.ReplaceAsync(target, payload, hash, () => throw new IOException("launch failure")); throw new Exception("ignored launch failure"); }
    catch (IOException) { }
    Require(File.ReadAllBytes(target).SequenceEqual(original), "startup failure must restore original bytes");
    Console.WriteLine("PASS: startup failure rolls back original");

    var listener = new System.Net.Sockets.TcpListener(System.Net.IPAddress.Loopback, 0);
    listener.Start();
    int port = ((System.Net.IPEndPoint)listener.LocalEndpoint).Port;
    // 明确拒绝升级，避免 Windows 对无响应/RST 的调度差异令诊断检查偶发超时。
    var droppedHandshake = Task.Run(async () =>
    {
        using var connection = await listener.AcceptTcpClientAsync();
        await connection.GetStream().WriteAsync(System.Text.Encoding.ASCII.GetBytes("HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"));
    });
    await using var client = new RelayClient(new Uri($"ws://127.0.0.1:{port}/ws"), "dev_test", "test", "test", "test");
    using var timeout = new CancellationTokenSource(2500);
    await client.RunAsync(timeout.Token);
    await droppedHandshake;
    listener.Stop();
    Require(client.LastError?.Contains("中转服务") == true, "failed handshake must give actionable diagnosis");
    Console.WriteLine("PASS: rejected handshake reports server troubleshooting guidance");
}
finally
{
    var resolved = Path.GetFullPath(directory);
    if (resolved.StartsWith(checksRoot + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)) Directory.Delete(resolved, true);
}

static void Require(bool condition, string message) { if (!condition) throw new Exception(message); }
