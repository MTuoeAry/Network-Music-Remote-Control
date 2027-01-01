using System.Text.Json;
using Interop.UIAutomationClient;
using Nmrc.Desktop.Players;
using Mode = Nmrc.Desktop.Players.NetEasePlayMode.Mode;
using Route = Nmrc.Desktop.Players.NetEaseDirect.Route;

internal static class QueueChecks
{
    private static void Check(bool condition)
    {
        if (!condition) throw new Exception("Unexpected queue validation result");
    }

    public static void Run()
    {
        Check(NetEaseQueuePanel.AcceptFocus(10, 1, 10, 1, true, true, false));
        Check(NetEaseQueuePanel.AcceptFocus(20, 2, 10, 1, true, true, false));
        Check(!NetEaseQueuePanel.AcceptFocus(11, 1, 10, 1, true, true, false));
        Check(!NetEaseQueuePanel.AcceptFocus(0, 0, 10, 1, true, true, false));
        Check(!NetEaseQueuePanel.AcceptFocus(20, 2, 10, 1, false, true, false));
        Check(!NetEaseQueuePanel.AcceptFocus(20, 2, 10, 1, true, false, false));
        Check(!NetEaseQueuePanel.AcceptFocus(20, 2, 10, 1, true, true, true));
        Console.WriteLine("PASS: queue accepts player foreground and covered windows, rejecting popups and invalid focus");

        int reads = 0, primes = 0, waits = 0;
        var late = NetEaseQueuePanel.WaitForControl(() => ++reads == 7 ? "ready" : null,
            _ => primes++, _ => waits++, () => { }, 10, 90);
        Check(late == "ready" && reads == 7 && primes == 6 && waits == 6);
        Check(NetEaseQueuePanel.WaitForControl(() => "ready", _ => throw new Exception(),
            _ => throw new Exception(), () => { }, 10, 90) == "ready");
        reads = 0;
        Check(NetEaseQueuePanel.WaitForControl<string>(() => { reads++; return null; },
            _ => { }, _ => { }, () => { }, 3, 90) == null && reads == 4);
        using (var cancel = new CancellationTokenSource())
        {
            reads = 0;
            try
            {
                NetEaseQueuePanel.WaitForControl<string>(() => { reads++; return null; },
                    _ => { }, _ => cancel.Cancel(), cancel.Token.ThrowIfCancellationRequested, 10, 90);
                throw new Exception("Cancellation ignored while waiting for playlist");
            }
            catch (OperationCanceledException) { Check(reads == 1); }
        }
        Console.WriteLine("PASS: late toolbar and queue controls are read with bounded waits and cancellation");

        const string json = """
        {"list":[
          {"resourceType":"track","trackId":"42","resourceId":"42","displayOrder":1,
            "track":{"id":"42","name":"A","artists":[{"name":"B"},{"name":"C"}],"duration":192970,"album":{"name":"X"}}},
          {"resourceType":"track","trackId":"51","resourceId":"51","displayOrder":0,
            "track":{"id":"51","name":"A Remix","artists":[{"name":"B"}],"duration":192970,"album":{"name":"Y"}}}
        ]}
        """;
        static NetEaseQueue.Song[] Parse(string input)
        {
            using var doc = JsonDocument.Parse(input);
            return NetEaseQueue.Parse(doc.RootElement);
        }

        var q = Parse(json);
        Check(q.Length == 2 && q[0].Id == "51" && q[1].Album == "X" && NetEaseQueue.Same(q, Parse(json)));
        Check(!NetEaseQueue.Same(q, Parse(json.Replace("192970", "192971"))));
        foreach (string bad in new[] { json.Replace("42", "51"), json.Replace("42", "1/x"),
            json.Replace("Order\":1", "Order\":0"), json.Replace("resourceId\":\"42", "resourceId\":\"41"),
            json.Replace("192970", "0"), json.Replace("\"track\",", "\"radio\",") })
        {
            try { Parse(bad); throw new Exception("Invalid queue accepted"); }
            catch (InvalidDataException) { }
        }
        Check(NetEaseQueue.Resolve(q, "A", "B") == q[1] && NetEaseQueue.Resolve(q, "A", "B/C") == q[1]);
        Check(NetEaseQueue.Resolve(Parse(json.Replace("A Remix", "A")), "A", "B") == null);
        Check(q[1].MatchesRow("A correct Tag: VIP jymaster MV tagsmall B / C 03:12"));
        Check(q[1].MatchesRow("A fromCloudDisk sq B / C 03:12"));
        Check(q[1].MatchesRow("A explicit Tag: VIP jymaster B / C 03:12"));
        Check(!q[1].MatchesRow("A explicit remix B / C 03:12"));
        Check(q[1].MatchesRow("A（副标题） Tag: VIP jymaster B / C 03:12"));
        Check(!q[1].MatchesRow("A Remix jymaster B / C 03:12") && !q[1].MatchesRow("A B / C 03:13"));
        const string remix = "A Remix fromCloudDisk hires B 03:12";
        const string single = "A B / C 03:12";
        var repeated = new[] { q[0], q[1], q[0] with { Id = "52", Order = 2 } };
        Check(NetEaseQueue.FindRows(repeated, [remix, single]) == 0);
        Check(NetEaseQueue.FindRows(repeated, [single, remix]) == 1);
        Check(NetEaseQueue.FindRows(repeated, [remix, single, remix]) == 0);
        Check(NetEaseQueue.FindRows(repeated, [remix]) == null);
        Check(NetEaseQueue.FindRows(repeated, [remix, remix]) == null);
        Check(NetEaseQueue.FindRows(repeated, [single, remix, single]) == null);
        Check(NetEaseQueue.FindRows(repeated, [remix.Replace("hires", "Remix"), single]) == null);
        Check(NetEaseQueue.FindRows(repeated, [single, remix.Replace("03:12", "03:13")]) == null);
        Check(NetEaseQueue.FindRows(repeated, []) == null);
        Check(NetEaseQueue.FindRows(q, [remix, single, remix]) == null);
        Console.WriteLine("PASS: continuous queue rows with Hi-Res badges and unrelated duplicates require a unique match");
        foreach (var name in new[] { "\"\"", "null", "\"   \"" })
        {
            var unknown = Parse(json.Replace("\"name\":\"X\"", "\"name\":" + name));
            Check(unknown.Length == 2 && unknown[1].Album == "" && unknown[1].Id == "42");
            var session = new NetEaseQueueSession(() => unknown, () => DateTime.MinValue, () => (true, false));
            var loaded = session.Read(1, "A Remix", "B")!;
            Check(loaded.Page(loaded.Descriptor.Token, 0)!.Items[1].Album == "未知专辑");
        }
        Console.WriteLine("PASS: missing album text preserves the queue and uses an explicit display placeholder");
        var guard = new NetEaseQueue.PanelGuard(q);
        bool Matches(string value)
        {
            using var stream = new MemoryStream(System.Text.Encoding.UTF8.GetBytes(value));
            return guard.Matches(stream);
        }
        Check(Matches(json) && Matches(json));
        Check(!Matches(json.Replace("192970", "192971")) && Matches(json));
        Check(!Matches("") && Matches(json + " ") && Matches(json));
        Check(!Matches(json.Replace("Remix", "remix")));
        Console.WriteLine("PASS: repeated panel checks detect equal-length mutations and accept equivalent rewrites");
        var shuffled = json.Replace("\"displayOrder\":1", "\"displayOrder\":1,\"randomOrder\":0")
            .Replace("\"displayOrder\":0", "\"displayOrder\":0,\"randomOrder\":1");
        var changedShuffle = shuffled.Replace("\"randomOrder\":0", "\"randomOrder\":2")
            .Replace("\"randomOrder\":1", "\"randomOrder\":0").Replace("\"randomOrder\":2", "\"randomOrder\":1");
        var current = Parse(shuffled);
        guard = new(current);
        Check(Matches(shuffled) && !Matches(changedShuffle) && !Matches(json));
        var shuffleSession = new NetEaseQueueSession(() => current, () => DateTime.MinValue, () => (true, false));
        var version = shuffleSession.Read(1, "A", "B")!.Descriptor.Token;
        current = Parse(changedShuffle);
        Check(shuffleSession.Read(1, "A", "B", force: true)!.Descriptor.Token != version);
        Check(!NetEaseQueue.Same(Parse(shuffled), current));
        Check(NetEaseQueue.Same(Parse(shuffled), current, allowShuffleChange: true));
        Console.WriteLine("PASS: random order alone invalidates the queue version and prepared panel");
        CheckSession(q);
        CheckLongQueue(q);
        CheckGeometry();
        CheckQueueProgress(q);
        Console.WriteLine("PASS: queue display order, exact metadata, duplicate IDs, ambiguous artists and stale entries");

        var a = new PlaybackSnapshot { Player = new("cloudmusic.exe", "test"), Track = new() { Title = "A", Artist = "B" },
            Status = "playing", Position = 1.1, Duration = 192.97, SeekToken = "first", Capabilities = new() };
        const string row = "pause A B / C 03:12";
        var b = a with { Position = 2.4 };
        Check(NetEaseQueue.Confirmed(q, "42", a, b, row));
        Check(!NetEaseQueue.Confirmed(q, "51", a, b, row));
        Check(!NetEaseQueue.Confirmed(q, "42", a, b, "play A B / C 03:12"));
        foreach (var changed in new[] { a, b with { Status = "paused" }, b with { Position = null },
            b with { SeekToken = "next" }, b with { Duration = 190 }, b with { Player = null },
            b with { Track = new() { Title = "A Remix", Artist = "B" } } })
            Check(!NetEaseQueue.Confirmed(q, "42", a, changed, row));
        Console.WriteLine("PASS: playback requires matching session, queue ID, active row and two advancing samples");
        CheckDirect(q, a, b);
        CheckCommand();
    }

