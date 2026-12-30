using Nmrc.Desktop;
using Nmrc.Desktop.Players;

// 真实 AppService 和中继，隔离的固定曲目与面板。故意不实现冷启动点歌，确保测试命中预定位。
internal sealed class QueuePreviewService : IPlayerAdapter, IQueuePlayer, IQueuePreviewPlayer
{
    internal static async Task RunAsync(string url)
    {
        var endpoint = new Uri(url);
        if (!endpoint.IsLoopback || endpoint.Scheme != "ws" || endpoint.Port == 8787)
            throw new ArgumentException("isolated loopback required");
        var config = new ClientConfig { ServerUrl = url, DeviceId = "dev_queue", DeviceToken = "queue-render-desktop-test-token" };
        var directory = Path.GetFullPath(Path.Combine(".temp", "queue-ui", Guid.NewGuid().ToString("N")));
        await using var service = new AppService(config, new QueuePreviewService(), directory);
        await service.StartAsync();
        await Console.In.ReadLineAsync().WaitAsync(TimeSpan.FromSeconds(45));
    }

    private readonly QueuePreview<QueuePreviewService> _preview = new();
    private readonly NetEaseQueueSession _queue = new(() => Enumerable.Range(0, 417).Select(i =>
        new NetEaseQueue.Song((1000 + i).ToString(), i, "Test " + i, ["Artist"], "Album", 180000, 416 - i)).ToArray(),
        () => DateTime.MinValue, () => (true, false));
    private int _current;
    private long _seq;
    private NetEaseQueueSession.View View => _queue.Read(1, "Test " + _current, "Artist", force: true)!;

    public void PreviewQueue(string key, int? index, CancellationToken connection)
    {
        if (index == null) { _ = _preview.StopAsync(key); return; }
        _preview.Offer(key, index.Value, connection, (token, serve) =>
        {
            var view = View;
            if (view.Descriptor.Token != key) throw new InvalidOperationException();
            Console.WriteLine("OPEN");
            serve(this, view.Current.Id, scroll => Console.WriteLine("POSITION " + scroll.Start.Index));
            Console.WriteLine("CLOSED");
            return Task.CompletedTask;
        });
    }

    public Task<QueuePage?> GetQueueAsync(string key, int offset, CancellationToken token)
        => Task.FromResult(View.Page(key, offset));

    public async Task<bool> PlayQueueItemAsync(string key, string id, CancellationToken token)
    {
        await _preview.PauseAsync(key).WaitAsync(token);
        var view = View;
        if (view.Target(key, id) is not { } target) return false;
        var result = await _preview.UseAsync(key, view.Current.Id, panel =>
        {
            Console.WriteLine("SELECT " + id);
            panel._current = target.Order;
            return id;
        });
        return result == (true, id) && NetEaseQueue.Same(view.Songs, View.Songs);
    }

    public Task<bool> InsertQueueItemAsync(string key, string id, CancellationToken token)
        => throw new InvalidOperationException("Unexpected insert");
    public string Id => "cloudmusic";
    public string Name => "Queue fixture";
    public bool IsRunning => true;
    public PlayerCapabilities Capabilities { get; } = new() { Metadata = true };
    public event EventHandler<PlaybackSnapshot>? StateChanged { add { } remove { } }
    public Task StartAsync(CancellationToken cancellationToken = default) => Task.CompletedTask;
    public Task StopAsync() => _preview.StopAsync();
    public Task<PlaybackSnapshot?> GetSnapshotAsync(CancellationToken cancellationToken = default)
    {
        var view = View;
        return Task.FromResult<PlaybackSnapshot?>(new() {
            Status = _current == 0 ? "paused" : "playing", Player = new(Id, Name), Capabilities = Capabilities,
            Track = new() { Title = view.Current.Title, Artist = "Artist", Album = "Album" },
            Queue = view.Descriptor, Muted = true, Seq = Interlocked.Increment(ref _seq),
            UpdatedAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()
        });
    }
    public Task<(bool Ok, string? Error)> ExecuteAsync(ControlCommand command, int? volume = null,
        CancellationToken cancellationToken = default) => throw new InvalidOperationException("Unexpected command");
    public Task<(byte[] Data, string MimeType)?> GetCoverAsync(CancellationToken cancellationToken = default)
        => Task.FromResult<(byte[], string)?>(null);
    public async ValueTask DisposeAsync() => await StopAsync();
}
