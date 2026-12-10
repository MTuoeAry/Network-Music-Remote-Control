using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace Nmrc.Desktop.Updates;

public sealed record DesktopRelease(string Version, string Sha256, long SizeBytes);
public sealed record UpdateTimeouts(TimeSpan Check, TimeSpan Download, TimeSpan Stall)
{
    public static UpdateTimeouts Default { get; } = new(TimeSpan.FromSeconds(15), TimeSpan.FromMinutes(10), TimeSpan.FromSeconds(30));
}

public sealed class ClientUpdater : IDisposable
{
    private readonly HttpClient _http;
    private readonly UpdateTimeouts _timeouts;
    private readonly string _updateRoot;
    private readonly CancellationTokenSource _lifetime = new();
    private bool _disposed;
    public ClientUpdater(ClientConfig config, HttpMessageHandler? handler = null, UpdateTimeouts? timeouts = null, string? updateRoot = null)
    {
        _timeouts = timeouts ?? UpdateTimeouts.Default;
        _updateRoot = updateRoot ?? UpdateInstaller.UpdateRoot;
        if (_timeouts.Check <= TimeSpan.Zero || _timeouts.Download <= TimeSpan.Zero || _timeouts.Stall <= TimeSpan.Zero)
            throw new ArgumentOutOfRangeException(nameof(timeouts));
        _http = new HttpClient(handler ?? new HttpClientHandler { AllowAutoRedirect = false })
        {
            BaseAddress = new Uri(config.ServerUrl.Replace("wss://", "https://").Replace("ws://", "http://")),
            // ResponseHeadersRead 不会把 HttpClient.Timeout 应用于后续内容流。
            // 每个阶段都显式传递有期限的令牌，避免返回响应头后永久卡住。
            Timeout = Timeout.InfiniteTimeSpan,
        };
        _http.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", config.DeviceToken);
        _http.DefaultRequestHeaders.Add("X-NMRC-Device-Id", config.DeviceId);
        _ = CleanupAfterStartupAsync();
    }

    private async Task CleanupAfterStartupAsync()
    {
        try
        {
            // 新版刚启动时安装器仍在确认启动；等它释放文件后回收已完成的工作目录。
            await Task.Delay(TimeSpan.FromSeconds(5), _lifetime.Token);
            await Task.Run(() => UpdateCleanup.CleanupJobs(_updateRoot), _lifetime.Token);
        }
        catch (OperationCanceledException) { }
    }

