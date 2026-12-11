using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows;

namespace Nmrc.Desktop.UI;

/// <summary>Retry transient clipboard contention without blocking the WPF dispatcher between attempts.</summary>
public static class ClipboardPresentation
{
    public static async Task CopyTextAsync(string text)
    {
        for (int attempt = 0; ; attempt++)
        {
            try { Clipboard.SetText(text); return; }
            catch (ExternalException) when (attempt < 3) { await Task.Delay(150 * (attempt + 1)); }
        }
    }
}
