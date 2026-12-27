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
}
