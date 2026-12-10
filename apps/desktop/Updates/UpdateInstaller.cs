using System;
using System.Diagnostics;
using System.IO;
using System.Security.Cryptography;
using System.Text.Json;
using System.Threading.Tasks;

namespace Nmrc.Desktop.Updates;

public sealed record UpdateJob(string TargetPath, int OldProcessId, string Version, string Sha256);
public sealed record UpdateResult(bool Success, string Version, string Message);

/// <summary>独立辅助进程等待正常退出后替换文件；启动失败时恢复原文件。</summary>
public static class UpdateInstaller
{
    public static string UpdateRoot => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Nmrc", "updates");
    public static string ResultPath => Path.Combine(UpdateRoot, "last-result.json");

    public static async Task RunAsync(string jobPath)
    {
        UpdateJob? job = null;
        string? validatedTarget = null;
        string? directory = null;
        FileStream? active = null;
        try
        {
            string fullJobPath = Path.GetFullPath(jobPath);
            if (!fullJobPath.StartsWith(Path.GetFullPath(UpdateRoot) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("更新任务目录无效");
            job = JsonSerializer.Deserialize<UpdateJob>(await File.ReadAllTextAsync(fullJobPath))
                ?? throw new InvalidOperationException("更新任务无效");
            string target = Path.GetFullPath(job.TargetPath);
            if (!Path.IsPathFullyQualified(job.TargetPath) || !string.Equals(Path.GetFileName(target), "Nmrc.Desktop.exe", StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("更新目标无效");
            validatedTarget = target;
            directory = Path.GetDirectoryName(fullJobPath)!;
            // 下载端刚交接时可能仍持锁一瞬间；新进程等待同一工作目录的排他租约。
            for (int i = 0; active is null; i++)
            {
                try { active = File.Open(Path.Combine(directory, "active.lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None); }
                catch (IOException) when (i < 20) { await Task.Delay(100); }
            }
            try
            {
                using var old = Process.GetProcessById(job.OldProcessId);
                if (!string.Equals(old.MainModule?.FileName, target, StringComparison.OrdinalIgnoreCase)) throw new InvalidOperationException("客户端进程已变化");
                await old.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(15));
            }
            catch (ArgumentException) { /* 旧客户端已正常退出 */ }

            string payload = Path.Combine(Path.GetDirectoryName(fullJobPath)!, "payload.exe");
            await ReplaceAsync(target, payload, job.Sha256, async () =>
            {
                using var started = Process.Start(new ProcessStartInfo(target) { WorkingDirectory = Path.GetDirectoryName(target)!, UseShellExecute = false })
                    ?? throw new IOException("新版客户端未能启动");
                for (int i = 0; i < 20 && !started.HasExited; i++)
                {
                    if (await LocalControl.SendAsync("version", 600) == job.Version) return;
                    await Task.Delay(500);
                }
                await LocalControl.SendAsync("exit", 1000);
                if (!started.HasExited && !started.WaitForExit(3000)) started.Kill();
                throw new IOException("新版客户端未能完成启动检查");
            });
            WriteResult(new UpdateResult(true, job.Version, "更新成功"));
        }
        catch (Exception ex)
        {
            WriteResult(new UpdateResult(false, job?.Version ?? "未知", $"更新未完成，已保留或恢复原版本：{ex.Message}"));
            if (validatedTarget is not null && File.Exists(validatedTarget) && await LocalControl.SendAsync("version", 500) is null)
            {
                try { Process.Start(new ProcessStartInfo(validatedTarget) { UseShellExecute = false, WorkingDirectory = Path.GetDirectoryName(validatedTarget)! }); }
                catch (Exception) { /* 结果已落盘，下次打开可查看 */ }
            }
        }
        finally
        {
            if (directory is not null && active is not null)
            {
                try
                {
                    File.WriteAllText(Path.Combine(directory, "completed.json"), "{}");
                    File.Delete(Path.Combine(directory, "payload.exe"));
                }
                catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { }
            }
            active?.Dispose();
        }
    }

    public static async Task ReplaceAsync(string target, string payload, string expectedHash, Func<Task> launchAndVerify)
    {
        await using (var input = File.OpenRead(payload))
        {
            string hash = Convert.ToHexString(await SHA256.HashDataAsync(input));
            if (!string.Equals(hash, expectedHash, StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException("更新包校验失败，原版本未改动");
        }
        string incoming = target + ".incoming-" + Guid.NewGuid().ToString("N");
        string backup = target + ".previous-" + Guid.NewGuid().ToString("N");
        File.Copy(payload, incoming);
        bool replaced = false;
        try
        {
            File.Replace(incoming, target, backup);
            replaced = true;
            await launchAndVerify();
            UpdateCleanup.CleanupBackups(target, backup);
        }
        catch
        {
            if (replaced) File.Copy(backup, target, true);
            throw;
        }
        finally
        {
            if (File.Exists(incoming)) File.Delete(incoming);
        }
    }

    private static void WriteResult(UpdateResult result)
    {
        Directory.CreateDirectory(UpdateRoot);
        File.WriteAllText(ResultPath, JsonSerializer.Serialize(result));
    }
}
