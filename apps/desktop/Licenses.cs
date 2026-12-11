using System.IO;

namespace Nmrc.Desktop;

/// <summary>Versioned notices travel inside the same EXE as the application and its updates.</summary>
public static class Licenses
{
    public static string Read()
    {
        using var stream = typeof(Licenses).Assembly.GetManifestResourceStream("Nmrc.Desktop.ThirdPartyNotices")
            ?? throw new InvalidDataException("随程序提供的许可声明无法读取。");
        using var reader = new StreamReader(stream);
        return reader.ReadToEnd();
    }
}