    private static void CheckLongQueue(NetEaseQueue.Song[] seed)
    {
        var songs = Enumerable.Range(0, 417).Select(n => seed[0] with
        {
            Order = n, Title = "Track " + n, Id = (1000 + n).ToString()
        }).ToArray();
        var queue = new NetEaseQueueSession(() => songs, () => DateTime.MinValue, () => (true, false));
        var view = queue.Read(1, songs[0].Title, "B")!;
        string token = view.Descriptor.Token;
        var pages = Enumerable.Range(0, 14).Select(i => view.Page(token, i * 30)!).ToArray();
        Check(pages.Last().Items.Length == 27);
        Check(pages.SelectMany(page => page.Items.Select(t => t.Id)).SequenceEqual(songs.Select(s => s.Id)));
        var target = view.Target(token, pages.Last().Items.Last().Id);
        Check(target == songs[416] && NetEaseDirect.Plan(view, target!, false, Mode.Order, true, true) == Route.Panel);
        string[] labels = songs.Skip(407).Select(song => song.Title + " correct B 03:12").ToArray();
        Check(NetEaseQueue.FindRows(songs, labels) == 407);
        labels[2] = labels[3];
        Check(NetEaseQueue.FindRows(songs, labels) == null);
        Check(NetEaseQueuePanel.ScrollOffset(0, 80, 33373, 633) == 4);
        Check(NetEaseQueuePanel.ScrollOffset(416, 80, 16586, 633) == 629);
        Check(NetEaseQueuePanel.ScrollOffset(210, 80, 33373, 633) == 319);
        Check(NetEaseQueuePanel.ScrollOffset(416, 80, 33373, 633) == 629);
        Check(NetEaseQueuePanel.ScrollOffset(416, 0, 33373, 633) == null);
        Check(NetEaseQueuePanel.ScrollOffset(416, 80, 633, 633) == null);
        Check(NetEaseQueuePanel.ScrollOffset(-1, 80, 33373, 633) == null);
        Check(NetEaseQueuePanel.NeedsExpansion(416, 417, 64, 26630));
        Check(!NetEaseQueuePanel.NeedsExpansion(416, 417, 64, 26698));
        Check(!NetEaseQueuePanel.NeedsExpansion(405, 417, 64, 26630));
        Check(NetEaseQueuePanel.NeedsExpansion(405, 417, 64, 24522));
        Check(NetEaseQueuePanel.NearLanding(210, 64, 13574, 506));
        Check(NetEaseQueuePanel.NearLanding(405, 64, 25916, 506));
        Check(!NetEaseQueuePanel.NearLanding(236, 64, 13574, 506));
        Check(!NetEaseQueuePanel.NearLanding(326, 64, 24522, 506));
        Console.WriteLine("PASS: 417-song queue, partial pages, long-distance scrolling and stale row protection");
    }

