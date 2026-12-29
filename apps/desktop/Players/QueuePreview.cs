using System;
using System.Threading;
using System.Threading.Tasks;

namespace Nmrc.Desktop.Players;

// 一个播放器只保留最后一个可见位置。面板的打开、滚动、点歌与清理始终在同一 MTA 线程。
// 提示只提供序号。只有真实点歌才能提交 Play 委托，且一旦进入委托，失败也不能补点。
internal sealed class QueuePreview<TPanel>(int idleMs = 9000)
{
    internal delegate void ServePanel(TPanel panel, string original, Action<int, Func<bool>> scroll);
    internal delegate Task OpenPanel(CancellationToken token, ServePanel serve);

    private sealed class Visit(string key, int index, CancellationToken connection)
    {
        internal readonly string Key = key;
        internal readonly CancellationToken Connection = connection;
        internal readonly CancellationTokenSource Lifetime = CancellationTokenSource.CreateLinkedTokenSource(connection);
        internal readonly AutoResetEvent Wake = new(false);
        internal Task Done = Task.CompletedTask;
        internal int? Next = index;
        internal TaskCompletionSource? Paused;
        internal string? Original;
        internal Func<TPanel, string?>? Play;
        internal bool Attempted;
        internal string? ActiveRow;
    }

    private readonly object _gate = new();
    private Visit? _visit;

    // open 核实会话、队列和当前行后，同步调用 serve，最后由 open 清理窗口。
    internal void Offer(string key, int index, CancellationToken connection, OpenPanel open)
    {
        lock (_gate)
        {
            if (connection.IsCancellationRequested || _visit?.Play != null || _visit?.Paused != null) return;
            if (_visit is { } old && old.Key == key && old.Connection == connection && !old.Lifetime.IsCancellationRequested)
            {
                old.Next = index;
                old.Lifetime.CancelAfter(idleMs);
                old.Wake.Set();
                return;
            }
            var previous = StopLocked();
            var visit = _visit = new Visit(key, index, connection);
            visit.Lifetime.CancelAfter(idleMs);
            visit.Done = Task.Run(async () =>
            {
                try
                {
                    await previous.ConfigureAwait(false);
                    visit.Lifetime.Token.ThrowIfCancellationRequested();
                    await open(visit.Lifetime.Token, (panel, original, scroll) =>
                        Serve(visit, panel, original, scroll)).ConfigureAwait(false);
                }
                catch (Exception ex) when (ex is not OutOfMemoryException)
                {
                    // 打开或预滚动失败可走原流程。点击或清理失败不能报告已确认。
                    visit.ActiveRow = null;
                }
                finally
                {
                    lock (_gate) if (_visit == visit) _visit = null;
                    visit.Wake.Dispose();
                    visit.Lifetime.Dispose();
                }
            });
        }
    }

    private void Serve(Visit visit, TPanel panel, string original, Action<int, Func<bool>> scroll)
    {
        var token = visit.Lifetime.Token;
        WaitHandle[] signals = [visit.Wake, token.WaitHandle];
        bool Superseded()
        {
            lock (_gate) return visit.Next != null || visit.Paused != null || visit.Play != null || token.IsCancellationRequested;
        }
        while (!token.IsCancellationRequested)
        {
            int? index;
            Func<TPanel, string?>? play;
            lock (_gate)
            {
                visit.Paused?.TrySetResult();
                play = visit.Play;
                if (play != null && original != visit.Original) return;
                index = visit.Next;
                visit.Next = null;
            }
            if (play != null)
            {
                token.ThrowIfCancellationRequested();
                visit.Attempted = true;
                visit.ActiveRow = play(panel);
                return;
            }
            if (index.HasValue) scroll(index.Value, Superseded);
            else WaitHandle.WaitAny(signals);
        }
    }

    // 受保护的滚动消息投递时会临时禁用渲染控件。等其释放再读窗口能力，避免误判为只读。
    internal Task PauseAsync(string key)
    {
        lock (_gate)
        {
            if (_visit == null) return Task.CompletedTask;
            if (_visit.Key != key || _visit.Lifetime.IsCancellationRequested) return StopLocked();
            _visit.Next = null;
            _visit.Paused ??= new(TaskCreationOptions.RunContinuationsAsynchronously);
            _visit.Wake.Set();
            return Task.WhenAny(_visit.Done, _visit.Paused.Task);
        }
    }

    internal async Task<(bool Attempted, string? Row)> UseAsync(string key, string original, Func<TPanel, string?> play)
    {
        Visit visit;
        lock (_gate)
        {
            if (_visit == null) return default;
            visit = _visit;
            if (visit.Play != null) throw new InvalidOperationException("队列正在点歌");
            if (visit.Key != key || visit.Lifetime.IsCancellationRequested) StopLocked();
            else
            {
                // 准备完成后由真实命令的截止时间管理点击。
                visit.Lifetime.CancelAfter(Timeout.Infinite);
                visit.Original = original;
                visit.Play = play;
                visit.Wake.Set();
            }
        }
        await visit.Done.ConfigureAwait(false);
        return (visit.Attempted, visit.ActiveRow);
    }

    private Task StopLocked()
    {
        if (_visit == null) return Task.CompletedTask;
        // 关闭手机列表不应取消已经提交的点歌，它有自己的截止时间和连接取消令牌。
        if (_visit.Play == null) _visit.Lifetime.Cancel();
        return _visit.Done;
    }

    internal Task StopAsync(string? key = null)
    {
        lock (_gate) return key == null || key == _visit?.Key ? StopLocked() : Task.CompletedTask;
    }
}
