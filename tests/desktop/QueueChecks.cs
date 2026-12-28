using System.Text.Json;
using Nmrc.Desktop.Players;

internal static class QueueChecks
{
    public static void Run()
    {
        static void Check(bool condition)
        {
            if (!condition) throw new Exception("Unexpected queue validation result");
        }

        Check(NetEaseQueuePanel.AcceptFocus(10, 1, 10, 1, true, true, false));
        Check(NetEaseQueuePanel.AcceptFocus(20, 2, 10, 1, true, true, false));
        Check(!NetEaseQueuePanel.AcceptFocus(11, 1, 10, 1, true, true, false));
        Check(!NetEaseQueuePanel.AcceptFocus(0, 0, 10, 1, true, true, false));
        Check(!NetEaseQueuePanel.AcceptFocus(20, 2, 10, 1, false, true, false));
        Check(!NetEaseQueuePanel.AcceptFocus(20, 2, 10, 1, true, false, false));
        Check(!NetEaseQueuePanel.AcceptFocus(20, 2, 10, 1, true, true, true));
        Console.WriteLine("PASS: queue accepts player foreground and covered windows, rejecting popups and invalid focus");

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
        CheckSession(q);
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
        }, () => modified, () => background);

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
