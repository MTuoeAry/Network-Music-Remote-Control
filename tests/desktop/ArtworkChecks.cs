using System.Net;
using System.Net.Http;
using System.Text.Json;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using Nmrc.Desktop.Players;

internal static class ArtworkChecks
{
    /// <summary>只读当前 SMTC 与播放器缓存，不发送任何控制或音量指令。</summary>
    public static async Task ProbeAsync(string outputDirectory)
    {
        Directory.CreateDirectory(outputDirectory);
        var manager = await Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager.RequestAsync();
        var session = manager.GetCurrentSession() ?? throw new Exception("No current player");
        var props = await session.TryGetMediaPropertiesAsync();
        var playback = session.GetPlaybackInfo();
        using var stream = await props.Thumbnail.OpenReadAsync();
        using var reader = new Windows.Storage.Streams.DataReader(stream);
        uint loaded = await reader.LoadAsync((uint)stream.Size);
        var thumbnail = new byte[loaded];
        reader.ReadBytes(thumbnail);
        using var source = new NetEaseArtworkSource();
        var hd = await source.TryGetAsync(props.Title, props.Artist, thumbnail, default);
        File.WriteAllBytes(Path.Combine(outputDirectory, "native.jpg"), thumbnail);
        if (hd is not null) File.WriteAllBytes(Path.Combine(outputDirectory, "verified-hd.jpg"), hd);
        int Width(byte[] bytes) => BitmapDecoder.Create(new MemoryStream(bytes), BitmapCreateOptions.None, BitmapCacheOption.OnLoad).Frames[0].PixelWidth;
        Console.WriteLine(JsonSerializer.Serialize(new { props.Title, props.Artist, NativeWidth = Width(thumbnail),
            HdWidth = hd is not null ? Width(hd) : (int?)null, HdBytes = hd?.Length,
            RepeatSupported = playback.Controls.IsRepeatEnabled, ShuffleSupported = playback.Controls.IsShuffleEnabled }));
    }