    private static void CheckGeometry()
    {
        static tagRECT Box(int width, int height) => new() { right = width, bottom = height };
        foreach (var (header, rowHeight, height) in new[] { (58, 64, 568), (72, 81, 710) })
        {
            var panel = Box(400, height);
            var viewport = new tagRECT { top = header, bottom = height - 4, right = 400 };
            var row = new tagRECT { top = header, bottom = header + rowHeight, right = 380 };
            Check(NetEaseQueuePanel.FullyVisible(panel, viewport, row));
            Check(!NetEaseQueuePanel.FullyVisible(panel, viewport, row with { top = header - 1 }));
            Check(!NetEaseQueuePanel.FullyVisible(panel, viewport, row with { top = height - 55, bottom = height + 25 }));
            Check(!NetEaseQueuePanel.FullyVisible(panel, default, row));
            var clipped = row with { top = height - 43, bottom = height - 43 + rowHeight };
            var above = row with { top = header - 1 };
            Check(NetEaseQueuePanel.ScrollAnchor(405, 396, 415, viewport, clipped) == 406);
            Check(NetEaseQueuePanel.ScrollAnchor(405, 396, 415, viewport, above) == 404);
            Check(NetEaseQueuePanel.ScrollAnchor(0, 0, 17, viewport, above) == 0);
            Check(NetEaseQueuePanel.ScrollAnchor(416, 397, 416, viewport, clipped) == 416);
            Check(NetEaseQueuePanel.ScrollAnchor(405, 396, 415, viewport, default) == 405);
        }
        Console.WriteLine("PASS: measured scroll viewport accepts first rows at both scales and rejects clipped rows");
        var renderer = Box(1322, 940);
        var surface = Box(1057, 752);
        Check(NetEaseSeek.FitsSurface(renderer, surface, 120));
        Check(NetEaseSeek.FitsSurface(renderer, Box(1321, 940), 120));
        Check(NetEaseSeek.FitsSurface(renderer, Box(1321, 940), 96));
        Check(!NetEaseSeek.FitsSurface(renderer, surface, 96));
        Check(!NetEaseSeek.FitsSurface(renderer, surface, 144));
        Check(!NetEaseSeek.FitsSurface(renderer, Box(1057, 940), 120));
        Check(!NetEaseSeek.FitsSurface(renderer, Box(1057, 742), 120));
        Check(!NetEaseSeek.FitsSurface(renderer, default, 120));
        Console.WriteLine("PASS: exact and 125% rendering surfaces require both axes and the measured scale");

        var line = Box(1322, 4);
        var hit = new tagRECT { top = -13, bottom = 17, right = 1322 };
        Check(NetEaseProgress.Aligned(line, hit, Box(504, 4), Box(279, 4)));
        Check(NetEaseProgress.Aligned(line, hit, line, Box(279, 4)));
        Check(!NetEaseProgress.Aligned(line, hit, Box(1400, 4), Box(279, 4)));
        Check(!NetEaseProgress.Aligned(line, hit, Box(504, 4), Box(279, 5)));
        Check(!NetEaseProgress.Aligned(line, Box(1300, 4), line, Box(279, 4)));
        Console.WriteLine("PASS: partial buffering does not change progress width or allow mismatched bars");
    }

