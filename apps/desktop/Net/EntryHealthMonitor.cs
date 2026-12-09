using System;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace Nmrc.Desktop.Net;

/// <summary>手机入口（公网地址）的健康状态。</summary>
public enum EntryHealthState
{
    /// <summary>尚未检查或无法判断（例如本地调试入口）。</summary>
    Unknown,
    /// <summary>公网入口可访问，手机能打开。</summary>
    Healthy,
    /// <summary>公网入口不可访问：电脑网络受限、隧道未连上或域名异常。</summary>
    Unreachable,
}

/// <summary>一次入口检查的结果。</summary>
public sealed record EntryHealth(
    EntryHealthState State,
    string? PublicBaseUrl,
    string? Detail,
    DateTimeOffset CheckedAt)
{
    /// <summary>界面展示用的短文本。</summary>
    public string Describe()
    {
        string host = string.IsNullOrWhiteSpace(PublicBaseUrl)
            ? string.Empty
            : Uri.TryCreate(PublicBaseUrl, UriKind.Absolute, out var uri) ? uri.Host : PublicBaseUrl!;

        return State switch
        {
            EntryHealthState.Healthy => string.IsNullOrEmpty(host) ? "正常" : $"正常 · {host}",
            EntryHealthState.Unreachable => "不可达 — 手机现在打不开，请检查电脑网络与隧道",
            _ => "—",
        };
    }
}

/// <summary>
/// 定期检查「手机入口」是否真的可达。
/// </summary>
/// <remarks>
/// 桌面端连的是本机 127.0.0.1，隧道断了它仍然显示「已连接」，
/// 用户看不出手机为什么打不开（真实故障：开机后 Wi-Fi 受限，cloudflared 连不上边缘近两小时）。
/// 这里先向本机 /api/health 取公网地址，再直接访问公网 /api/health：
/// - 与 cloudflared 一样不走系统代理，避免代理正常但隧道断开时误判为「正常」；
/// - 检查结果只作为提示，不参与控制链路，也不会改动任何状态。
/// </remarks>
public sealed class EntryHealthMonitor : IDisposable
{
    /// <summary>巡检间隔。入口异常时用户通常几分钟内就会察觉，45 秒足够。</summary>
    private static readonly TimeSpan Interval = TimeSpan.FromSeconds(45);

    private readonly Uri _localBase;
    private readonly HttpClient _http;
    private readonly Action<string>? _log;
    private readonly Timer _timer;
    private int _checking;
    private bool _disposed;

    public EntryHealthMonitor(Uri localBase, Action<string>? log = null)
    {
        _localBase = localBase;
        _log = log;
        // 不走系统代理：cloudflared 同样直连，这样检查结果才与手机的真实路径一致
        _http = new HttpClient(new SocketsHttpHandler
        {
            UseProxy = false,
            ConnectTimeout = TimeSpan.FromSeconds(6),
            PooledConnectionLifetime = TimeSpan.FromMinutes(5),
        })
        {
            Timeout = TimeSpan.FromSeconds(8),
        };
        _timer = new Timer(_ => _ = CheckAsync(), null, Timeout.Infinite, Timeout.Infinite);
    }

    /// <summary>最近一次检查结果。</summary>
    public EntryHealth Current { get; private set; } =
        new(EntryHealthState.Unknown, null, null, DateTimeOffset.MinValue);

    /// <summary>结果发生变化时触发（相同结果不重复触发，避免界面无谓刷新）。</summary>
    public event EventHandler<EntryHealth>? Changed;

    /// <summary>开始周期检查，并立即检查一次。</summary>
    public void Start() => _timer.Change(TimeSpan.Zero, Interval);

    /// <summary>立即重新检查（例如用户打开状态页时）。</summary>
    public void Refresh() => _timer.Change(TimeSpan.Zero, Interval);

