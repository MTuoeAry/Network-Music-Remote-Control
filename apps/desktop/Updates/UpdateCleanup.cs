using System;
using System.IO;
using System.Linq;
using System.Text.Json;

namespace Nmrc.Desktop.Updates;

/// <summary>只回收本产品已完成/过期的工作文件，不递归删除目录，也不跟随链接。</summary>
public static class UpdateCleanup
{
    private static readonly string[] JobFiles = { "payload.exe", "updater.exe", "update.json", "completed.json" };

    public static void CleanupJobs(string root, DateTime? utcNow = null)
    {
        try
        {
            root = Path.GetFullPath(root);
            if (!Directory.Exists(root) || !WithoutLinks(root)) return;
            foreach (string directory in Directory.EnumerateDirectories(root).Take(64))
            {
                if (!OwnedDirectory(root, directory)) continue;
                string manifest = Path.Combine(directory, "update.json");
                if (!File.Exists(manifest) || !SafeFile(directory, manifest) || new FileInfo(manifest).Length > 8192) continue;
                try
                {
                    var job = JsonSerializer.Deserialize<UpdateJob>(File.ReadAllText(manifest));
                    if (job is null || !Path.IsPathFullyQualified(job.TargetPath)
                        || !string.Equals(Path.GetFileName(job.TargetPath), "Nmrc.Desktop.exe", StringComparison.OrdinalIgnoreCase)) continue;
                    // 活动任务持有 active.lock。中断下载的旧目录等一天再清理；安装器结束的目录可立即回收。
                    bool completed = SafeFile(directory, Path.Combine(directory, "completed.json"));
                    if (!completed && (utcNow ?? DateTime.UtcNow) - Directory.GetLastWriteTimeUtc(directory) < TimeSpan.FromDays(1)) continue;
                    DeleteJob(root, directory);
                }
                catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or JsonException or ArgumentException) { }
            }
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or ArgumentException) { }
    }

    public static void DeleteJob(string root, string directory)
    {
        try
        {
            root = Path.GetFullPath(root);
            directory = Path.GetFullPath(directory);
            if (!OwnedDirectory(root, directory)) return;
            string active = Path.Combine(directory, "active.lock");
            if (File.Exists(active) && !SafeFile(directory, active)) return;
            using (var lease = File.Open(active, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None))
            {
                // 所有已知文件都须可独占打开；运行中的 updater.exe 仍锁住时整个目录留待下次回收。
                foreach (string name in JobFiles)
                {
                    string file = Path.Combine(directory, name);
                    if (!File.Exists(file)) continue;
                    if (!SafeFile(directory, file)) return;
                    using var unlocked = File.Open(file, FileMode.Open, FileAccess.ReadWrite, FileShare.None);
                }
                foreach (string name in JobFiles)
                {
                    string file = Path.Combine(directory, name);
                    if (SafeFile(directory, file)) File.Delete(file);
                }
            }
            if (SafeFile(directory, active)) File.Delete(active);
            // 非递归；目录中如有未知文件或子目录，保留它们。
            if (OwnedDirectory(root, directory) && !Directory.EnumerateFileSystemEntries(directory).Any()) Directory.Delete(directory);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or ArgumentException) { }
    }

    public static void CleanupBackups(string target, string keep)
    {
        try
        {
            if (!Path.IsPathFullyQualified(target)) return;
            target = Path.GetFullPath(target);
            if (!string.Equals(Path.GetFileName(target), "Nmrc.Desktop.exe", StringComparison.OrdinalIgnoreCase)) return;
            string directory = Path.GetDirectoryName(target)!;
            keep = Path.GetFullPath(keep);
            if (!WithoutLinks(directory) || !SafeFile(directory, keep)) return;
            string prefix = Path.GetFileName(target) + ".previous-";
            if (!Path.GetFileName(keep).StartsWith(prefix, StringComparison.OrdinalIgnoreCase)
                || !Guid.TryParseExact(Path.GetFileName(keep)[prefix.Length..], "N", out _)) return;
            foreach (string file in Directory.EnumerateFiles(directory, prefix + "*").Take(64))
            {
                if (string.Equals(Path.GetFullPath(file), keep, StringComparison.OrdinalIgnoreCase)) continue;
                if (!Guid.TryParseExact(Path.GetFileName(file)[prefix.Length..], "N", out _) || !SafeFile(directory, file)) continue;
                try { File.Delete(file); } catch (IOException) { } catch (UnauthorizedAccessException) { }
            }
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or ArgumentException) { }
    }

    private static bool OwnedDirectory(string root, string directory) =>
        string.Equals(Path.GetDirectoryName(Path.GetFullPath(directory)), root, StringComparison.OrdinalIgnoreCase)
        && Guid.TryParseExact(Path.GetFileName(directory), "N", out _) && Directory.Exists(directory) && WithoutLinks(directory);

    private static bool SafeFile(string directory, string file) => File.Exists(file)
        && string.Equals(Path.GetDirectoryName(Path.GetFullPath(file)), directory, StringComparison.OrdinalIgnoreCase)
        && (File.GetAttributes(file) & (FileAttributes.ReparsePoint | FileAttributes.Directory)) == 0;

    private static bool WithoutLinks(string path)
    {
        for (string? current = Path.GetFullPath(path); current is not null; current = Path.GetDirectoryName(current))
            if ((File.GetAttributes(current) & FileAttributes.ReparsePoint) != 0) return false;
        return true;
    }
}
