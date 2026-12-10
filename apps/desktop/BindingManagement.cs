using System;
using System.Collections.Generic;
using System.Linq;

namespace Nmrc.Desktop;

/// <summary>授权列表的展示顺序及待用户确认的清理计划；不推断物理手机身份，也不执行撤销。</summary>
public sealed record BindingReview(
    IReadOnlyList<BoundClient> OrderedBindings,
    BoundClient? Keeper,
    IReadOnlyList<string> RevokeBindingIds,
    string? CleanupUnavailableReason)
{
    public bool CanCleanup => Keeper is not null && RevokeBindingIds.Count > 0;
}

public static class BindingManagement
{
    public static long LastActivity(BoundClient binding) => binding.LastSeenAt ?? binding.BoundAt;

    /// <summary>仅在能确定唯一保留入口、且其余全部离线时给出清理候选。</summary>
    public static BindingReview Analyze(IReadOnlyList<BoundClient> bindings)
    {
        if (bindings is null) throw new ArgumentNullException(nameof(bindings));
        var ids = new HashSet<string>(StringComparer.Ordinal);
        foreach (var binding in bindings)
        {
            if (binding is null || string.IsNullOrWhiteSpace(binding.BindingId) || !ids.Add(binding.BindingId))
                throw new ArgumentException("授权列表包含缺失或重复的标识，无法安全生成清理计划。", nameof(bindings));
        }

        var ordered = bindings.OrderByDescending(b => b.Connected)
            .ThenByDescending(LastActivity)
            .ThenBy(b => b.BindingId, StringComparer.Ordinal)
            .ToArray();
        BoundClient? keeper = null;
        string? unavailable = null;
        var online = ordered.Where(b => b.Connected).ToArray();
        if (online.Length == 1) keeper = online[0];
        else if (online.Length > 1)
            unavailable = "有多个授权入口在线，请逐条确认后撤销。";
        else if (ordered.Length > 0)
        {
            long latest = LastActivity(ordered[0]);
            if (latest <= 0)
                unavailable = "尚无足够的使用记录，无法确定要保留的授权，请逐条确认。";
            else if (ordered.Count(b => LastActivity(b) == latest) != 1)
                unavailable = "最近使用时间相同，无法确定要保留的授权，请逐条确认。";
            else keeper = ordered[0];
        }

        if (ordered.Length < 2)
            return new BindingReview(ordered, keeper, Array.Empty<string>(), "没有需要清理的旧授权。");
        if (keeper is null)
            return new BindingReview(ordered, null, Array.Empty<string>(), unavailable);

        var candidates = ordered.Where(b => b.BindingId != keeper.BindingId).ToArray();
        // 不把设备名称作为身份，也不生成会撤销其他在线入口的计划。
        if (candidates.Any(b => b.Connected))
            return new BindingReview(ordered, keeper, Array.Empty<string>(), "其他授权入口仍在线，请逐条确认后撤销。");
        return new BindingReview(ordered, keeper, candidates.Select(b => b.BindingId).ToArray(), null);
    }
}