    public async Task CheckAsync()
    {
        if (_disposed) return;
        if (Interlocked.Exchange(ref _checking, 1) == 1) return;

        try
        {
            var result = await ProbeAsync();
            if (_disposed) return;

            var previous = Current;
            Current = result;

            // 只在结果真的变化时通知界面；详细原因可能每次略有不同，不因此刷新
            if (previous.State != result.State || previous.PublicBaseUrl != result.PublicBaseUrl)
            {
                _log?.Invoke($"EntryHealth: state={result.State} url={result.PublicBaseUrl ?? "-"} detail={result.Detail ?? "-"}");
                Changed?.Invoke(this, result);
            }
        }
        catch (Exception ex)
        {
            _log?.Invoke($"EntryHealth: 检查异常 {ex.Message}");
        }
        finally
        {
            Interlocked.Exchange(ref _checking, 0);
        }
    }

    private async Task<EntryHealth> ProbeAsync()
    {
        // 1) 向本机服务取公网地址
        string? publicBase = null;
        try
        {
            using var response = await _http.GetAsync(new Uri(_localBase, "/api/health"));
            if (response.IsSuccessStatusCode)
            {
                using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
                if (doc.RootElement.TryGetProperty("publicBaseUrl", out var el) &&
                    el.ValueKind == JsonValueKind.String)
                {
                    publicBase = el.GetString();
                }
            }
        }
        catch (Exception ex)
        {
            return new EntryHealth(EntryHealthState.Unknown, null, $"本机服务不可用：{ex.Message}", DateTimeOffset.Now);
        }

        if (string.IsNullOrWhiteSpace(publicBase))
        {
            return new EntryHealth(EntryHealthState.Unknown, null, "服务端未提供公网地址", DateTimeOffset.Now);
        }

        if (!Uri.TryCreate(publicBase, UriKind.Absolute, out var publicUri))
        {
            return new EntryHealth(EntryHealthState.Unknown, publicBase, "公网地址格式无效", DateTimeOffset.Now);
        }

        // 本地调试入口没有「手机入口」概念，不做判断
        if (publicUri.IsLoopback ||
            publicUri.Host.Equals("localhost", StringComparison.OrdinalIgnoreCase))
        {
            return new EntryHealth(EntryHealthState.Unknown, publicBase, "当前是本地入口，未配置公网域名", DateTimeOffset.Now);
        }

        // 2) 直接访问公网入口
        try
        {
            using var response = await _http.GetAsync(new Uri(publicUri, "/api/health"));
            if (response.IsSuccessStatusCode)
            {
                return new EntryHealth(EntryHealthState.Healthy, publicBase, null, DateTimeOffset.Now);
            }

            int code = (int)response.StatusCode;
            string detail = code switch
            {
                502 => "HTTP 502：隧道在但后端没跑",
                503 => "HTTP 503：服务暂不可用",
                530 => "HTTP 530：隧道未连上（Cloudflare 1033）",
                _ => $"HTTP {code}",
            };
            return new EntryHealth(EntryHealthState.Unreachable, publicBase, detail, DateTimeOffset.Now);
        }
        catch (TaskCanceledException)
        {
            return new EntryHealth(EntryHealthState.Unreachable, publicBase, "请求超时", DateTimeOffset.Now);
        }
        catch (HttpRequestException ex)
        {
            string detail = ex.InnerException is SocketException socket
                ? socket.SocketErrorCode switch
                {
                    SocketError.HostNotFound => "域名解析失败",
                    SocketError.ConnectionRefused => "连接被拒绝",
                    SocketError.TimedOut => "连接超时",
                    _ => $"网络错误：{socket.SocketErrorCode}",
                }
                : $"网络错误：{ex.Message}";
            return new EntryHealth(EntryHealthState.Unreachable, publicBase, detail, DateTimeOffset.Now);
        }
        catch (Exception ex)
        {
            return new EntryHealth(EntryHealthState.Unreachable, publicBase, ex.Message, DateTimeOffset.Now);
        }
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        _timer.Dispose();
        _http.Dispose();
    }
}
