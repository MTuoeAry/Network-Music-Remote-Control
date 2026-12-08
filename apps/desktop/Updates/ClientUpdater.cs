using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text.Json;
using System.Threading.Tasks;

namespace Nmrc.Desktop.Updates;

public sealed record DesktopRelease(string Version, string Sha256, long SizeBytes);

public sealed class ClientUpdater : IDisposable
{
    private readonly HttpClient _http;
    public ClientUpdater(ClientConfig config)
    {
        _http = new HttpClient(new HttpClientHandler { AllowAutoRedirect = false })
        {
            BaseAddress = new Uri(config.ServerUrl.Replace("wss://", "https://").Replace("ws://", "http://")),
            Timeout = TimeSpan.FromMinutes(10),
        };
        _http.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", config.DeviceToken);
        _http.DefaultRequestHeaders.Add("X-NMRC-Device-Id", config.DeviceId);
    }

    public async Task<DesktopRelease?> CheckAsync()
    {
        using var response = await _http.GetAsync("/api/desktop/update");
        if (response.StatusCode == HttpStatusCode.NotFound) return null;
        if (response.StatusCode == HttpStatusCode.Unauthorized) throw new InvalidOperationException("更新服务未通过设备授权校验，请检查客户端配置。");
        response.EnsureSuccessStatusCode();
        var release = JsonSerializer.Deserialize<DesktopRelease>(await response.Content.ReadAsStringAsync(), new JsonSerializerOptions { PropertyNameCaseInsensitive = true });
        if (release is null || !System.Version.TryParse(release.Version, out _) || release.Sha256 is null || release.Sha256.Length != 64
            || !System.Text.RegularExpressions.Regex.IsMatch(release.Sha256, "^[A-Fa-f0-9]{64}$")
            || release.SizeBytes <= 0 || release.SizeBytes > 512L * 1024 * 1024) throw new InvalidDataException("更新信息不完整，请稍后重试。");
        return release;
    }

    public async Task PrepareAndLaunchAsync(DesktopRelease release, IProgress<int> progress)
    {
        string target = Environment.ProcessPath ?? throw new InvalidOperationException("无法确定当前客户端路径。");
        if (!string.Equals(Path.GetFileName(target), "Nmrc.Desktop.exe", StringComparison.OrdinalIgnoreCase)
            || File.Exists(Path.Combine(Path.GetDirectoryName(target)!, "Nmrc.Desktop.dll")))
            throw new InvalidOperationException("请从分发版单文件客户端执行更新。");
        string directory = Path.Combine(UpdateInstaller.UpdateRoot, Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(directory);
        string payload = Path.Combine(directory, "payload.exe");
        using var response = await _http.GetAsync("/api/desktop/update/download?version=" + Uri.EscapeDataString(release.Version), HttpCompletionOption.ResponseHeadersRead);
        response.EnsureSuccessStatusCode();
        if (response.Content.Headers.ContentLength is { } length && length != release.SizeBytes) throw new InvalidDataException("更新包大小与更新信息不一致。");
        await using (var input = await response.Content.ReadAsStreamAsync())
        await using (var output = File.Create(payload))
        {
            var buffer = new byte[128 * 1024];
            long downloaded = 0;
            int count;
            while ((count = await input.ReadAsync(buffer)) != 0)
            {
                downloaded += count;
                if (downloaded > release.SizeBytes) throw new InvalidDataException("更新包大小异常。");
                await output.WriteAsync(buffer.AsMemory(0, count));
                progress.Report((int)(downloaded * 100 / release.SizeBytes));
            }
            if (downloaded != release.SizeBytes) throw new InvalidDataException("更新包未下载完整，请重试。");
        }
        await using (var file = File.OpenRead(payload))
        {
            string hash = Convert.ToHexString(await SHA256.HashDataAsync(file));
            if (!string.Equals(hash, release.Sha256, StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException("更新包校验失败，当前版本不会被替换。");
        }
        var binaryVersion = FileVersionInfo.GetVersionInfo(payload);
        string actualVersion = $"{binaryVersion.FileMajorPart}.{binaryVersion.FileMinorPart}.{binaryVersion.FileBuildPart}";
        if (actualVersion != release.Version) throw new InvalidDataException("更新包版本与更新信息不一致。");
        string helper = Path.Combine(directory, "updater.exe");
        File.Copy(target, helper);
        string jobPath = Path.Combine(directory, "update.json");
        await File.WriteAllTextAsync(jobPath, JsonSerializer.Serialize(new UpdateJob(target, Environment.ProcessId, release.Version, release.Sha256)));
        var start = new ProcessStartInfo(helper) { UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = directory };
        start.ArgumentList.Add("--apply-update");
        start.ArgumentList.Add(jobPath);
        _ = Process.Start(start) ?? throw new IOException("无法启动更新程序，当前版本未改动。");
    }

    public void Dispose() => _http.Dispose();
}