    public static async Task RunAsync(string directory)
    {
        string cache = Path.Combine(directory, "artwork");
        Directory.CreateDirectory(cache);
        const string url = "http://p3.music.126.net/example/123.jpg";
        string Playlist(params (string Title, string Artist, string Url)[] tracks) => JsonSerializer.Serialize(new
        {
            list = tracks.Select(t => new { track = new { name = t.Title, artists = new[] { new { name = t.Artist } }, album = new { picUrl = t.Url } } }),
        });
        using (var json = JsonDocument.Parse(Playlist(("Test", "Artist", url), ("Other", "Other", url))))
        {
            var match = NetEaseArtworkSource.FindArtworkUrls(json.RootElement, "Test", "Artist");
            Require(match.Count == 1 && match[0].Scheme == "https", "exact metadata match must upgrade trusted artwork URL");
            Require(NetEaseArtworkSource.FindArtworkUrls(json.RootElement, "Test", "Someone else").Count == 0, "same title with another artist must not match");
        }
        foreach (string bad in new[] { "http://127.0.0.1/a.jpg", "https://p3.music.126.net.evil.test/a.jpg",
            "https://p3.music.126.net:8443/a.jpg", "https://user@p3.music.126.net/a.jpg", "file:///a.jpg", "https://p3.music.126.net/a.svg" })
            Require(NetEaseArtworkSource.TrustedArtworkUri(bad) is null, "untrusted URL accepted");
        Console.WriteLine("PASS: artwork requires exact title/artist and a trusted HTTPS image host");

        string duet = JsonSerializer.Serialize(new { list = new[] { new { track = new {
            name = "坏女孩", artists = new[] { new { name = "徐良" }, new { name = "小凌" } }, album = new { picUrl = url },
        } } } });
        using (var json = JsonDocument.Parse(duet))
        {
            foreach (string reportedArtist in new[] { "徐良", "小凌", "徐良/小凌", "徐良 / 小凌" })
                Require(NetEaseArtworkSource.FindArtworkUrls(json.RootElement, "坏女孩", reportedArtist).Count == 1,
                    "SMTC reporting one exact duet artist must retain the artwork candidate");
            foreach (string other in new[] { "徐", "徐良良", "其他歌手" })
                Require(NetEaseArtworkSource.FindArtworkUrls(json.RootElement, "坏女孩", other).Count == 0,
                    "partial or unrelated singer names must never match");
        }
        File.WriteAllText(Path.Combine(cache, "playingList"), duet);
        using (var matchingDuet = new NetEaseArtworkSource(cache, new ImageHandler(Image(600, false))))
            Require(await matchingDuet.TryGetAsync("坏女孩", "徐良", Image(135, false), default) is not null,
                "single reported duet singer must resolve verified HD artwork end to end");
        using (var mismatchingDuet = new NetEaseArtworkSource(cache, new ImageHandler(Image(600, true))))
            Require(await mismatchingDuet.TryGetAsync("坏女孩", "徐良", Image(135, false), default) is null,
                "duet artist match must still reject a different cover image");
        Console.WriteLine("PASS: one reported duet artist resolves verified artwork but rejects partial names and wrong images");

        byte[] high = Image(600, false), small = Image(135, false), wrong = Image(600, true);
        var encoded = NetEaseArtworkSource.VerifyAndEncode(small, high);
        Require(encoded is not null && encoded.Length <= NetEaseArtworkSource.MaxUploadBytes, "matching HD artwork must fit upload budget");
        using (var stream = new MemoryStream(encoded!))
        {
            var image = BitmapDecoder.Create(stream, BitmapCreateOptions.None, BitmapCacheOption.OnLoad).Frames[0];
            Require(image.PixelWidth == 600 && image.PixelHeight == 600, "preserve genuine original resolution");
        }
        Require(NetEaseArtworkSource.VerifyAndEncode(small, wrong) is null, "different image must be rejected even with matching metadata");
        Require(NetEaseArtworkSource.VerifyAndEncode(small, small) is null, "upscaled thumbnail is not HD");
        Console.WriteLine("PASS: artwork verifies image content, preserves resolution and bounds upload size");

        var handler = new ImageHandler(high);
        using var source = new NetEaseArtworkSource(cache, handler);
        File.WriteAllText(Path.Combine(cache, "playingList"), Playlist(("Test", "Artist", url)));
        Require(await source.TryGetAsync("Test", "Artist", small, default) is not null, "read-only cache artwork resolution failed");
        Require(handler.Calls == 1, "exact match must download once");
        File.WriteAllText(Path.Combine(cache, "lastTimePlayingList"), Playlist(("Test", "Artist", "https://p4.music.126.net/other.jpg")));
        Require(await source.TryGetAsync("Test", "Artist", small, default) is null && handler.Calls == 1,
            "ambiguous editions must not download");
        File.WriteAllText(Path.Combine(cache, "playingList"), "{partial write");
        File.WriteAllText(Path.Combine(cache, "lastTimePlayingList"), "{}");
        Require(await source.TryGetAsync("Test", "Artist", small, default) is null, "partial cache must safely fall back");
        Console.WriteLine("PASS: missing/partial/ambiguous player cache falls back without changing player data");

        File.WriteAllText(Path.Combine(cache, "playingList"), Playlist(("Test", "Artist", url)));
        using var mismatch = new NetEaseArtworkSource(cache, new ImageHandler(wrong));
        Require(await mismatch.TryGetAsync("Test", "Artist", small, default) is null, "downloaded image mismatch must fall back");
        using var oversized = new NetEaseArtworkSource(cache, new ImageHandler(new byte[4 * 1024 * 1024 + 1]));
        Require(await oversized.TryGetAsync("Test", "Artist", small, default) is null, "oversized download must fall back");
        using var cancelled = new CancellationTokenSource();
        cancelled.Cancel();
        Require(await source.TryGetAsync("Test", "Artist", small, cancelled.Token) is null, "cancelled old track must not upgrade");
        Console.WriteLine("PASS: wrong/oversized/cancelled image requests retain native artwork");
    }

    private static byte[] Image(int size, bool different)
    {
        byte[] pixels = new byte[size * size * 3];
        for (int y = 0; y < size; y++) for (int x = 0; x < size; x++)
        {
            int offset = (y * size + x) * 3;
            pixels[offset] = (byte)(different ? 255 - x * 255 / size : x * 255 / size);
            pixels[offset + 1] = (byte)(different ? 255 - y * 255 / size : y * 255 / size);
            pixels[offset + 2] = different ? (byte)230 : (byte)35;
        }
        var bitmap = BitmapSource.Create(size, size, 96, 96, PixelFormats.Rgb24, null, pixels, size * 3);
        var encoder = new JpegBitmapEncoder { QualityLevel = 90 };
        encoder.Frames.Add(BitmapFrame.Create(bitmap));
        using var output = new MemoryStream();
        encoder.Save(output);
        return output.ToArray();
    }

    private sealed class ImageHandler(byte[] bytes) : HttpMessageHandler
    {
        public int Calls { get; private set; }
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token)
        {
            Calls++;
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent(bytes) });
        }
    }
    private static void Require(bool value, string message) { if (!value) throw new Exception(message); }
}
