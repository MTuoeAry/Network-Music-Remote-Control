using System;
using System.Runtime.InteropServices;

namespace Nmrc.Desktop.Platform;

/// <summary>
/// Windows 系统主音量读写（CoreAudio）。
/// </summary>
/// <remarks>
/// 需求明确：首版默认控制 Windows 系统主音量并在界面明确提示。
/// 独立应用会话见 ApplicationVolume.cs，不会回退到主音量。
/// 实现与 tools/probe/AudioVolume.cs 一致，COM 封送使用 IntPtr 转换
/// （直接用 out IMMDevice 会抛「指定的 OLE 变量无效」）。
/// </remarks>
public sealed partial class SystemVolume : IDisposable
{
    private readonly IAudioEndpointVolume _endpoint;

    public SystemVolume()
    {
        var enumerator = (IMMDeviceEnumerator)(new MMDeviceEnumerator());
        IntPtr devicePtr;
        // COM 接口声明为 int 参数，此处直接传常量值
        int hr = enumerator.GetDefaultAudioEndpoint(EDataFlowRender, ERoleConsole, out devicePtr);
        if (hr != 0 || devicePtr == IntPtr.Zero)
        {
            throw new InvalidOperationException($"GetDefaultAudioEndpoint 失败，hr=0x{hr:X8}");
        }

        var device = (IMMDevice)Marshal.GetObjectForIUnknown(devicePtr);
        Marshal.Release(devicePtr);

        Guid iid = typeof(IAudioEndpointVolume).GUID;
        object? volumeObj;
        int hr2 = device.Activate(ref iid, CLSCTX_ALL, IntPtr.Zero, out volumeObj);
        if (hr2 != 0 || volumeObj is null)
        {
            throw new InvalidOperationException($"IMMDevice.Activate 失败，hr=0x{hr2:X8}");
        }

        _endpoint = (IAudioEndpointVolume)volumeObj;
    }

    /// <summary>主音量百分比（0-100）。</summary>
    public int GetLevelPercent()
    {
        _endpoint.GetMasterVolumeLevelScalar(out float scalar);
        return (int)Math.Round(scalar * 100f);
    }

    /// <summary>设置主音量百分比（0-100）。</summary>
    public void SetLevelPercent(int percent)
    {
        int clamped = Math.Clamp(percent, 0, 100);
        Guid context = Guid.Empty;
        _endpoint.SetMasterVolumeLevelScalar(clamped / 100f, ref context);
    }

    /// <summary>是否静音。</summary>
    public bool GetMute()
    {
        _endpoint.GetMute(out bool muted);
        return muted;
    }

    /// <summary>设置静音状态。</summary>
    public void SetMute(bool muted)
    {
        Guid context = Guid.Empty;
        _endpoint.SetMute(muted, ref context);
    }

    public void Dispose()
    {
        if (Marshal.IsComObject(_endpoint))
        {
            Marshal.ReleaseComObject(_endpoint);
        }
    }

    // ---------------- COM 声明 ----------------

    private const int EDataFlowRender = 0;
    private const int ERoleConsole = 0;
    private const int CLSCTX_ALL = 23;

    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    private class MMDeviceEnumerator
    {
    }

    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"),
     InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IMMDeviceEnumerator
    {
        int EnumAudioEndpoints(int dataFlow, int dwStateMask, out IntPtr ppDevices);
        [PreserveSig] int GetDefaultAudioEndpoint(int dataFlow, int role, out IntPtr ppEndpoint);
        int GetDevice([MarshalAs(UnmanagedType.LPWStr)] string pwstrId, out IntPtr ppDevice);
        int RegisterEndpointNotificationCallback(IntPtr pClient);
        int UnregisterEndpointNotificationCallback(IntPtr pClient);
    }

    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"),
     InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IMMDevice
    {
        [PreserveSig] int Activate(ref Guid iid, int dwClsCtx, IntPtr pActivationParams,
                     [MarshalAs(UnmanagedType.Interface)] out object? ppInterface);
        int OpenPropertyStore(int stgmAccess, out IntPtr ppProperties);
        int GetId([MarshalAs(UnmanagedType.LPWStr)] out string ppstrId);
        int GetState(out int pdwState);
    }

    [ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"),
     InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAudioEndpointVolume
    {
        int RegisterControlChangeNotify(IntPtr pNotify);
        int UnregisterControlChangeNotify(IntPtr pNotify);
        int GetChannelCount(out int pnChannelCount);
        int SetMasterVolumeLevel(float fLevelDB, ref Guid pguidEventContext);
        int SetMasterVolumeLevelScalar(float fLevel, ref Guid pguidEventContext);
        int GetMasterVolumeLevel(out float pfLevelDB);
        int GetMasterVolumeLevelScalar(out float pfLevel);
        int SetChannelVolumeLevel(uint nChannel, float fLevelDB, ref Guid pguidEventContext);
        int SetChannelVolumeLevelScalar(uint nChannel, float fLevel, ref Guid pguidEventContext);
        int GetChannelVolumeLevel(uint nChannel, out float pfLevelDB);
        int GetChannelVolumeLevelScalar(uint nChannel, out float pfLevel);
        int SetMute([MarshalAs(UnmanagedType.Bool)] bool bMute, ref Guid pguidEventContext);
        int GetMute([MarshalAs(UnmanagedType.Bool)] out bool pbMute);
        int GetVolumeStepInfo(out uint pnStep, out uint pnStepCount);
        int VolumeStepUp(ref Guid pguidEventContext);
        int VolumeStepDown(ref Guid pguidEventContext);
        int QueryHardwareSupport(out uint pdwHardwareSupportMask);
        int GetVolumeRange(out float pflVolumeMindB, out float pflVolumeMaxdB, out float pflVolumeIncrementdB);
    }
}