    public async Task<DesktopRelease?> CheckAsync(CancellationToken cancellationToken = default)
    {
        UpdateCleanup.CleanupJobs(_updateRoot);
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, _lifetime.Token);
        timeout.CancelAfter(_timeouts.Check);
        using var response = await _http.GetAsync("/api/desktop/update", HttpCompletionOption.ResponseHeadersRead, timeout.Token);
        if (response.StatusCode == HttpStatusCode.NotFound) return null;
        if (response.StatusCode == HttpStatusCode.Unauthorized) throw new InvalidOperationException("更新服务未通过设备授权校验，请检查客户端配置。");
        response.EnsureSuccessStatusCode();
        await using var input = await response.Content.ReadAsStreamAsync(timeout.Token);
        using var metadata = new MemoryStream();
        var buffer = new byte[4097];
        int count;
        while ((count = await input.ReadAsync(buffer, timeout.Token)) != 0)
        {
            if (metadata.Length + count > 4096) throw new InvalidDataException("更新信息过大，请稍后重试。");
            metadata.Write(buffer, 0, count);
        }
        var release = JsonSerializer.Deserialize<DesktopRelease>(metadata.ToArray(), new JsonSerializerOptions { PropertyNameCaseInsensitive = true });
        if (release is null || !System.Version.TryParse(release.Version, out _) || release.Sha256 is null || release.Sha256.Length != 64
            || !System.Text.RegularExpressions.Regex.IsMatch(release.Sha256, "^[A-Fa-f0-9]{64}$")
            || release.SizeBytes <= 0 || release.SizeBytes > 512L * 1024 * 1024) throw new InvalidDataException("更新信息不完整，请稍后重试。");
        return release;
    }

    public async Task PrepareAndLaunchAsync(DesktopRelease release, IProgress<int> progress,
        CancellationToken cancellationToken = default, Action? onInstallStarting = null)
    {
        string target = Environment.ProcessPath ?? throw new InvalidOperationException("无法确定当前客户端路径。");
        if (!string.Equals(Path.GetFileName(target), "Nmrc.Desktop.exe", StringComparison.OrdinalIgnoreCase)
            || File.Exists(Path.Combine(Path.GetDirectoryName(target)!, "Nmrc.Desktop.dll")))
            throw new InvalidOperationException("请从分发版单文件客户端执行更新。");
        string directory = Path.Combine(_updateRoot, Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(directory);
        bool launched = false;
        string jobPath = Path.Combine(directory, "update.json");
        using var active = File.Open(Path.Combine(directory, "active.lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
        try
        {
            await File.WriteAllTextAsync(jobPath, JsonSerializer.Serialize(new UpdateJob(target, Environment.ProcessId, release.Version, release.Sha256)), cancellationToken);
            string payload = Path.Combine(directory, "payload.exe");
            await DownloadPackageAsync(release, payload, progress, cancellationToken);
            var binaryVersion = FileVersionInfo.GetVersionInfo(payload);
            string actualVersion = $"{binaryVersion.FileMajorPart}.{binaryVersion.FileMinorPart}.{binaryVersion.FileBuildPart}";
            if (actualVersion != release.Version) throw new InvalidDataException("更新包版本与更新信息不一致。");
            string helper = Path.Combine(directory, "updater.exe");
            File.Copy(target, helper);
            cancellationToken.ThrowIfCancellationRequested();
            _lifetime.Token.ThrowIfCancellationRequested();
            // 从此处开始交给安装器，不再接受取消；回调与启动之间没有 await。
            onInstallStarting?.Invoke();
            var start = new ProcessStartInfo(helper) { UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = directory };
            start.ArgumentList.Add("--apply-update");
            start.ArgumentList.Add(jobPath);
            _ = Process.Start(start) ?? throw new IOException("无法启动更新程序，当前版本未改动。");
            launched = true;
        }
        finally
        {
            active.Dispose();
            if (!launched) UpdateCleanup.DeleteJob(_updateRoot, directory);
        }
    }

    /// <summary>下载、大小和哈希核验；取消或网络失败即删除本次未完成包，不触碰客户端。</summary>
    public async Task DownloadPackageAsync(DesktopRelease release, string payload, IProgress<int> progress, CancellationToken cancellationToken = default)
    {
        if (File.Exists(payload)) throw new IOException("下载目标已经存在。");
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, _lifetime.Token);
        timeout.CancelAfter(_timeouts.Download);
        using var idle = CancellationTokenSource.CreateLinkedTokenSource(timeout.Token);
        idle.CancelAfter(_timeouts.Stall);
        bool created = false;
        bool complete = false;
        try
        {
            using var response = await _http.GetAsync("/api/desktop/update/download?version=" + Uri.EscapeDataString(release.Version), HttpCompletionOption.ResponseHeadersRead, idle.Token);
            response.EnsureSuccessStatusCode();
            if (response.Content.Headers.ContentLength is { } length && length != release.SizeBytes) throw new InvalidDataException("更新包大小与更新信息不一致。");
            await using (var input = await response.Content.ReadAsStreamAsync(idle.Token))
            await using (var output = File.Create(payload))
            {
                created = true;
                var buffer = new byte[128 * 1024];
                long downloaded = 0;
                int count;
                while ((count = await input.ReadAsync(buffer, idle.Token)) != 0)
                {
                    idle.CancelAfter(_timeouts.Stall);
                    downloaded += count;
                    if (downloaded > release.SizeBytes) throw new InvalidDataException("更新包大小异常。");
                    await output.WriteAsync(buffer.AsMemory(0, count), idle.Token);
                    progress.Report((int)(downloaded * 100 / release.SizeBytes));
                }
                if (downloaded != release.SizeBytes) throw new InvalidDataException("更新包未下载完整，请重试。");
            }
            idle.CancelAfter(Timeout.InfiniteTimeSpan);
            await using (var file = File.OpenRead(payload))
            {
                string hash = Convert.ToHexString(await SHA256.HashDataAsync(file, timeout.Token));
                if (!string.Equals(hash, release.Sha256, StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException("更新包校验失败，当前版本不会被替换。");
            }
            timeout.Token.ThrowIfCancellationRequested();
            complete = true;
        }
        finally
        {
            if (created && !complete)
            {
                try { File.Delete(payload); } catch (IOException) { } catch (UnauthorizedAccessException) { }
            }
        }
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        _lifetime.Cancel();
        _http.Dispose();
    }
}
