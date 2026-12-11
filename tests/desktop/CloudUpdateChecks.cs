using System.Diagnostics;
using System.Security.Cryptography;
using System.Text.Json;
using Nmrc.Desktop;
using Nmrc.Desktop.Updates;

internal static class CloudUpdateChecks
{
    /// <summary>Real private-release download check; never starts an installer.</summary>
    public static async Task RunAsync(string profileDirectory, string? baselinePackage = null)
    {
        string root = Path.GetFullPath(".temp");
        string profile = Path.GetFullPath(profileDirectory);
        if (!profile.StartsWith(root + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("仅允许使用 .temp 下的独立测试配置。");
        var config = ClientConfig.Load(profile);
        string host = new Uri(config.ServerUrl).Host;
        bool production = host is "music.orangestar.asia" or "orange-remote-staging.orangestar.asia";
        if (!config.IsRegistered || (production && Environment.GetEnvironmentVariable("NMRC_ALLOW_PRODUCTION") != "CONFIRMED")
            || (!production && !host.EndsWith(".workers.dev", StringComparison.OrdinalIgnoreCase)))
            throw new InvalidOperationException("需要隔离配置和可信云端；正式只读下载检查需显式启用 NMRC_ALLOW_PRODUCTION。");

        string job = Path.Combine(root, "cloud-update", Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(job);
        string payload = Path.Combine(job, "payload.exe");
        using var updater = new ClientUpdater(config, updateRoot: Path.Combine(job, "jobs"));
        try
        {
            var release = await updater.CheckAsync() ?? throw new InvalidOperationException("测试更新包尚未提供，请先配置私有 Release。");
            await updater.DownloadPackageAsync(release, payload, new Progress<int>(_ => { }));
            await using var stream = File.OpenRead(payload);
            string digest = Convert.ToHexString(await SHA256.HashDataAsync(stream));
            var version = FileVersionInfo.GetVersionInfo(payload);
            string actualVersion = $"{version.FileMajorPart}.{version.FileMinorPart}.{version.FileBuildPart}";
            if (!digest.Equals(release.Sha256, StringComparison.OrdinalIgnoreCase)
                || stream.Length != release.SizeBytes || actualVersion != release.Version)
                throw new InvalidDataException("下载包的版本、大小或哈希不一致。");
            await File.WriteAllTextAsync(Path.Combine(job, "verified.json"), JsonSerializer.Serialize(release));
            Console.WriteLine($"PASS: private cloud update {release.Version}, {release.SizeBytes} bytes, exact SHA-256 and file version verified; installer was not launched");
            if (baselinePackage is not null)
                await CheckReplacementAsync(job, baselinePackage, payload, release.Sha256);
        }
        finally
        {
            // Only the one owned payload is removed. Installed applications,
            // configuration, rollback copies and authorizations are untouched.
            if (File.Exists(payload)) File.Delete(payload);
        }
    }

    internal static async Task CheckReplacementAsync(string job, string baseline, string payload, string digest)
    {
        // Read the installed image only; all replacements stay inside this
        // invocation's owned directory. No process or production IPC is used.
        string directory = Path.Combine(job, "replacement");
        Directory.CreateDirectory(directory);
        string target = Path.Combine(directory, "Nmrc.Desktop.exe");
        try
        {
            File.Copy(Path.GetFullPath(baseline), target);
            string original = await HashAsync(target);
            bool rejected = false;
            try
            {
                await UpdateInstaller.ReplaceAsync(target, payload, digest,
                    () => throw new IOException("intentional isolated startup failure"));
            }
            catch (IOException ex) when (ex.Message == "intentional isolated startup failure")
            {
                rejected = true;
            }
            if (!rejected || await HashAsync(target) != original)
                throw new InvalidDataException("隔离副本未恢复原文件。");
            Console.WriteLine("PASS: downloaded real package restores exact original image after simulated startup failure");
            await UpdateInstaller.ReplaceAsync(target, payload, digest, () => Task.CompletedTask);
            if (!string.Equals(await HashAsync(target), digest, StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException("隔离副本替换结果不一致。");
            Console.WriteLine("PASS: downloaded real package replaces isolated image; no application was launched or installed");
        }
        finally
        {
            // Only flat files created in this owned directory, no recursive delete.
            foreach (string path in Directory.GetFiles(directory)) File.Delete(path);
            Directory.Delete(directory);
        }
    }

    private static async Task<string> HashAsync(string path)
    {
        await using var stream = File.OpenRead(path);
        return Convert.ToHexString(await SHA256.HashDataAsync(stream));
    }
}
