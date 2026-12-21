using System;
using System.IO;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Security.Cryptography;
using System.Text.RegularExpressions;

namespace Nmrc.Desktop;

/// <summary>
/// 客户端本地配置与设备凭证。
/// </summary>
/// <remarks>
/// 凭证存储在用户本地目录（%APPDATA%\Nmrc），仅当前用户可读。
/// 严禁在代码中硬编码任何敏感凭证。
/// </remarks>
public sealed class ClientConfig
{
    /// <summary>服务端地址（WebSocket）。</summary>
    public const string PublicServerUrl = "wss://music.orangestar.asia/ws";
    public string ServerUrl { get; set; } = PublicServerUrl;

    /// <summary>设备 ID，首次注册后获得。</summary>
    public string? DeviceId { get; set; }

    /// <summary>设备长期凭证，首次注册后获得。</summary>
    public string? DeviceToken { get; set; }

    /// <summary>设备展示名。</summary>
    public string DeviceName { get; set; } = Environment.MachineName;

    /// <summary>开机自启。</summary>
    public bool AutoStart { get; set; }

    /// <summary>SMTC source app ID to pin; null preserves the existing follow-system behavior.</summary>
    public string? PreferredPlayerId { get; set; }

    [JsonIgnore]
    public string? RecoveryNotice { get; private set; }

