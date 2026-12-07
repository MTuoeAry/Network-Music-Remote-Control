using System;
using System.IO;
using System.Text.Json;
using System.Threading.Tasks;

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
    public string ServerUrl { get; set; } = "ws://127.0.0.1:8787/ws";

    /// <summary>设备 ID，首次注册后获得。</summary>
    public string? DeviceId { get; set; }

    /// <summary>设备长期凭证，首次注册后获得。</summary>
    public string? DeviceToken { get; set; }

    /// <summary>设备展示名。</summary>
    public string DeviceName { get; set; } = Environment.MachineName;

    /// <summary>开机自启。</summary>
    public bool AutoStart { get; set; }

    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        WriteIndented = true,
    };

    private static string ConfigDirectory =>
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "Nmrc");

    private static string ConfigPath => Path.Combine(ConfigDirectory, "config.json");

    /// <summary>读取配置；文件不存在时返回默认配置。</summary>
    public static ClientConfig Load()
    {
        try
        {
            if (!File.Exists(ConfigPath)) return new ClientConfig();
            string json = File.ReadAllText(ConfigPath);
            return JsonSerializer.Deserialize<ClientConfig>(json) ?? new ClientConfig();
        }
        catch
        {
            // 配置损坏时回退到默认值，避免启动失败
            return new ClientConfig();
        }
    }

    /// <summary>保存配置。</summary>
    public void Save()
    {
        Directory.CreateDirectory(ConfigDirectory);
        string json = JsonSerializer.Serialize(this, JsonOptions);
        File.WriteAllText(ConfigPath, json);
    }

    /// <summary>是否已完成设备注册。</summary>
    public bool IsRegistered => !string.IsNullOrWhiteSpace(DeviceId)
                                && !string.IsNullOrWhiteSpace(DeviceToken);
}