    private static void CheckQueueProgress(NetEaseQueue.Song[] songs)
    {
        Check(!NetEaseProgress.PossibleQueueStart(43.44, 1065) && !NetEaseProgress.PossibleQueueStart(44.23, 1379));
        Check(NetEaseProgress.PossibleQueueStart(0, 0) && NetEaseProgress.PossibleQueueStart(1.19, 1000));
        Check(NetEaseProgress.PossibleQueueStart(3, 1000) && !NetEaseProgress.PossibleQueueStart(3.1, 1000));
        Check(!NetEaseProgress.PossibleQueueStart(0.5, -10));
        Console.WriteLine("PASS: early queue observations reject advancing frames left over from the previous track");
        var mode = new NetEaseDirect.Delivery(Route.Panel, "pause A B / C 03:12");
        var queue = new QueueDescriptor("queue", "42", 1, true, songs.Length);
        var meter = new NetEaseProgress();
        var source = new NetEaseProgress.Source(1, "A", "B", true);
        const double duration = 192.97;
        Check(meter.Observe(source, 1, duration, 0, 1000, 100) == null);
        var first = new NetEaseQueue.Observation("A", "B", queue, meter.Candidate!.Value, false);
        Check(!NetEaseQueue.Confirmed(songs, "42", first, first, mode));
        Check(meter.Observe(source, 1, duration, 0, 1000, 320) == null);
        var next = meter.Observe(source, 1, duration, 5, 1000, 1100)!.Value;
        var second = first with { Meter = next, Moving = true };
        Check(NetEaseQueue.Confirmed(songs, "42", first, second, mode));
        var proof = new NetEaseQueue.PlaybackCheck(songs, "42");
        Check(!proof.Observe(first, null) && !proof.Observe(second, null) && proof.Observe(second, mode));
        proof = new(songs, "42");
        Check(!proof.Observe(first, null) && !proof.Observe(null, null) && !proof.Observe(second, mode));
        proof = new(songs, "42");
        Check(!proof.Observe(first, null) && !proof.Observe(second, mode with { ActiveRow = null }));
        proof = new(songs, "42");
        Check(!proof.Observe(first, null) && !proof.Observe(second with { Queue = queue with { Token = "new" } }, mode));
        Console.WriteLine("PASS: overlap preserves early progress but never confirms without valid delivery and continuity");
        Check(NetEaseQueue.Confirmed(songs, "42", first, second, new NetEaseDirect.Delivery(Route.Next)));
        foreach (var invalid in new[] {
            second with { Moving = false }, second with { Meter = next with { ReadAt = 200 } },
            second with { Meter = next with { ReadAt = 3700 } }, second with { Meter = next with { Position = 0.49 } },
            second with { Meter = next with { Position = 35 } }, second with { Meter = next with { Token = "new" } },
            second with { Queue = queue with { CurrentId = "51" } }, second with { Queue = queue with { Token = "new" } },
            second with { Artist = "other" }, second with { Title = "A Remix" },
        })
            Check(!NetEaseQueue.Confirmed(songs, "42", first, invalid, mode));
        Check(!NetEaseQueue.Confirmed(songs, "42", first, second, mode with { ActiveRow = "play A B / C 03:12" }));
        Console.WriteLine("PASS: queue can reuse an observed starting frame only with matching, advancing playback");

        Check(meter.Observe(source, 1, duration, 10, 1200, 1400) == null && meter.Candidate?.Token != next.Token);
        var resized = meter.Candidate!.Value;
        Check(meter.Observe(source, 1, duration, 11, 1200, 6000) == null && meter.Candidate?.Token != resized.Token);
        var resumed = meter.Candidate!.Value;
        Check(meter.Observe(source, 2, duration, 12, 1200, 6700) == null && meter.Candidate?.Token != resumed.Token);
        Console.WriteLine("PASS: resize, missing samples and renderer changes invalidate the progress baseline");
    }