    private static readonly object StorageLock = new();
    private string? _storageDirectory;

    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        WriteIndented = true,
    };

    /// <summary>Explicit development profile. Never selected automatically.</summary>
    public static string? ProfileDirectory { get; set; }
    public static bool IsIsolatedProfile => ProfileDirectory is not null;
    private static string ConfigDirectory => ProfileDirectory ??
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "Nmrc");

    /// <summary>仅读取不到任何历史配置时视为新安装；损坏时恢复同一身份，不能静默重新注册。</summary>
    public static ClientConfig Load(string? directory = null)
    {
        lock (StorageLock)
        {
            string storage = Path.GetFullPath(directory ?? ConfigDirectory);
            string path = Path.Combine(storage, "config.json");
            var primary = ReadValid(path, out var primaryError);
            var backup = ReadValid(path + ".bak", out var backupError);
            if (primary is { IsRegistered: false } && backupError is not null)
                throw new InvalidDataException("恢复备份暂时无法确认设备身份，已保留文件并停止启动，避免重复注册。请检查配置目录的权限与空间：" + storage);
            // 首次注册时先落盘已注册备份；断电若发生在主文件替换前，仍恢复已签发的身份。
            if (primary is not null && (primary.IsRegistered || backup?.IsRegistered != true))
            {
                primary._storageDirectory = storage;
                if (backup is null || !SameIdentity(primary, backup))
                {
                    try { AtomicWrite(path + ".bak", Serialize(primary)); }
                    catch (Exception ex) when (IsStorageError(ex)) { primary.RecoveryNotice = "配置已读取，但恢复备份暂时无法写入，请检查配置目录的权限与空间。"; }
                }
                return primary;
            }
            if (backup is { IsRegistered: true })
            {
                backup._storageDirectory = storage;
                backup.RecoveryNotice = "已从有效备份恢复电脑配置，原设备身份和手机授权保持不变。";
                try { AtomicWrite(path, Serialize(backup)); }
                catch (Exception ex) when (IsStorageError(ex)) { backup.RecoveryNotice = "已读取有效备份，原设备身份可继续使用；主配置暂时无法修复，请检查配置目录的权限与空间。"; }
                return backup;
            }
            if (primaryError is null && backupError is null) return new ClientConfig { _storageDirectory = storage };
            throw new InvalidDataException("电脑配置及恢复备份无法读取，已保留原文件并停止启动，避免丢失原设备身份。请检查配置目录的权限与空间，或从自己的有效备份恢复配置；不要删除文件重新绑定。配置目录：" + storage);
        }
    }

    /// <summary>保存配置。</summary>
    public void Save()
    {
        lock (StorageLock)
        {
            Validate();
            string path = Path.Combine(_storageDirectory ?? ConfigDirectory, "config.json");
            var previous = ReadValid(path, out var readError);
            if (readError is UnauthorizedAccessException or IOException)
                throw new IOException("无法安全读取原配置，本次未保存。请检查配置目录的权限与空间。", readError);
            if (previous?.IsRegistered == true && !SameIdentity(previous, this))
                throw new InvalidDataException("本次配置的设备身份与原配置不同，已取消保存，避免覆盖原有授权。");
            if (previous?.IsRegistered != true)
            {
                var savedIdentity = ReadValid(path + ".bak", out var backupError);
                if (backupError is not null)
                    throw new InvalidDataException("恢复备份的身份暂时无法确认，已取消保存，避免覆盖原有授权。");
                if (savedIdentity is { IsRegistered: true } && !SameIdentity(savedIdentity, this))
                    throw new InvalidDataException("本次配置的设备身份与有效备份不同，已取消保存，避免覆盖原有授权。");
            }
            string json = Serialize(this);
            if (previous is not null && SameIdentity(previous, this))
                AtomicWrite(path, json, path + ".bak");
            else
            {
                // 首次注册和损坏恢复不能把旧的空白/损坏文件覆盖到唯一有效备份。
                AtomicWrite(path + ".bak", json);
                AtomicWrite(path, json);
            }
        }
    }

    /// <summary>首次安装导入维护者签发的设备文件；沿用已有备份与原子保存规则。</summary>
    public static ClientConfig ImportEnrollment(string file, string? directory = null)
    {
        lock (StorageLock)
        {
            var current = Load(directory);
            if (current.IsRegistered)
                throw new InvalidDataException("这台电脑已有授权，无需重新导入。已保留原配置。");
            var imported = ReadValid(Path.GetFullPath(file), out var error);
            if (error is not null || imported?.IsRegistered != true)
                throw new InvalidDataException("授权文件无效或不完整，请使用维护者提供的原文件。");
            if (!Uri.TryCreate(imported.ServerUrl, UriKind.Absolute, out var server)
                || server.AbsoluteUri != PublicServerUrl
                || !System.Text.RegularExpressions.Regex.IsMatch(imported.DeviceId!, "^[A-Za-z0-9_-]{1,256}$")
                || !System.Text.RegularExpressions.Regex.IsMatch(imported.DeviceToken!, "^[A-Za-z0-9_-]{20,256}$"))
                throw new InvalidDataException("授权文件不是有效的 Orange Remote 正式设备授权。");
            imported._storageDirectory = current._storageDirectory;
            imported.AutoStart = current.AutoStart;
            imported.PreferredPlayerId = current.PreferredPlayerId;
            imported.Save();
            imported.ClearPendingEnrollment();
            return imported;
        }
    }

    public static void ValidateServerUrl(string value)
    {
        if (!Uri.TryCreate(value, UriKind.Absolute, out var uri) || uri.Scheme is not ("ws" or "wss")
            || string.IsNullOrWhiteSpace(uri.Host) || !string.IsNullOrEmpty(uri.UserInfo) || !string.IsNullOrEmpty(uri.Fragment))
            throw new InvalidDataException("服务器地址应为有效的 ws:// 或 wss:// 地址，且不能包含用户名、密码或片段。");
    }

    /// <summary>Persist a fresh identity BEFORE its first network request; retries reuse it.</summary>
    public DeviceEnrollmentIdentity PrepareAutomaticEnrollment()
    {
        lock (StorageLock)
        {
            string storage = _storageDirectory ?? ConfigDirectory;
            var saved = Load(storage);
            if (saved.IsRegistered)
            {
                // Also handles a successful backup write followed by a failed primary write.
                ServerUrl = saved.ServerUrl; DeviceName = saved.DeviceName;
                AutoStart = saved.AutoStart; PreferredPlayerId = saved.PreferredPlayerId;
                DeviceId = saved.DeviceId; DeviceToken = saved.DeviceToken;
                return new DeviceEnrollmentIdentity { ServerUrl = saved.ServerUrl, DeviceId = saved.DeviceId!, DeviceToken = saved.DeviceToken! };
            }
            Validate();
            var server = new Uri(ServerUrl);
            if (IsIsolatedProfile && (server.Host == new Uri(PublicServerUrl).Host || server.Host == "orange-remote-staging.orangestar.asia"))
                throw new InvalidDataException("测试配置需要指定独立测试服务，不能在正式服务上自动登记。");
            if (ServerUrl != PublicServerUrl && !(IsIsolatedProfile && (server.Scheme == "wss" || server.IsLoopback)))
                throw new InvalidDataException("自动连接仅用于正式服务；其他服务请使用明确的测试配置。");
            string path = Path.Combine(storage, "enrollment.pending.json");
            if (File.Exists(path))
            {
                if (new FileInfo(path).Length > 16 * 1024) throw new InvalidDataException("首次连接记录无法读取，请保留文件并联系维护者。");
                DeviceEnrollmentIdentity? pending;
                try { pending = JsonSerializer.Deserialize<DeviceEnrollmentIdentity>(File.ReadAllText(path)); }
                catch (JsonException) { throw new InvalidDataException("首次连接记录无法读取，请保留文件并联系维护者。"); }
                if (pending is null || pending.ServerUrl != ServerUrl
                    || pending.DeviceId is null || !Regex.IsMatch(pending.DeviceId, "^dev_[a-f0-9]{32}$")
                    || pending.DeviceToken is null || !Regex.IsMatch(pending.DeviceToken, "^[A-Za-z0-9_-]{43}$"))
                    throw new InvalidDataException("首次连接记录与当前服务不一致，请保留文件并联系维护者。");
                return pending;
            }
            var identity = new DeviceEnrollmentIdentity
            {
                ServerUrl = ServerUrl,
                DeviceId = "dev_" + Guid.NewGuid().ToString("N"),
                DeviceToken = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)).TrimEnd('=').Replace('+', '-').Replace('/', '_'),
            };
            AtomicWrite(path, JsonSerializer.Serialize(identity, JsonOptions));
            return identity;
        }
    }

    /// <summary>Called only after the server confirms the pending identity.</summary>
    public void CompleteAutomaticEnrollment(DeviceEnrollmentIdentity identity)
    {
        lock (StorageLock)
        {
            var pending = PrepareAutomaticEnrollment();
            if (pending.ServerUrl != identity.ServerUrl || pending.DeviceId != identity.DeviceId || pending.DeviceToken != identity.DeviceToken)
                throw new InvalidDataException("首次连接身份发生变化，已停止保存，原配置保持不变。");
            if (!IsRegistered)
            {
                DeviceId = identity.DeviceId; DeviceToken = identity.DeviceToken;
                try { Save(); }
                catch { DeviceId = null; DeviceToken = null; throw; }
            }
            ClearPendingEnrollment();
        }
    }

    private void ClearPendingEnrollment()
    {
        // Only after saving the active identity and its backup, including explicit file recovery.
        try { File.Delete(Path.Combine(_storageDirectory ?? ConfigDirectory, "enrollment.pending.json")); }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { /* The active config takes precedence. */ }
    }

    private void Validate()
    {
        if (PreferredPlayerId is { Length: > 512 }) throw new InvalidDataException("播放器标识过长。");
        ValidateServerUrl(ServerUrl);
        if (string.IsNullOrWhiteSpace(DeviceName) || DeviceName.Length > 64)
            throw new InvalidDataException("电脑名称应为 1 至 64 个字符。");
        if (string.IsNullOrWhiteSpace(DeviceId) != string.IsNullOrWhiteSpace(DeviceToken)
            || DeviceId?.Length > 256 || DeviceToken?.Length > 4096)
            throw new InvalidDataException("电脑身份信息不完整，请使用有效备份恢复。");
    }

    private static ClientConfig? ReadValid(string path, out Exception? error)
    {
        error = null;
        try
        {
            if (new FileInfo(path).Length > 64 * 1024) throw new InvalidDataException("配置文件过大。");
            string json = File.ReadAllText(path);
            using var document = JsonDocument.Parse(json);
            var root = document.RootElement;
            // {} / null / 字段缺失也属于损坏，不能被属性默认值掩盖成新安装。
            if (root.ValueKind != JsonValueKind.Object || !root.TryGetProperty("ServerUrl", out _)
                || !root.TryGetProperty("DeviceName", out _) || !root.TryGetProperty("AutoStart", out _)
                || !root.TryGetProperty("DeviceId", out _) || !root.TryGetProperty("DeviceToken", out _))
                throw new InvalidDataException("配置字段缺失。");
            var config = JsonSerializer.Deserialize<ClientConfig>(json) ?? throw new InvalidDataException("配置为空。");
            config.Validate();
            return config;
        }
        catch (Exception ex) when (ex is FileNotFoundException or DirectoryNotFoundException)
        {
            if (Directory.Exists(path)) error = new InvalidDataException("配置文件路径被目录占用。");
            return null;
        }
        catch (Exception ex) when (IsStorageError(ex)) { error = ex; return null; }
    }

    private static bool IsStorageError(Exception ex) => ex is IOException or InvalidDataException or UnauthorizedAccessException or JsonException or ArgumentException;
    private static string Serialize(ClientConfig config) => JsonSerializer.Serialize(config, JsonOptions);
    private static bool SameIdentity(ClientConfig a, ClientConfig b) => a.DeviceId == b.DeviceId && a.DeviceToken == b.DeviceToken;

    private static void AtomicWrite(string path, string json, string? backup = null)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        string temporary = path + ".writing-" + Guid.NewGuid().ToString("N");
        try
        {
            using (var stream = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                byte[] bytes = Encoding.UTF8.GetBytes(json);
                stream.Write(bytes);
                stream.Flush(flushToDisk: true);
            }
            if (File.Exists(path)) File.Replace(temporary, path, backup);
            else File.Move(temporary, path);
        }
        finally { if (File.Exists(temporary)) File.Delete(temporary); }
    }

    /// <summary>是否已完成设备注册。</summary>
    [JsonIgnore]
    public bool IsRegistered => !string.IsNullOrWhiteSpace(DeviceId)
                                && !string.IsNullOrWhiteSpace(DeviceToken);
}
