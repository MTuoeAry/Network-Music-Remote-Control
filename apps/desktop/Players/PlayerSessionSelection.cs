using System;
using System.Collections.Generic;
using System.Linq;

namespace Nmrc.Desktop.Players;

public sealed record PlayerOption(string SourceId, string Name, bool Available)
{
    public string Label => Available ? Name : Name + "（未检测到会话）";
}

public interface IPlayerSelection
{
    IReadOnlyList<PlayerOption> GetPlayerOptions();
    void SelectPlayer(string? sourceId);
}

public static class PlayerSessionSelection
{
    /// <summary>A missing pinned app must return no session, never the system's unrelated current app.</summary>
    public static T? Select<T>(IReadOnlyList<T> sessions, T? current, T? previous,
        Func<T, string> sourceId, string? preferred) where T : class
    {
        if (string.IsNullOrWhiteSpace(preferred)) return current;
        var matches = sessions.Where(s => string.Equals(sourceId(s), preferred, StringComparison.OrdinalIgnoreCase)).ToArray();
        if (previous is not null && matches.Any(s => ReferenceEquals(s, previous))) return previous;
        if (current is not null && matches.Any(s => ReferenceEquals(s, current))) return current;
        return matches.FirstOrDefault();
    }
}
