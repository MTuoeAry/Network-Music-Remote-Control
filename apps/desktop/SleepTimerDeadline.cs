using System;

namespace Nmrc.Desktop;

public static class SleepTimerDeadline
{
    public const int MaxMinutes = 180;

    public static DateTimeOffset Extend(DateTimeOffset? deadline, DateTimeOffset now, int minutes)
    {
        if (minutes < 1 || minutes > MaxMinutes) throw new ArgumentOutOfRangeException(nameof(minutes), "延长时间须为 1–180 分钟。");
        if (deadline is null || deadline <= now) throw new InvalidOperationException("当前没有正在计时的定时暂停，请先设定时长。");
        var extended = deadline.Value.AddMinutes(minutes);
        if (extended > now.AddMinutes(MaxMinutes)) throw new InvalidOperationException("剩余时间最多为 180 分钟，暂时无法继续延长。");
        return extended;
    }
}
