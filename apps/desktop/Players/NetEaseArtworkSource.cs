using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Media;
using System.Windows.Media.Imaging;

namespace Nmrc.Desktop.Players;

/// <summary>
/// 网易云 3.1.43 的 SMTC 仅提供 135px 缩略图。只读它自己的播放列表缓存，
/// 精确匹配曲名/歌手，并核对缩略图内容后，尝试取同一张原始封面。
/// 缓存缺失、歧义、图片不符或网络失败时保留 SMTC 原图。
/// </summary>
public sealed class NetEaseArtworkSource : IDisposable
{
    // base64 后约 214 KiB，连同 JSON 小于中转 WebSocket 的 256 KiB 帧限制。
    public const int MaxUploadBytes = 160 * 1024;
    private const int MaxDownloadBytes = 4 * 1024 * 1024;
    private readonly string _cacheDirectory;
    private readonly HttpClient _http;

    public NetEaseArtworkSource(string? cacheDirectory = null, HttpMessageHandler? handler = null)
    {
        _cacheDirectory = cacheDirectory ?? Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "Netease", "CloudMusic", "webdata", "file");
        _http = new HttpClient(handler ?? new HttpClientHandler { AllowAutoRedirect = false })
        {
            Timeout = TimeSpan.FromSeconds(6),
        };
    }

    public async Task<byte[]?> TryGetAsync(string title, string artist, byte[] thumbnail, CancellationToken token)
    {
        try
        {
            var urls = new HashSet<string>(StringComparer.Ordinal);
            foreach (string name in new[] { "playingList", "lastTimePlayingList" })
            {
                string path = Path.Combine(_cacheDirectory, name);
                try
                {
                    using var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
                    if (file.Length > 8 * 1024 * 1024) continue;
                    using var json = await JsonDocument.ParseAsync(file, cancellationToken: token);
                    foreach (var url in FindArtworkUrls(json.RootElement, title, artist)) urls.Add(url.AbsoluteUri);
                }
                catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or JsonException) { }
            }
            if (urls.Count != 1) return null;

            using var response = await _http.GetAsync(urls.Single(), HttpCompletionOption.ResponseHeadersRead, token);
            if (!response.IsSuccessStatusCode || response.Content.Headers.ContentLength > MaxDownloadBytes) return null;
            using var input = await response.Content.ReadAsStreamAsync(token);
            using var output = new MemoryStream();
            var buffer = new byte[16 * 1024];
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(token);
            timeout.CancelAfter(TimeSpan.FromSeconds(6));
            int read;
            while ((read = await input.ReadAsync(buffer, timeout.Token)) > 0)
            {
                if (output.Length + read > MaxDownloadBytes) return null;
                output.Write(buffer, 0, read);
            }
            return VerifyAndEncode(thumbnail, output.ToArray());
        }
        catch (Exception ex) when (ex is IOException or HttpRequestException or OperationCanceledException
            or NotSupportedException or ArgumentException or InvalidOperationException or FormatException)
        {
            return null;
        }
    }

    public static IReadOnlyList<Uri> FindArtworkUrls(JsonElement root, string title, string artist)
    {
        var result = new List<Uri>();
        foreach (var track in MatchingTracks(root, title, artist))
        {
            if (!track.TryGetProperty("album", out var album)) continue;
            var url = TrustedArtworkUri(Text(album, "picUrl"));
            if (url is not null) result.Add(url);
        }
        return result;
    }

    internal static IEnumerable<JsonElement> MatchingTracks(JsonElement root, string title, string artist)
    {
        if (string.IsNullOrWhiteSpace(title) || string.IsNullOrWhiteSpace(artist)
            || root.ValueKind != JsonValueKind.Object || !root.TryGetProperty("list", out var list)
            || list.ValueKind != JsonValueKind.Array) yield break;
        foreach (var entry in list.EnumerateArray())
        {
            if (entry.ValueKind != JsonValueKind.Object || !entry.TryGetProperty("track", out var track)
                || track.ValueKind != JsonValueKind.Object || Text(track, "name") != title
                || !track.TryGetProperty("artists", out var artists) || artists.ValueKind != JsonValueKind.Array) continue;
            string[] names = artists.EnumerateArray().Select(a => Text(a, "name") ?? "").ToArray();
            if (names.Length == 0 || names.Any(string.IsNullOrWhiteSpace)
                // 网易云 SMTC 在合唱曲目中可能只给出一位歌手（实测《坏女孩》：徐良 / 小凌 → 徐良）。
                // 允许精确命中其中一位，调用方仍要排除歧义，不能模糊搜索歌手。
                || !(names.Contains(artist, StringComparer.Ordinal)
                    || new[] { "/", " / ", ", ", " & " }.Any(separator => string.Join(separator, names) == artist))) continue;
            yield return track;
        }
    }

    private static string? Text(JsonElement value, string property) =>
        value.ValueKind == JsonValueKind.Object && value.TryGetProperty(property, out var field)
        && field.ValueKind == JsonValueKind.String ? field.GetString() : null;

    public static Uri? TrustedArtworkUri(string? text)
    {
        if (!Uri.TryCreate(text, UriKind.Absolute, out var uri) || !uri.IsDefaultPort
            || uri.Scheme is not ("https" or "http") || !string.IsNullOrEmpty(uri.UserInfo)) return null;
        string host = uri.DnsSafeHost.ToLowerInvariant();
        const string suffix = ".music.126.net";
        if (!host.EndsWith(suffix, StringComparison.Ordinal)) return null;
        string prefix = host[..^suffix.Length];
        if (prefix.Length < 2 || prefix[0] != 'p' || !prefix[1..].All(char.IsAsciiDigit)
            || !uri.AbsolutePath.EndsWith(".jpg", StringComparison.OrdinalIgnoreCase)) return null;
        return new UriBuilder(uri) { Scheme = "https", Port = -1, Query = "param=1024y1024", Fragment = "" }.Uri;
    }

    public static byte[]? VerifyAndEncode(byte[] thumbnail, byte[] original)
    {
        var small = Decode(thumbnail);
        var large = Decode(original);
        if (large.PixelWidth < small.PixelWidth * 2 || large.PixelHeight < small.PixelHeight * 2
            || large.PixelWidth > 4096 || large.PixelHeight > 4096
            || Math.Abs((double)large.PixelWidth / large.PixelHeight - (double)small.PixelWidth / small.PixelHeight) > 0.02)
            return null;
        byte[] a = Signature(small), b = Signature(large);
        // 精确元数据之外再核对图像，避免同名曲目、旧列表或 SMTC 切歌时序造成错封面。
        double difference = a.Zip(b, (x, y) => Math.Abs(x - y)).Average();
        if (difference > 12) return null;

        return Encode(large);
    }

    public static byte[]? EncodeForUpload(byte[] original) => Encode(Decode(original));

    private static byte[]? Encode(BitmapSource large)
    {
        if (large.PixelWidth > 4096 || large.PixelHeight > 4096) return null;
        foreach (int size in new[] { 1024, 768, 512 })
        {
            var image = Resize(large, Math.Min(size, Math.Max(large.PixelWidth, large.PixelHeight)));
            foreach (int quality in new[] { 90, 80, 70 })
            {
                var encoder = new JpegBitmapEncoder { QualityLevel = quality };
                encoder.Frames.Add(BitmapFrame.Create(image));
                using var output = new MemoryStream();
                encoder.Save(output);
                if (output.Length <= MaxUploadBytes) return output.ToArray();
            }
        }
        return null;
    }

    private static BitmapSource Decode(byte[] data)
    {
        using var stream = new MemoryStream(data, writable: false);
        var bitmap = BitmapDecoder.Create(stream, BitmapCreateOptions.PreservePixelFormat, BitmapCacheOption.OnLoad).Frames[0];
        bitmap.Freeze();
        return bitmap;
    }

    private static BitmapSource Resize(BitmapSource source, int longest)
    {
        double scale = (double)longest / Math.Max(source.PixelWidth, source.PixelHeight);
        var result = new TransformedBitmap(source, new ScaleTransform(scale, scale));
        result.Freeze();
        return result;
    }

    private static byte[] Signature(BitmapSource source)
    {
        var resized = new TransformedBitmap(source, new ScaleTransform(24.0 / source.PixelWidth, 24.0 / source.PixelHeight));
        var rgb = new FormatConvertedBitmap(resized, PixelFormats.Rgb24, null, 0);
        var pixels = new byte[24 * 24 * 3];
        rgb.CopyPixels(pixels, 24 * 3, 0);
        return pixels;
    }

    public void Dispose() => _http.Dispose();
}
