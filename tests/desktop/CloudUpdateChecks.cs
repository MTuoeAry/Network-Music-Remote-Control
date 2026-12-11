using System.Diagnostics;
using System.Security.Cryptography;
using System.Text.Json;
using Nmrc.Desktop;
using Nmrc.Desktop.Updates;

internal static class CloudUpdateChecks
{
    /// <summary>Real private-release download check; never starts an installer.</summary>
    public static async Task RunAsync(string profileDirectory)
    {
        string root = Path.GetFullPath(".temp");
        string profile = Path.GetFullPath(profileDirectory);
        if (!profile.StartsWith(root + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("仅允许使用 .temp 下的独立测试配置。");
        var config = ClientConfig.Load(profile);
        if (!config.IsRegistered || new Uri(config.ServerUrl).Host != "orange-remote-staging.orangestar.asia")
            throw new InvalidOperationException("需要已登记的测试云端身份，不能使用正式连接。");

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
        }
        finally
        {
            // Only the one owned payload is removed. Installed applications,
            // configuration, rollback copies and authorizations are untouched.
            if (File.Exists(payload)) File.Delete(payload);
        }
    }
}
