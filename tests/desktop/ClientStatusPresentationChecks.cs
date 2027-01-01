using System.Net;
using Nmrc.Desktop;
using Nmrc.Desktop.Net;
using Nmrc.Desktop.UI;

internal static class ClientStatusPresentationChecks
{
    public static void Run()
    {
        var time = new DateTimeOffset(2026, 12, 11, 8, 9, 10, TimeSpan.FromHours(8));
        var unknown = new EntryHealth(EntryHealthState.Unknown, null, null, default);
        Require(ClientStatusPresentation.EntrySummary(unknown) == "尚未检查"
            && ClientStatusPresentation.CheckedAt(unknown) == "", "no observation is not a healthy result");
        var localOnly = unknown with { Detail = "当前是本地入口，未配置公网域名", CheckedAt = time };
        Require(ClientStatusPresentation.EntrySummary(localOnly).Contains("无法确认")
            && ClientStatusPresentation.EntryDetail(localOnly).Contains("本地入口"), "local entry must not imply a working public entry");
        var healthy = localOnly with { State = EntryHealthState.Healthy, PublicBaseUrl = "https://example.test", Detail = null };
        Require(ClientStatusPresentation.EntrySummary(healthy) == "最近检查通过 · example.test"
            && ClientStatusPresentation.CheckedAt(healthy).Contains("检查时间")
            && !ClientStatusPresentation.EntryDetail(healthy).Contains("都能打开"), "successful desktop probe is a dated observation, not a phone guarantee");
        foreach (var issue in new[] { EntryHealthIssue.BackendDown, EntryHealthIssue.TunnelDown, EntryHealthIssue.Dns })
        {
            var failed = healthy with { State = EntryHealthState.Unreachable, Issue = issue };
            string text = ClientStatusPresentation.EntrySummary(failed) + ClientStatusPresentation.EntryDetail(failed);
            Require(text.Contains("最近检查未通过") && !text.Contains("没在运行") && !text.Contains("正在自动恢复"),
                "a failed probe cannot prove process death or an active recovery job");
        }
        string gateway = ClientStatusPresentation.EntryDetail(healthy with
        {
            State = EntryHealthState.Unreachable, Issue = EntryHealthIssue.BackendDown,
            Detail = "HTTP 502：隧道在但后端没跑",
        });
        Require(gateway.Contains("HTTP 502") && !gateway.Contains("后端没跑"), "keep the actual HTTP status without presenting an inferred process cause as fact");
        Console.WriteLine("PASS: entry health distinguishes unknown/local/dated success and avoids inferring a failure cause");

        Require(!ClientStatusPresentation.EmptyBindings(false, false, true).Contains("暂无")
            && !ClientStatusPresentation.EmptyBindings(false, false, false).Contains("暂无")
            && ClientStatusPresentation.EmptyBindings(true, true, true).Contains("暂无")
            && ClientStatusPresentation.EmptyBindings(true, false, false).Contains("上次"), "pending, confirmed empty and stale empty lists differ");
        var binding = new BoundClient("test", "phone", true, time.ToUnixTimeMilliseconds(), null);
        Require(ClientStatusPresentation.BindingState(binding, true).StartsWith("在线")
            && ClientStatusPresentation.BindingState(binding, false).StartsWith("上次记录：在线"), "disconnected desktop must not present cached online state as current");
        Require(ClientStatusPresentation.BindingActivity(binding with { Connected = false }).StartsWith("绑定于")
            && ClientStatusPresentation.BindingActivity(binding with { Connected = false, LastSeenAt = time.ToUnixTimeMilliseconds() }).StartsWith("最后活跃"),
            "binding time must not be invented as usage time");
        Require(ClientStatusPresentation.Timestamp(long.MaxValue) == "时间无效"
            && ClientStatusPresentation.Timestamp(0) == "时间未提供", "invalid optional dates must not crash a list refresh");
        Console.WriteLine("PASS: authorization copy distinguishes unread/empty/stale lists and binding/activity timestamps");

        Require(ClientStatusPresentation.RevocationPendingState.Contains("等待联网后完成撤销")
            && ClientStatusPresentation.RevocationNotice(RevocationOutcome.Pending).Contains("等待联网后完成撤销")
            && ClientStatusPresentation.RevocationNotice(RevocationOutcome.Confirmed).Contains("已确认")
            && !ClientStatusPresentation.RevocationNotice(RevocationOutcome.Pending).Contains("失败")
            && !ClientStatusPresentation.RevocationRetryNotice.Contains("Exception")
            && ClientStatusPresentation.RevocationRetryNotice.Contains("自动重试"),
            "revocation notices must be user-facing, distinguish pending/confirmed and avoid technical error text");
        Console.WriteLine("PASS: revocation notices use plain language for pending, confirmed and retry states");

        long now = time.ToUnixTimeMilliseconds();
        Require(ClientStatusPresentation.PairingValidity(0, now).Contains("绑定一次或换码后失效")
            && ClientStatusPresentation.PairingValidity(now, now).Contains("已过期")
            && ClientStatusPresentation.PairingValidity(now + 3_661_000, now).Contains("61 分 1 秒"),
            "no-expiry, expired and hour-long validity must remain accurate");
        Console.WriteLine("PASS: QR validity preserves one-use limits and does not wrap minutes at one hour");

        foreach (var state in new[] { ConnectionState.Disconnected, ConnectionState.Connecting, ConnectionState.Reconnecting })
            Require(!ClientStatusPresentation.ConnectionExplanation(state, null).Contains("未检测到连接故障"), "absence of an error is not proof of connectivity");
        Require(ClientStatusPresentation.ConnectionExplanation(ConnectionState.Connected, "实际故障") == "实际故障", "preserve the service's actual error");
        var forbidden = new HttpRequestException("HTTP 403", null, HttpStatusCode.Forbidden);
        Require(ClientStatusPresentation.UpdateFailure(forbidden).Contains("403")
            && !ClientStatusPresentation.UpdateFailure(forbidden).Contains("长时间未响应")
            && !ClientStatusPresentation.UpdateFailure(new UnauthorizedAccessException()).Contains("安装目录"),
            "HTTP failure and temporary-file permissions must not be misdiagnosed as timeout or install-directory failure");
        Console.WriteLine("PASS: connection and update messages preserve evidence without guessing a network or directory cause");
    }

    private static void Require(bool value, string message) { if (!value) throw new Exception(message); }
}
