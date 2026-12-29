using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Win32;
using Mode = Nmrc.Desktop.Players.NetEasePlayMode.Mode;
using Song = Nmrc.Desktop.Players.NetEaseQueue.Song;
using Session = Windows.Media.Control.GlobalSystemMediaTransportControlsSession;

namespace Nmrc.Desktop.Players;

// 普通点歌必须保持队列。Orpheus 会唤起主窗、移动目标曲，只供显式单次插播使用。
internal static class NetEaseDirect
{
    internal enum Route { Panel, Next, Previous, Insert }
    internal sealed record Delivery(Route Via, string? ActiveRow = null);

    internal static Route? Plan(NetEaseQueueSession.View view, Song target, bool insert,
        Mode? mode, bool next, bool previous)
    {
        if (view.Target(view.Descriptor.Token, target.Id) != target) return null;
        // 直达没有队列高亮作为佐证，播放栏的标题必须能单独消歧。
        bool distinct = view.Songs.Count(s => s.Title == target.Title) == 1;
        if (insert) return distinct && view.Descriptor.CanInsert ? Route.Insert : null;
        if (!distinct || mode is not (Mode.Order or Mode.List)) return Route.Panel;
        return (target.Order - view.Current.Order) switch
        {
            1 when next => Route.Next,
            -1 when previous => Route.Previous,
            _ => Route.Panel,
        };
    }

    // 插播只允许保持原队列，或把唯一指定曲目移到原曲之后。其余歌曲不得改序或变化。
    internal static Song[] InsertAfter(NetEaseQueueSession.View view, Song target)
    {
        var songs = view.Songs.ToList();
        songs.RemoveAt(target.Order);
        songs.Insert(songs.IndexOf(view.Current) + 1, target);
        return songs.Select((s, i) => s.Order == i ? s : s with { Order = i }).ToArray();
    }

    internal static bool CanInsert(int pid) => Executable(pid) != null;

    private static string? Executable(int pid)
    {
        try
        {
            using var running = Process.GetProcessById(pid);
            var module = running.MainModule;
            if (module?.FileVersionInfo.FileVersion != "3.1.46.205697") return null;
            using var registration = Registry.ClassesRoot.OpenSubKey(@"orpheus\shell\open\command");
            return Registered(module.FileName, registration?.GetValue(null) as string) ? module.FileName : null;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or System.Security.SecurityException
            or InvalidOperationException or ArgumentException or NotSupportedException or System.ComponentModel.Win32Exception)
        { return null; }
    }

    // 只比对协议注册信息。不会执行注册表中的命令行，也不通过 Shell 解析手机输入。
    internal static bool Registered(string path, string? command)
    {
        if (command == null || !Path.IsPathFullyQualified(path) || path.StartsWith('\\') ||
            !string.Equals(Path.GetFileName(path), "cloudmusic.exe", StringComparison.OrdinalIgnoreCase)) return false;
        var quoted = $"\"{path}\"";
        return command.StartsWith(quoted, StringComparison.OrdinalIgnoreCase) &&
            command[quoted.Length..].TrimStart() == "--webcmd=\"%1\"";
    }

    internal static string Argument(string id)
    {
        if (!long.TryParse(id, NumberStyles.None, CultureInfo.InvariantCulture, out long number) ||
            number <= 0 || number.ToString(CultureInfo.InvariantCulture) != id)
            throw new ArgumentException("无效的歌曲标识", nameof(id));
        var data = JsonSerializer.SerializeToUtf8Bytes(new { type = "song", id, cmd = "play" });
        return "--webcmd=orpheus://" + Convert.ToBase64String(data);
    }

    internal static async Task<bool> SendAsync(Route route, Session session, Song[] songs, Song target,
        Func<bool> current, CancellationToken token)
    {
        string? path = route == Route.Insert && NetEaseQueueControl.AvailablePid() is int pid ? Executable(pid) : null;
        if (token.IsCancellationRequested || !NetEaseQueue.Same(songs, NetEaseQueue.Read()) || !current()) return false;
        token.ThrowIfCancellationRequested();
        if (route == Route.Next) return await session.TrySkipNextAsync().AsTask(token);
        if (route == Route.Previous) return await session.TrySkipPreviousAsync().AsTask(token);
        if (route != Route.Insert || path == null) return false;
        var launch = new ProcessStartInfo(path)
        {
            UseShellExecute = false, CreateNoWindow = true, WindowStyle = ProcessWindowStyle.Hidden,
            WorkingDirectory = Path.GetDirectoryName(path)!,
        };
        launch.ArgumentList.Add(Argument(target.Id));
        token.ThrowIfCancellationRequested();
        using var request = Process.Start(launch);
        return request != null;
    }
}
