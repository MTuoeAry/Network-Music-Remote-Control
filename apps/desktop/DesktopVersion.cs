using System.Reflection;

namespace Nmrc.Desktop;

public static class DesktopVersion
{
    public static string Current => Assembly.GetExecutingAssembly().GetName().Version?.ToString(3) ?? "未知";
}
