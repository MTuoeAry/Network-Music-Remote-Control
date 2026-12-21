using System;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace Nmrc.Desktop.Net;

public static class DeviceEnrollmentClient
{
    public static async Task EnrollAsync(ClientConfig config, CancellationToken cancellationToken, HttpClient? transport = null)
    {
        if (config.IsRegistered) return;
        var identity = config.PrepareAutomaticEnrollment();
        if (config.IsRegistered) return;
        // Never follow a redirect with the pending secret, including cross-origin redirects.
        using var owned = transport is null ? new HttpClient(new HttpClientHandler { AllowAutoRedirect = false })
            { Timeout = TimeSpan.FromSeconds(15), MaxResponseContentBufferSize = 16_384 } : null;
        var client = transport ?? owned!;
        var server = new Uri(identity.ServerUrl);
        var endpoint = new UriBuilder(server) { Scheme = server.Scheme == "wss" ? "https" : "http", Path = "/api/device/register", Query = "", Fragment = "" }.Uri;
        using var request = new HttpRequestMessage(HttpMethod.Post, endpoint)
        {
            Content = new StringContent(JsonSerializer.Serialize(new { deviceName = config.DeviceName }), Encoding.UTF8, "application/json"),
        };
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", identity.DeviceToken);
        request.Headers.Add("X-Nmrc-Device-Id", identity.DeviceId);
        using var response = await client.SendAsync(request, cancellationToken);
        if (!response.IsSuccessStatusCode)
        {
            string message = response.StatusCode switch
            {
                HttpStatusCode.TooManyRequests => "首次连接过于频繁，请稍后重试。重试会继续使用同一份电脑身份。",
                HttpStatusCode.Forbidden => "这台电脑暂时无法接入，请联系维护者核对授权。",
                HttpStatusCode.Conflict => "电脑身份无法确认，请保留本机配置并联系维护者。",
                HttpStatusCode.NotFound => "此服务尚未开放自动连接，请稍后重试或联系维护者。",
                _ => "云端暂时无法完成首次连接，请稍后重试。",
            };
            throw new InvalidOperationException(message);
        }
        using var document = JsonDocument.Parse(await response.Content.ReadAsStringAsync(cancellationToken));
        if (document.RootElement.ValueKind != JsonValueKind.Object
            || !document.RootElement.TryGetProperty("deviceId", out var confirmedId)
            || confirmedId.ValueKind != JsonValueKind.String || confirmedId.GetString() != identity.DeviceId)
            throw new InvalidDataException("云端返回的电脑身份不一致，已停止保存，请稍后重试。");
        config.CompleteAutomaticEnrollment(identity);
    }
}
