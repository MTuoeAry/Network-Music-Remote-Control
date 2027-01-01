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

        // A single path on trusted pN hosts is one picture. Never relax the image check.
        string current = Path.Combine(cache, "playingList"), previous = Path.Combine(cache, "lastTimePlayingList");
        const string mirror = "https://p4.music.126.net/example/123.jpg?param=135y135";
        File.WriteAllText(current, Playlist(("Test", "Artist", mirror)));
        File.WriteAllText(previous, Playlist(("Test", "Artist", url)));
        var mirrors = new ImageHandler(high);
        using var verified = new NetEaseArtworkSource(cache, mirrors);
        var first = await verified.TryGetAsync("Test", "Artist", small, default);
        Require(first != null && mirrors.Calls == 1 && mirrors.LastHost == "p4.music.126.net",
            "current CDN mirror must win over the previous list");
        File.WriteAllText(current, Playlist(("Test", "Artist", url)));
        var again = await verified.TryGetAsync("Test", "Artist", small, default);
        Require(again != null && again.SequenceEqual(first!) && mirrors.Calls == 1, "verified mirror was redownloaded");
        Require(await verified.TryGetAsync("Test", "Artist", Image(135, true), default) is null && mirrors.Calls == 2,
            "a different thumbnail must never reuse a verified image");
        File.WriteAllText(previous, Playlist(("Test", "Artist", "https://p4.music.126.net/Example/123.jpg")));
        Require(await verified.TryGetAsync("Test", "Artist", small, default) is null && mirrors.Calls == 2,
            "a cache hit must not bypass distinct case-sensitive paths");
        Console.WriteLine("PASS: CDN mirror deduplication, current list preference and safe reuse of verified covers");

        File.WriteAllText(previous, "{}");
        File.WriteAllText(current, "{partial write");
        var late = new ImageHandler(high);
        using var lookup = new NetEaseArtworkSource(cache, late);
        var messages = new List<string>();
        var resolving = lookup.ResolveAsync("Test", "Artist", small, default, message =>
        {
            messages.Add(message);
            if (messages.Count == 1) File.WriteAllText(current, Playlist(("Test", "Artist", url)));
        });
        Require(await resolving is not null && messages.Count == 2 && messages[0].Contains("playlist-unavailable") &&
            messages[1].Contains("verified") && late.Calls == 1, "late metadata must recover on the next attempt");
        Console.WriteLine("PASS: incomplete playlist recovers on the first scheduled retry without duplicate downloads");

        File.WriteAllText(current, Playlist(("Test", "Artist", mirror)));
        File.WriteAllText(previous, Playlist(("Test", "Artist", url)));
        var flaky = new ImageHandler(high) { FailFirst = true };
        await using var adapter = new SmtcPlayerAdapter(null, new NetEaseArtworkSource(cache, flaky));
        (string? Id, bool Pending) Poll(string title = "Test") =>
            adapter.ResolveCover(small, "image/jpeg", "cloudmusic.exe", title, "Artist");
        var native = adapter.ResolveCover(small, "image/jpeg", "other.exe", "Test", "Artist");
        Require(native.Id != null && !native.Pending, "other players must keep immediate native artwork");
        Require(Poll() == (null, true), "pending cover must be advertised without a thumbnail");
        var clock = System.Diagnostics.Stopwatch.StartNew();
        while (Poll().Pending && clock.ElapsedMilliseconds < 5000) await Task.Delay(25);
        var final = Poll();
        Require(final.Id != null && final.Id != native.Id && flaky.Calls == 2 && flaky.LastHost == "p3.music.126.net",
            "transient failure must not publish the native cover before switching to a verified mirror");
        Require(Poll("Missing") == (null, true), "a new song must clear old artwork");
        await Task.Delay(80);
        Require(Poll() == (null, true), "returning track must revalidate its source");
        await Task.Delay(600);
        Require(Poll() == final && flaky.Calls == 2, "late completion must not replace the active song or re-download");
        Console.WriteLine("PASS: no transient thumbnail, alternate CDN retry, rapid A-B-A cancellation and cache hit");

        clock.Restart();
        while (Poll("Missing").Pending && clock.ElapsedMilliseconds < 5500) await Task.Delay(40);
        Require(Poll("Missing") == native && clock.ElapsedMilliseconds >= 2900 && flaky.Calls == 2,
            "no source must settle once on the native cover after bounded retries");
        Console.WriteLine("PASS: no match settles on native artwork after the three-second retry window");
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
        public string? LastHost { get; private set; }
        public bool FailFirst { get; init; }
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token)
        {
            Calls++;
            LastHost = request.RequestUri?.Host;
            if (FailFirst && Calls == 1) return Task.FromResult(new HttpResponseMessage(HttpStatusCode.ServiceUnavailable));
            return Task.FromResult(new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent(bytes) });
        }
    }
    private static void Require(bool value, string message) { if (!value) throw new Exception(message); }
}
