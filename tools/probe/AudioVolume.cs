using System;
using System.Runtime.InteropServices;

// 系统主音量读取（CoreAudio IAudioEndpointVolume）。
// 供 PowerShell 探测脚本通过 Add-Type -Path 加载，用于验证音量键注入是否实际生效。
public static class AudioVolume
{
    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    public class MMDeviceEnumerator { }

    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"),
     InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IMMDeviceEnumerator
    {
        int EnumAudioEndpoints(int dataFlow, int dwStateMask, out IntPtr ppDevices);
        int GetDefaultAudioEndpoint(int dataFlow, int role, out IntPtr ppEndpoint);
        int GetDevice([MarshalAs(UnmanagedType.LPWStr)] string pwstrId, out IntPtr ppDevice);
        int RegisterEndpointNotificationCallback(IntPtr pClient);
        int UnregisterEndpointNotificationCallback(IntPtr pClient);
    }

    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"),
     InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IMMDevice
    {
        int Activate(ref Guid iid, int dwClsCtx, IntPtr pActivationParams,
                     [MarshalAs(UnmanagedType.Interface)] out object ppInterface);
        int OpenPropertyStore(int stgmAccess, out IntPtr ppProperties);
        int GetId([MarshalAs(UnmanagedType.LPWStr)] out string ppstrId);
        int GetState(out int pdwState);
    }

    [ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"),
     InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IAudioEndpointVolume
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

    private const int eRender = 0;
    private const int eConsole = 0;
    private const int CLSCTX_ALL = 23;

    private static IAudioEndpointVolume Endpoint()
    {
        var en = (IMMDeviceEnumerator)(new MMDeviceEnumerator());
        IntPtr devPtr;
        int hr = en.GetDefaultAudioEndpoint(eRender, eConsole, out devPtr);
        if (hr != 0 || devPtr == IntPtr.Zero)
        {
            throw new InvalidOperationException("GetDefaultAudioEndpoint failed, hr=0x" + hr.ToString("X8"));
        }

        var dev = (IMMDevice)Marshal.GetObjectForIUnknown(devPtr);
        Marshal.Release(devPtr);

        Guid iid = typeof(IAudioEndpointVolume).GUID;
        object o;
        int hr2 = dev.Activate(ref iid, CLSCTX_ALL, IntPtr.Zero, out o);
        if (hr2 != 0 || o == null)
        {
            throw new InvalidOperationException("IMMDevice.Activate failed, hr=0x" + hr2.ToString("X8"));
        }
        return (IAudioEndpointVolume)o;
    }

    public static int GetLevelPercent()
    {
        float v;
        Endpoint().GetMasterVolumeLevelScalar(out v);
        return (int)Math.Round(v * 100f);
    }

    public static bool GetMute()
    {
        bool m;
        Endpoint().GetMute(out m);
        return m;
    }
}
