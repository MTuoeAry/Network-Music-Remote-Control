using System.Net;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using Nmrc.Desktop;
using Nmrc.Desktop.Net;

internal static class AutomaticEnrollmentChecks
{
    public static async Task RunAsync(string root)
    {
        var directory = Path.Combine(root, "automatic-enrollment");
        string? firstId = null, firstToken = null;
        var first = ClientConfig.Load(directory);
        first.AutoStart = true;
        first.PreferredPlayerId = "cloudmusic.exe";
        using var failed = new HttpClient(new Handler(request =>
        {
            firstId = request.Headers.GetValues("X-Nmrc-Device-Id").Single();
            firstToken = request.Headers.Authorization!.Parameter;
            Require(File.Exists(Path.Combine(directory, "enrollment.pending.json")), "identity persisted before network");
            Require(!ClientConfig.Load(directory).IsRegistered, "a pending request is not an active identity");
            Require(!request.RequestUri!.OriginalString.Contains(firstToken!), "secret absent from URL");
            throw new HttpRequestException("simulated lost response");
        }));
        try { await DeviceEnrollmentClient.EnrollAsync(first, default, failed); throw new Exception("Expected network failure"); }
        catch (HttpRequestException) { }
        Require(!first.IsRegistered, "failed registration must stay pending");

        // Reopen the config as a second process would. The request must use the
        // exact identity persisted by the first attempt rather than issue a new one.
        var reopened = ClientConfig.Load(directory);
        reopened.AutoStart = first.AutoStart;
        reopened.PreferredPlayerId = first.PreferredPlayerId;
        using var success = new HttpClient(new Handler(request =>
        {
            Require(request.Headers.GetValues("X-Nmrc-Device-Id").Single() == firstId, "retry preserves id");
            Require(request.Headers.Authorization!.Parameter == firstToken, "retry preserves secret");
            Require(request.RequestUri!.AbsoluteUri == "https://music.orangestar.asia/api/device/register", "registration uses the pinned endpoint");
            return Reply(HttpStatusCode.Created, firstId!);
        }));
        await DeviceEnrollmentClient.EnrollAsync(reopened, default, success);
        var saved = ClientConfig.Load(directory);
        Require(saved.IsRegistered && saved.DeviceId == firstId && saved.DeviceToken == firstToken, "confirmed identity persists");
        Require(saved.AutoStart && saved.PreferredPlayerId == "cloudmusic.exe", "preferences survive enrollment");
        Require(File.Exists(Path.Combine(directory, "config.json.bak")), "active identity has recovery backup");
        Require(!File.Exists(Path.Combine(directory, "enrollment.pending.json")), "pending secret removed after activation");
        byte[] original = File.ReadAllBytes(Path.Combine(directory, "config.json"));
        using var forbiddenNetwork = new HttpClient(new Handler(_ => throw new Exception("Existing computer attempted enrollment")));
        await DeviceEnrollmentClient.EnrollAsync(saved, default, forbiddenNetwork);
        Require(original.SequenceEqual(File.ReadAllBytes(Path.Combine(directory, "config.json"))), "old registered config is byte-identical");
        Console.WriteLine("PASS: automatic enrollment survives a lost response, preserves preferences and skips existing identities");

        foreach (var status in new[] { HttpStatusCode.TooManyRequests, HttpStatusCode.Forbidden, HttpStatusCode.Conflict, HttpStatusCode.ServiceUnavailable, HttpStatusCode.Redirect })
        {
            var profile = Path.Combine(root, "enrollment-" + (int)status);
            var config = ClientConfig.Load(profile);
            using var denied = new HttpClient(new Handler(_ => Reply(status, "wrong")));
            try { await DeviceEnrollmentClient.EnrollAsync(config, default, denied); throw new Exception("Expected enrollment rejection"); }
            catch (InvalidOperationException) { }
            Require(!ClientConfig.Load(profile).IsRegistered, "denied or redirected request cannot activate a profile");
            var pending = config.PrepareAutomaticEnrollment();
            Require(pending.DeviceToken == config.PrepareAutomaticEnrollment().DeviceToken, "rejection retains retry identity");
        }
        var wrongProfile = Path.Combine(root, "enrollment-wrong-response");
        using var mismatch = new HttpClient(new Handler(_ => Reply(HttpStatusCode.OK, "other-computer")));
        try { await DeviceEnrollmentClient.EnrollAsync(ClientConfig.Load(wrongProfile), default, mismatch); throw new Exception("Expected identity mismatch"); }
        catch (InvalidDataException) { }
        Require(!ClientConfig.Load(wrongProfile).IsRegistered, "a mismatched server identity never saves credentials");
        Console.WriteLine("PASS: throttling, revocation, redirect and mismatched responses cannot activate or replace a computer");

        var corruptProfile = Path.Combine(root, "enrollment-corrupt-pending");
        var corrupt = ClientConfig.Load(corruptProfile);
        corrupt.PrepareAutomaticEnrollment();
        var file = Path.Combine(corruptProfile, "enrollment.pending.json");
        foreach (var json in new[] { "{broken", "{}", "{\"ServerUrl\":\"wss://music.orangestar.asia/ws\",\"DeviceId\":null,\"DeviceToken\":null}" })
        {
            File.WriteAllText(file, json);
            try { corrupt.PrepareAutomaticEnrollment(); throw new Exception("Expected corrupt pending rejection"); }
            catch (InvalidDataException) { }
            Require(File.ReadAllText(file) == json, "corrupted pending identity is retained, never replaced");
        }
        Console.WriteLine("PASS: damaged pending registrations fail closed instead of creating duplicate devices");
    }

    public static async Task ConnectActualAsync(string endpoint, string directory)
    {
        var uri = new Uri(endpoint);
        bool local = uri.IsLoopback && uri.Scheme == "ws" && uri.Port != 8787;
        bool staging = uri.Scheme == "wss" && uri.Host == "orange-remote-enrollment-test.network-music-remote-control.workers.dev";
        if (!local && !staging) throw new Exception("An explicitly isolated enrollment test relay is required");
        ClientConfig.ProfileDirectory = directory;
        var config = ClientConfig.Load();
        if (!config.IsRegistered) { config.ServerUrl = endpoint; config.DeviceName = "自动连接验收电脑"; }
        await DeviceEnrollmentClient.EnrollAsync(config, default);
        using var cancellation = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        await using var relay = new RelayClient(uri, config.DeviceId!, config.DeviceToken!, config.DeviceName, DesktopVersion.Current);
        var connected = new TaskCompletionSource();
        relay.StateChanged += (_, state) => { if (state == ConnectionState.Connected) connected.TrySetResult(); };
        var run = relay.RunAsync(cancellation.Token);
        await connected.Task.WaitAsync(cancellation.Token);
        cancellation.Cancel();
        await run;
        Console.WriteLine("PASS: real native HTTP enrollment and WSS-protocol handshake using a persisted isolated identity");
    }

    private static HttpResponseMessage Reply(HttpStatusCode status, string id) => new(status)
    { Content = new StringContent(JsonSerializer.Serialize(new { deviceId = id }), Encoding.UTF8, "application/json") };
    private sealed class Handler(Func<HttpRequestMessage, HttpResponseMessage> callback) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
            => Task.FromResult(callback(request));
    }
    private static void Require(bool ok, string message) { if (!ok) throw new Exception(message); }
}