    private static void CheckDirect(NetEaseQueue.Song[] q, PlaybackSnapshot a, PlaybackSnapshot b)
    {
        NetEaseQueue.Song[] songs = [.. q, q[0] with { Id = "52", Order = 2, Title = "C" },
            q[0] with { Id = "53", Order = 3, Title = "D" }];
        var source = songs;
        var queue = new NetEaseQueueSession(() => source, () => DateTime.UnixEpoch, () => (true, true));
        var view = queue.Read(1, "A", "B")!;
        var descriptor = view.Descriptor;
        Check(descriptor.CanInsert && queue.MatchesInsertion(1, descriptor.Token, songs));
        foreach (var mode in new[] { Mode.Order, Mode.List })
        {
            Check(NetEaseDirect.Plan(view, songs[2], false, mode, true, false) == Route.Next);
            Check(NetEaseDirect.Plan(view, songs[0], false, mode, false, true) == Route.Previous);
            Check(NetEaseDirect.Plan(view, songs[2], false, mode, false, true) == Route.Panel);
            Check(NetEaseDirect.Plan(view, songs[0], false, mode, true, false) == Route.Panel);
            Check(NetEaseDirect.Plan(view, songs[3], false, mode, true, true) == Route.Panel);
        }
        foreach (var mode in new Mode?[] { Mode.Single, Mode.Shuffle, null })
            Check(NetEaseDirect.Plan(view, songs[2], false, mode, true, true) == Route.Panel);
        Check(NetEaseDirect.Plan(view, songs[3], true, null, false, false) == Route.Insert);
        Check(NetEaseDirect.Plan(view, songs[1], true, null, false, false) == null);
        Check(NetEaseDirect.Plan(view, songs[2] with { Id = "999" }, false, Mode.List, true, true) == null);
        var plain = view with { Descriptor = descriptor with { CanInsert = false } };
        Check(NetEaseDirect.Plan(plain, songs[2], true, Mode.List, true, true) == null);
        var duplicate = view with { Songs = [.. q, songs[2], songs[3] with { Title = "C", Artists = ["Z"] }] };
        Check(NetEaseDirect.Plan(duplicate, songs[2], false, Mode.Order, true, true) == Route.Panel);
        Check(NetEaseDirect.Plan(duplicate, songs[2], true, Mode.Order, true, true) == null);
        Console.WriteLine("PASS: only unambiguous, supported adjacent skips bypass the panel without explicit insertion");

        Check(NetEaseQueue.Same(NetEaseDirect.InsertAfter(view, songs[2]), songs));
        Check(NetEaseQueue.Same(NetEaseDirect.InsertAfter(view, songs[0]),
            [songs[1] with { Order = 0 }, songs[0] with { Order = 1 }, songs[2], songs[3]]));
        var expected = NetEaseDirect.InsertAfter(view, songs[3]);
        source = [.. q, songs[3] with { Order = 2 }, songs[2] with { Order = 3 }];
        var token = queue.Read(1, "D", "B", force: true)!.Descriptor.Token;
        Check(token != descriptor.Token && queue.MatchesInsertion(1, token, expected) && !queue.MatchesInsertion(1, token, songs));
        Check(!queue.MatchesInsertion(1, descriptor.Token, expected) && !queue.MatchesInsertion(2, token, expected));
        Check(!queue.MatchesInsertion(1, token, [source[1] with { Order = 0 }, source[0] with { Order = 1 }, .. source[2..]]));
        Console.WriteLine("PASS: insert moves only the target and requires the exact order, session and queue version");

        a = a with { Queue = descriptor };
        b = b with { Queue = descriptor };
        Check(!NetEaseQueue.Confirmed(songs, "42", a, b, new NetEaseDirect.Delivery(Route.Panel)));
        foreach (var route in new[] { Route.Next, Route.Previous, Route.Insert })
        {
            var delivery = new NetEaseDirect.Delivery(route);
            Check(NetEaseQueue.Confirmed(songs, "42", a, b, delivery));
            Check(!NetEaseQueue.Confirmed(songs, "42", a with { Queue = null }, b, delivery));
            foreach (var changed in new[] { a, b with { Queue = null }, b with { Position = 1.59 },
                b with { Queue = descriptor with { CurrentId = "51", CurrentIndex = 0 } },
                b with { Queue = descriptor with { Token = token } }, b with { SeekToken = "other" } })
                Check(!NetEaseQueue.Confirmed(songs, "42", a, changed, delivery));
        }
        Console.WriteLine("PASS: direct playback requires matching queue evidence and two advancing samples");
    }

