using System.Text.Json;
using Nmrc.Desktop.Net;

internal static class CloudTransportChecks
{
    public static async Task RunAsync(string url)
    {
        var endpoint = new Uri(url);
        if (!endpoint.IsLoopback || endpoint.Port == 8787 || endpoint.Scheme != "ws") throw new Exception("Isolated test server required");
        await using var client = new RelayClient(endpoint, "cloud_fixture", "cloud-transport-test-only-token", "云端协议测试", "0.4.0");
        int executions = 0;
        bool preHandshakeBlocked = false;
        int pairings = 0;
        Task<bool>? confirmed = null;
        client.PairConfirmationRequested += (_, request) =>
        {
            if (request.RequestId != "pair_fixture" || request.VerifyCode != "123456") throw new Exception("Pairing details changed");
            pairings++;
            confirmed = client.ConfirmPairingAsync(request.RequestId, true);
        };
        client.MessageReceived += async json =>
        {
            using var document = JsonDocument.Parse(json);
            if (document.RootElement.GetProperty("type").GetString() == "state.request")
            {
                preHandshakeBlocked = !await client.ReportStateAsync(new { });
                return;
            }
            if (document.RootElement.GetProperty("type").GetString() != "command.relay") return;
            executions++;
            string id = document.RootElement.GetProperty("command").GetProperty("commandId").GetString()!;
            await client.ReportCommandResultAsync(id, true, null, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
        };
        using var cancellation = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        await client.RunAsync(cancellation.Token);
        if (!preHandshakeBlocked) throw new Exception("Desktop snapshot escaped before hello.ack");
        Console.WriteLine("PASS: no state frame sent before the relay acknowledges the connection");
        if (executions != 1) throw new Exception($"Expected one execution, observed {executions}");
        if (pairings != 1 || !client.IsCloud || !client.HasActiveSubscribers) throw new Exception("Cloud negotiation/pairing/subscription failed");
        if (confirmed is null || !await confirmed) throw new Exception("Pairing must wait for cloud acknowledgement");
        if (client.State != ConnectionState.Disconnected || client.LastError?.Contains("授权") != true) throw new Exception("Revocation must stop reconnects");
        Console.WriteLine("PASS: cloud native transport rejects expired and wrong-epoch commands before execution");
        Console.WriteLine("PASS: duplicate native command reuses the completed response, without a second execution");
        Console.WriteLine("PASS: cloud negotiation, desktop pairing notification and credential rejection preserve connection semantics");
    }
}
