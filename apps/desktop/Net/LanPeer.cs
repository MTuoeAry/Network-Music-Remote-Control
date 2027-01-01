#if LAN_DIRECT
using System;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace Nmrc.Desktop.Net;

// libdatachannel 0.24 C ABI. Only the LAN build resolves the optional win-x64 native dependency.
// Each instance is owned by one background loop. No callbacks can outlive the native handles.
internal sealed class LanPeer : IDisposable
{
    private readonly int _pc;
    private readonly int _dc;
    private readonly byte[] _input = new byte[16384];
    private bool _disposed;
    private static int _activePeers;
    internal static int ActivePeers => Volatile.Read(ref _activePeers);

    // Probe once before advertising LAN support so a missing native library never
    // invites repeated failed negotiations on the phone.
    internal static bool Available { get; } = Probe();

    private static bool Probe()
    {
        try
        {
            using var peer = new LanPeer();
            return true;
        }
        catch (Exception)
        {
            return false;
        }
    }

    public LanPeer()
    {
        rtcInitLogger(0, IntPtr.Zero);
        var config = new Config { MaxMessageSize = 16384 };
        _pc = rtcCreatePeerConnection(ref config);
        if (_pc < 0) throw new InvalidOperationException("无法初始化局域网连接");
        _dc = rtcCreateDataChannel(_pc, "orange.lan.v1");
        if (_dc < 0)
        {
            rtcDeletePeerConnection(_pc);
            throw new InvalidOperationException("无法创建数据通道");
        }
        Interlocked.Increment(ref _activePeers);
    }

    private static bool Private(string address)
    {
        if (!IPAddress.TryParse(address, out var ip) || ip.AddressFamily != AddressFamily.InterNetwork) return false;
        var b = ip.GetAddressBytes();
        return b[0] == 10 || b[0] == 192 && b[1] == 168 || b[0] == 172 && b[1] is >= 16 and <= 31;
    }

    public string? Offer()
    {
        int count = rtcGetLocalDescription(_pc, _input, _input.Length);
        if (count <= 0 || count > _input.Length) return null;
        string[] lines = Encoding.UTF8.GetString(_input, 0, count).TrimEnd('\0', '\n', '\r').Split("\r\n");
        var candidates = lines.Where(l => l.StartsWith("a=candidate:", StringComparison.Ordinal))
            .Where(l =>
            {
                var fields = l.Split(' ');
                return fields.Length >= 8 && fields[2].Equals("udp", StringComparison.OrdinalIgnoreCase)
                    && fields[6] == "typ" && fields[7] == "host" && Private(fields[4]);
            }).ToArray();
        if (candidates.Length == 0) return null;

        var keep = lines.Where(l => !l.StartsWith("a=candidate:") && l != "a=end-of-candidates")
            .Select(l => l.StartsWith("c=") ? "c=IN IP4 0.0.0.0" : l);
        return string.Join("\r\n", keep.Concat(candidates)) + "\r\na=end-of-candidates\r\n";
    }

    public bool Answer(string sdp) =>
        sdp.Length is > 0 and <= 12288 && !sdp.Contains('\0') &&
        !sdp.Contains("candidate:", StringComparison.OrdinalIgnoreCase) &&
        !sdp.Contains("remote-candidates", StringComparison.OrdinalIgnoreCase) &&
        sdp.Contains("m=application ") && rtcSetRemoteDescription(_pc, sdp, "answer") == 0;

    public bool Open => rtcIsOpen(_dc);
    public bool Closed => rtcIsClosed(_dc);
    public bool PrivatePeer()
    {
        int n = rtcGetRemoteAddress(_pc, _input, _input.Length);
        return n > 0 && n <= _input.Length && Private(Encoding.UTF8.GetString(_input, 0, n).Split(':')[0]);
    }
    public bool Send(string text) => rtcGetBufferedAmount(_dc) is >= 0 and < 65536 && rtcSendMessage(_dc, text, -1) == 0;
    public string? Read()
    {
        int size = _input.Length;
        int result = rtcReceiveMessage(_dc, _input, ref size);
        if (result == -3) return null;
        if (result != 0 || size >= -1 || size < -4097) throw new InvalidOperationException("无效局域网消息");
        return Encoding.UTF8.GetString(_input, 0, -size - 1);
    }
    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        rtcDeleteDataChannel(_dc);
        rtcDeletePeerConnection(_pc);
        Interlocked.Decrement(ref _activePeers);
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Config
    {
        public IntPtr IceServers;
        public int IceServersCount;
        public IntPtr ProxyServer, BindAddress;
        public int CertificateType, IceTransportPolicy;
        public byte EnableIceTcp, EnableIceUdpMux, DisableAutoNegotiation, ForceMediaTransport;
        public ushort PortRangeBegin, PortRangeEnd;
        public int Mtu, MaxMessageSize;
    }

    private const string Dll = "datachannel.dll";
    private const DllImportSearchPath Paths = DllImportSearchPath.AssemblyDirectory | DllImportSearchPath.System32;
    [DefaultDllImportSearchPaths(Paths), DllImport(Dll)]
    private static extern void rtcInitLogger(int level, IntPtr callback);
    [DefaultDllImportSearchPaths(Paths), DllImport(Dll)]
    private static extern int rtcCreatePeerConnection(ref Config config);
    [DefaultDllImportSearchPaths(Paths), DllImport(Dll)]
    private static extern int rtcCreateDataChannel(int pc, string label);
    [DefaultDllImportSearchPaths(Paths), DllImport(Dll)]
    private static extern int rtcGetLocalDescription(int pc, [Out] byte[] buffer, int size);
    [DefaultDllImportSearchPaths(Paths), DllImport(Dll)]
    private static extern int rtcGetRemoteAddress(int pc, [Out] byte[] buffer, int size);
    [DefaultDllImportSearchPaths(Paths), DllImport(Dll)]
    private static extern int rtcSetRemoteDescription(int pc, [MarshalAs(UnmanagedType.LPUTF8Str)] string sdp, string type);
    [DefaultDllImportSearchPaths(Paths), DllImport(Dll)]
    [return: MarshalAs(UnmanagedType.I1)]
    private static extern bool rtcIsOpen(int channel);
    [DefaultDllImportSearchPaths(Paths), DllImport(Dll)]
    [return: MarshalAs(UnmanagedType.I1)]
    private static extern bool rtcIsClosed(int channel);
    [DefaultDllImportSearchPaths(Paths), DllImport(Dll)]
    private static extern int rtcGetBufferedAmount(int channel);
    [DefaultDllImportSearchPaths(Paths), DllImport(Dll)]
    private static extern int rtcSendMessage(int channel, [MarshalAs(UnmanagedType.LPUTF8Str)] string data, int size);
    [DefaultDllImportSearchPaths(Paths), DllImport(Dll)]
    private static extern int rtcReceiveMessage(int channel, [Out] byte[] buffer, ref int size);
    [DefaultDllImportSearchPaths(Paths), DllImport(Dll)]
    private static extern int rtcDeleteDataChannel(int channel);
    [DefaultDllImportSearchPaths(Paths), DllImport(Dll)]
    private static extern int rtcDeletePeerConnection(int pc);
}
#endif