    private static void CheckCommand()
    {
        const string path = @"C:\Program Files\NetEase\cloudmusic.exe";
        static string Command(string exe) => $"\"{exe}\" --webcmd=\"%1\"";
        Check(NetEaseDirect.Registered(path, Command(path)));
        Check(!NetEaseDirect.Registered(path, null) && !NetEaseDirect.Registered(path, Command(path) + " --extra"));
        Check(!NetEaseDirect.Registered(path, Command(@"D:\cloudmusic.exe")));
        foreach (var bad in new[] { "cloudmusic.exe", @"\\host\share\cloudmusic.exe", @"C:\other.exe" })
            Check(!NetEaseDirect.Registered(bad, Command(bad)));

        const string prefix = "--webcmd=orpheus://";
        var argument = NetEaseDirect.Argument("42");
        Check(argument.StartsWith(prefix, StringComparison.Ordinal));
        using var doc = JsonDocument.Parse(Convert.FromBase64String(argument[prefix.Length..]));
        var data = doc.RootElement;
        Check(data.EnumerateObject().Count() == 3 && data.GetProperty("type").GetString() == "song" &&
            data.GetProperty("id").GetString() == "42" && data.GetProperty("cmd").GetString() == "play");
        foreach (var bad in new[] { "", "0", "-1", "042", "+42", " 42", "42\n", "42\" --extra", "9223372036854775808" })
        {
            try { NetEaseDirect.Argument(bad); throw new Exception("Invalid direct-play ID accepted"); }
            catch (ArgumentException) { }
        }
        Console.WriteLine("PASS: direct command requires a matching executable, fixed payload and canonical song ID");
    }

