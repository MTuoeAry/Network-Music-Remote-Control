using System.Text.Json;
using Nmrc.Desktop;
using Nmrc.Desktop.Players;

internal static class QueuePreviewChecks
{
    private const string Key = "0123456789abcdef0123456789abcdef";
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(5);
    private static void Check(bool condition)
    {
        if (!condition) throw new Exception("Unexpected queue preview behavior");
    }
    private static TaskCompletionSource Signal() => new(TaskCreationOptions.RunContinuationsAsynchronously);

    // 不创建 UIA 对象，也不读取本机播放器。使用正式调度器与可控的阻塞点模拟列表重绘。
    private sealed class Panel
    {
        internal readonly TaskCompletionSource Closed = Signal(), Moved = Signal();
        internal readonly List<int> Positions = [];
        internal int Worker, Clicks;
        internal bool SameThread = true;
        internal Action<int, Func<bool>>? DuringScroll;
        internal bool FailCleanup;

        internal Task Open(CancellationToken token, QueuePreview<Panel>.ServePanel serve)
        {
            Worker = Environment.CurrentManagedThreadId;
            try
            {
                serve(this, "original", (index, superseded) =>
                {
                    token.ThrowIfCancellationRequested();
                    SameThread &= Worker == Environment.CurrentManagedThreadId;
                    Positions.Add(index);
                    Moved.TrySetResult();
                    DuringScroll?.Invoke(index, superseded);
                });
            }
            finally
            {
                SameThread &= Worker == Environment.CurrentManagedThreadId;
                Closed.TrySetResult();
            }
            if (FailCleanup) throw new InvalidOperationException();
            return Task.CompletedTask;
        }

        internal string Play()
        {
            SameThread &= Worker == Environment.CurrentManagedThreadId;
            Clicks++;
            return "verified";
        }
    }

    internal static async Task RunAsync()
    {
        var queue = new QueueDescriptor(Key, "1", 0, true, 417);
        bool Accept(object? index, QueueDescriptor state, string key = Key, string extra = "")
        {
            using var doc = JsonDocument.Parse("{\"type\":\"queue.preview\",\"queueToken\":\"" + key +
                "\",\"index\":" + JsonSerializer.Serialize(index) + extra + "}");
            return AppService.ReadPreview(doc.RootElement, state, out var received, out var position) &&
                received == key && Equals(index, position);
        }
        Check(Accept(0, queue) && Accept(416, queue) && Accept(null, queue));
        Check(!Accept(417, queue) && !Accept(-1, queue) && !Accept(3, queue with { CanPlay = false }));
        Check(!Accept(1, queue, new string('a', 32)) && !Accept(1, queue, Key, ",\"queueItemId\":\"2\""));
        Console.WriteLine("PASS: preview rejects unexpected desktop fields, stale tokens, read-only and out-of-range rows");

        var preview = new QueuePreview<Panel>();
        var panel = new Panel();
        using var resume = new ManualResetEventSlim();
        var last = Signal();
        panel.DuringScroll = (i, _) =>
        {
            if (i == 0) resume.Wait(Limit);
            if (i == 416) last.TrySetResult();
        };
        preview.Offer(Key, 0, default, panel.Open);
        await panel.Moved.Task.WaitAsync(Limit);
        for (int i = 1; i <= 416; i++) preview.Offer(Key, i, default, panel.Open);
        resume.Set();
        await last.Task.WaitAsync(Limit);
        Check(panel.Clicks == 0);
        var result = await preview.UseAsync(Key, "original", p => p.Play()).WaitAsync(Limit);
        Check(result == (true, "verified") && panel.Positions.SequenceEqual([0, 416]) &&
            panel.SameThread && panel.Closed.Task.IsCompleted && panel.Clicks == 1);
        Check(await preview.UseAsync(Key, "original", p => p.Play()) == default);
        Console.WriteLine("PASS: 417 positions coalesce to latest, same-thread handoff and cleanup, single click");

        var interrupted = false;
        panel = new Panel { DuringScroll = (_, stale) => interrupted = SpinWait.SpinUntil(stale, Limit) };
        preview.Offer(Key, 200, default, panel.Open);
        await panel.Moved.Task.WaitAsync(Limit);
        await preview.PauseAsync(Key).WaitAsync(Limit);
        Check(interrupted && panel.Clicks == 0);
        preview.Offer(Key, 405, default, panel.Open);
        var play = preview.UseAsync(Key, "original", p => p.Play());
        await preview.StopAsync(Key).WaitAsync(Limit);
        Check(await play == (true, "verified") && panel.Positions.SequenceEqual([200]) && panel.Clicks == 1 && panel.SameThread);
        Console.WriteLine("PASS: real selection preempts scrolling and survives closing the queue");

        foreach (bool changeQueue in new[] { true, false })
        {
            panel = new Panel();
            preview.Offer(Key, 18, default, panel.Open);
            await panel.Moved.Task.WaitAsync(Limit);
            var stale = await preview.UseAsync(changeQueue ? "new" : Key, changeQueue ? "original" : "other",
                p => p.Play()).WaitAsync(Limit);
            Check(stale == default && panel.Clicks == 0 && panel.Closed.Task.IsCompleted);
        }
        panel = new Panel { FailCleanup = true };
        preview.Offer(Key, 0, default, panel.Open);
        await panel.Moved.Task.WaitAsync(Limit);
        result = await preview.UseAsync(Key, "original", p => p.Play()).WaitAsync(Limit);
        Check(result == (true, null) && panel.Clicks == 1);
        Console.WriteLine("PASS: stale session/current song cannot reuse preview, no retry after unconfirmed dispatch");

        var failed = new QueuePreview<Panel>();
        failed.Offer(Key, 1, default, (_, _) => throw new InvalidOperationException("unavailable"));
        await failed.PauseAsync(Key).WaitAsync(Limit);
        Check(await failed.UseAsync(Key, "original", p => p.Play()).WaitAsync(Limit) == default);
        panel = new Panel();
        failed.Offer(Key, 90, default, panel.Open);
        await panel.Moved.Task.WaitAsync(Limit);
        await failed.StopAsync().WaitAsync(Limit);
        Check(panel.Closed.Task.IsCompleted && panel.Clicks == 0);
        Console.WriteLine("PASS: failed opening permits cold fallback and leaves the next visit usable");

        foreach (var stop in new[] { "close", "disconnect", "idle" })
        {
            using var connection = new CancellationTokenSource();
            var scoped = new QueuePreview<Panel>(stop == "idle" ? 250 : 9000);
            panel = new Panel();
            scoped.Offer(Key, 15, connection.Token, panel.Open);
            await panel.Moved.Task.WaitAsync(Limit);
            await scoped.StopAsync("different");
            Check(!panel.Closed.Task.IsCompleted);
            if (stop == "close") await scoped.StopAsync(Key).WaitAsync(Limit);
            if (stop == "disconnect") connection.Cancel();
            await panel.Closed.Task.WaitAsync(Limit);
            Check(panel.Clicks == 0 && panel.SameThread);
        }
        Console.WriteLine("PASS: close, connection cancellation and idle expiry all clean up without playing");
    }
}
