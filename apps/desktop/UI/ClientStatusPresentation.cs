using System;
using System.IO;
using System.Net.Http;
using System.Text.Json;
using Nmrc.Desktop.Net;

namespace Nmrc.Desktop.UI;

/// <summary>UI wording only: report observed data without inferring a cause or a physical device.</summary>
public static class ClientStatusPresentation
{
    public static string ConnectionExplanation(ConnectionState state, string? issue)
        => !string.IsNullOrWhiteSpace(issue) ? issue : state switch
        {
            ConnectionState.Connected => "当前连接已通过中转服务授权校验",
            ConnectionState.Connecting => "正在等待连接与授权校验",
            ConnectionState.Reconnecting => "连接已中断，正在重新连接",
            _ => "当前未建立中转连接",
        };

    public static string EntrySummary(EntryHealth health)
    {
        string host = Uri.TryCreate(health.PublicBaseUrl, UriKind.Absolute, out var uri) ? " · " + uri.Host : "";
        return health.State switch
        {
            EntryHealthState.Healthy => "最近检查通过" + host,
            EntryHealthState.Unreachable => "最近检查未通过" + host,
            _ => health.CheckedAt == default ? "尚未检查" : "最近检查无法确认公网入口",
        };
    }

    public static string EntryDetail(EntryHealth health)
    {
        // Keep an observed HTTP status without repeating the monitor's inferred process diagnosis.
        string http = health.Detail?.StartsWith("HTTP ", StringComparison.Ordinal) == true
            ? "（" + health.Detail.Split('：')[0] + "）" : "";
        return health.State switch
        {
            EntryHealthState.Healthy => "电脑端最近一次访问公网入口成功。手机端的网络与授权状态仍以手机实际显示为准。",
            EntryHealthState.Unreachable => health.Issue switch
            {
                EntryHealthIssue.Dns => "检查时电脑无法解析入口域名，请检查网络与 DNS 设置。",
                EntryHealthIssue.TunnelDown => $"检查时公网入口返回隧道错误{http}，请检查隧道连接。",
                EntryHealthIssue.BackendDown => $"检查时公网入口返回服务异常{http}，请检查中转服务与隧道。",
                _ => "检查时访问公网入口失败：" + (health.Detail ?? "未提供详细原因"),
            },
            _ => health.Detail ?? "尚未取得公网入口的检查结果。",
        };
    }

    public static string CheckedAt(EntryHealth health)
        => health.CheckedAt == default ? "" : $"检查时间 {health.CheckedAt.ToLocalTime():MM-dd HH:mm:ss}";

    public static string Timestamp(long value)
    {
        if (value <= 0) return "时间未提供";
        try { return DateTimeOffset.FromUnixTimeMilliseconds(value).ToLocalTime().ToString("MM-dd HH:mm"); }
        catch (ArgumentOutOfRangeException) { return "时间无效"; }
    }

    public static string BindingState(BoundClient binding, bool current)
    {
        string state = binding.Connected ? $"在线 · 绑定于 {Timestamp(binding.BoundAt)}"
            : binding.LastSeenAt is > 0 ? $"离线 · 最后活跃 {Timestamp(binding.LastSeenAt.Value)}"
            : $"离线 · 绑定于 {Timestamp(binding.BoundAt)}";
        return current ? state : "上次记录：" + state;
    }

    public static string BindingActivity(BoundClient binding)
        => binding.Connected ? "当前在线"
            : binding.LastSeenAt is > 0 ? "最后活跃 " + Timestamp(binding.LastSeenAt.Value)
            : "绑定于 " + Timestamp(binding.BoundAt);

    public static string EmptyBindings(bool loaded, bool current, bool connected)
        => !loaded ? connected ? "等待服务器返回授权列表；若长时间未显示，请点击刷新。" : "授权列表尚未读取，请连接后刷新。"
            : !current ? "上次读取的授权列表为空，等待重新确认。"
            : "暂无手机授权，扫码绑定后会显示在这里。";

    public static string RevocationPendingState => "等待联网后完成撤销";

    public static string RevocationNotice(RevocationOutcome outcome) => outcome == RevocationOutcome.Confirmed
        ? "服务器已确认撤销授权。"
        : "已暂停该入口的控制权限，等待联网后完成撤销。";

    public static string RevocationRetryNotice => "撤销尚未完成，稍后会自动重试。";

    public static string PairingValidity(long expiresAt, long now)
    {
        if (expiresAt == 0) return "不会自动过期 · 绑定一次或换码后失效";
        if (expiresAt <= now) return "二维码已过期，请重新生成";
        var remaining = TimeSpan.FromMilliseconds(expiresAt - now);
        return $"有效期剩余 {(long)remaining.TotalMinutes} 分 {remaining.Seconds} 秒";
    }

    public static string UpdateFailure(Exception error) => error switch
    {
        OperationCanceledException => "更新请求超时或已中止，请重试。",
        HttpRequestException => $"更新请求失败：{error.Message} 请稍后重试。",
        JsonException => "更新服务返回信息异常，请稍后重试。",
        UnauthorizedAccessException => "更新文件或目录访问被拒绝，请检查目录权限后重试。",
        InvalidDataException => error.Message,
        IOException => $"更新文件读写失败：{error.Message} 请检查磁盘空间、目录权限或文件占用。",
        _ => error.Message,
    };
}