    private static void CheckSession(NetEaseQueue.Song[] seed)
    {
        static void Check(bool condition)
        {
            if (!condition) throw new Exception("Unexpected queue session or page validation result");
        }

        var modified = DateTime.UtcNow;
        bool background = true, broken = false;
        var source = seed;
        int reads = 0;
        var queue = new NetEaseQueueSession(() =>
        {
            reads++;
            if (broken) throw new IOException("unreadable test queue");
            return source.Select(s => s with { Artists = s.Artists.ToArray() }).ToArray();
        }, () => modified, () => (background, false));

        var view = queue.Read(1, "A Remix", "B")!;
        var token = view.Descriptor.Token;
        Check(view.Descriptor == new QueueDescriptor(token, "51", 0, true, 2) && Guid.TryParseExact(token, "N", out _));
        Check(queue.IsCurrent(1, token) && !queue.IsCurrent(2, token));
        Check(queue.Read(1, "missing", "B") == null);
        Check(queue.Read(1, "A", "B / C")?.Descriptor == new QueueDescriptor(token, "42", 1, true, 2));
        Check(reads == 1);
        Check(view.Target(token, "42")?.Id == "42" && view.Target(token, "51") == null &&
            view.Target("stale", "42") == null && view.Target(token, "999") == null);
        var page = view.Page(token, 0)!;
        Check(page.Token == token && page.Offset == 0 && page.Total == 2 && page.Items.Length == 2);
        Check(page.Items[1] == new QueueItem("42", "A", "B / C", "X", 192.97));
        Check(view.Page("stale", 0) == null && new[] { -30, -1, 1, 30, int.MaxValue }.All(n => view.Page(token, n) == null));
        Check(!NetEaseQueueControl.Play(view.Songs, view.Current, view.Songs[1], () => true, new CancellationToken(true)));
        Check(!NetEaseQueueControl.Play(view.Songs, view.Current, view.Songs[1], () => false, CancellationToken.None));

        background = false;
        var readOnly = queue.Read(1, "A Remix", "B", force: true)!;
        Check(readOnly.Descriptor.Token == token && !readOnly.Descriptor.CanPlay && readOnly.Page(token, 0) != null &&
            readOnly.Target(token, "42") == null && reads == 2);
        background = true;
        modified = modified.AddSeconds(1);
        Check(queue.Read(1, "A", "B")?.Descriptor.Token == token && reads == 3);
        var replacement = queue.Read(2, "A", "B")!;
        Check(replacement.Descriptor.Token != token && queue.Read(1, "A", "B", force: true) == null);
        Check(queue.IsCurrent(2, replacement.Descriptor.Token));
        // 文件时间戳未动，命令仍须发现变更。恢复同一批曲目后不能复用旧版本。
        source = [seed[0], seed[1] with { DurationMs = 191000 }];
        var changed = queue.Read(2, "A", "B", force: true)!;
        Check(changed.Descriptor.Token != replacement.Descriptor.Token && changed.Page(replacement.Descriptor.Token, 0) == null);
        source = seed;
        var restored = queue.Read(2, "A", "B", force: true)!;
        Check(restored.Descriptor.Token != replacement.Descriptor.Token && restored.Descriptor.Token != changed.Descriptor.Token);
        broken = true;
        Check(queue.Read(2, "A", "B", force: true) == null && !queue.IsCurrent(2, restored.Descriptor.Token));
        broken = false;
        source = [seed[0], seed[1] with { Album = new string('X', 257) }];
        Check(queue.Read(2, "A", "B", force: true) == null);
        source = [seed[0], seed[1], seed[1] with { Order = 2, Id = "100" }];
        var ambiguous = queue.Read(2, "A Remix", "B", force: true)!;
        Check(ambiguous.Target(ambiguous.Descriptor.Token, "100") == null && queue.Read(2, "A", "B") == null);
        source = Enumerable.Range(0, 61).Select(i => seed[0] with
            { Order = i, Id = (i + 1).ToString(), Title = "Title " + i }).ToArray();
        var longList = queue.Read(2, "Title 60", "B", force: true)!;
        token = longList.Descriptor.Token;
        Check(longList.Descriptor.CurrentIndex == 60 && longList.Page(token, 0)?.Items.Length == 30 &&
            longList.Page(token, 30)?.Items[0].Id == "31" && longList.Page(token, 60)?.Items.Single().Id == "61" &&
            longList.Page(token, 90) == null);
        Console.WriteLine("PASS: queue versions, session swaps, forced revalidation, paging, ambiguity and cancellation");
    }
}
