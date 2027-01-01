using System.Diagnostics;
using System.Text.Json;

namespace Nmrc.Desktop.Net;

// Test-only partial view of RelayClient resources; included only by isolated fixture projects.
public sealed partial class RelayClient
{
    private static long CollectMemory()
    {
        GC.Collect();
        GC.WaitForPendingFinalizers();
        GC.Collect();
        return GC.GetTotalMemory(false);
    }

    internal string ProbeJson()
    {
        int pending, completed, active;
        lock (_cloudResults)
        {
            pending = _cloudPending.Count;
            completed = _cloudResults.Count;
            active = _activeOrigins.Count;
        }
        return JsonSerializer.Serialize(new
        {
            pending,
            completed,
            revoked = _revokedBindings.Count,
            pendingRevocations = GetPendingRevocations().Count,
#if LAN_DIRECT
            peers = _lan.Count,
            nativePeers = LanPeer.ActivePeers,
#endif
            active,
            queue = _cloudCommands.Reader.Count,
            maintenance = _maintenanceTask is { IsCompleted: false },
            cloudWorker = _cloudWorkerTask is { IsCompleted: false },
            playQueue = _playQueueTask is { IsCompleted: false },
            memory = CollectMemory(),
            threads = Process.GetCurrentProcess().Threads.Count,
        });
    }
}
