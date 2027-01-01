// The LAN fixture compiles RelayClient*.cs directly without WPF/AppService.
// Provide the diagnostic log sink used by the LAN_DIRECT code paths.
namespace Nmrc.Desktop;

internal static class AppService
{
    internal static void Log(string message)
    {
        Console.WriteLine($"[fixture] {message}");
    }
}
