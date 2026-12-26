using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Runtime.InteropServices;

namespace Nmrc.Desktop.Platform;

public sealed partial class SystemVolume
{
    private static readonly object MixerGate = new();
    internal readonly record struct Channel(int Pid, bool CloudMusic, bool Active, float Level, bool Muted, string Key)
    {
        internal int Percent => (int)Math.Round(Level * 100f);
    }

    // 只支持已验证的确切 SMTC 来源，不接受手机指定进程或端点。
    internal static bool SupportsSource(string? source) =>
        string.Equals(source, "cloudmusic.exe", StringComparison.OrdinalIgnoreCase);

    internal static int? SelectChannel(IReadOnlyList<Channel> channels)
    {
        int? match = null;
        for (int i = 0; i < channels.Count; i++)
        {
            if (!channels[i].CloudMusic) continue;
            if (match.HasValue) return null;
            match = i;
        }
        return match;
    }

    internal static Channel[] InspectMixer() => WithChannels((channels, _) => channels.ToArray(), inspectAll: true);

    internal static Channel? AccessPlayer(string? source, float? target = null, string? requiredKey = null)
    {
        if (!SupportsSource(source) || (target is float level && !(level >= 0 && level <= 1))) return null;
        try
        {
            return WithChannels<Channel?>((channels, handles) =>
            {
                if (SelectChannel(channels) is not int index) return null;
                var channel = channels[index];
                if (requiredKey != null && channel.Key != requiredKey) return null;
                if (target is not float value) return channel;
                var handle = handles[index];
                var control = (ISessionControl2)handle;
                if (control.GetProcessId(out int pid) != 0 || pid != channel.Pid ||
                    !IsCloudMusic(pid) || control.GetState() == 2) return null;
                var mixer = (ISimpleVolume)handle;
                Guid context = Guid.Empty;
                mixer.SetMasterVolume(value, ref context);
                return channel with { Level = mixer.GetMasterVolume(), Muted = mixer.GetMute() };
            });
        }
        catch (Exception ex) when (ex is COMException or InvalidCastException or InvalidOperationException
            or ArgumentException or System.ComponentModel.Win32Exception or System.IO.IOException or UnauthorizedAccessException)
        {
            return null;
        }
    }

    private static bool IsCloudMusic(int pid)
    {
        if (pid <= 0) return false;
        try
        {
            using var process = Process.GetProcessById(pid);
            return process.ProcessName.Equals("cloudmusic", StringComparison.OrdinalIgnoreCase);
        }
        catch (Exception ex) when (ex is ArgumentException or InvalidOperationException
            or System.ComponentModel.Win32Exception) { return false; }
    }

    // 音频设备和会话可能随时更换。一次操作只使用本次枚举的数据，不跨线程缓存 COM 引用。
    private static T WithChannels<T>(Func<List<Channel>, List<object>, T> action, bool inspectAll = false)
    {
        lock (MixerGate)
        {
            var owned = new Stack<object>();
            TCom Own<TCom>(TCom item) where TCom : class { owned.Push(item); return item; }
            try
            {
                var endpoints = (IMMDeviceEnumerator)Own(new MMDeviceEnumerator());
                int hr = endpoints.GetDefaultAudioEndpoint(EDataFlowRender, ERoleConsole, out var ptr);
                Marshal.ThrowExceptionForHR(hr);
                IMMDevice device;
                try { device = (IMMDevice)Own(Marshal.GetObjectForIUnknown(ptr)); }
                finally { Marshal.Release(ptr); }
                var iid = typeof(ISessionManager2).GUID;
                Marshal.ThrowExceptionForHR(device.Activate(ref iid, CLSCTX_ALL, IntPtr.Zero, out var instance));
                var manager = (ISessionManager2)Own(instance!);
                var sessions = Own(manager.GetSessionEnumerator());
                int count = sessions.GetCount();
                var channels = new List<Channel>();
                var handles = new List<object>();
                for (int i = 0; i < count; i++)
                {
                    var handle = Own(sessions.GetSession(i));
                    var control = (ISessionControl2)handle;
                    int state = control.GetState();
                    if (state == 2) continue; // Expired
                    int result = control.GetProcessId(out int pid);
                    Marshal.ThrowExceptionForHR(result);
                    bool cloudMusic = result == 0 && IsCloudMusic(pid);
                    if (!inspectAll && !cloudMusic) continue;
                    var volume = (ISimpleVolume)handle;
                    // AUDCLNT_S_NO_SINGLE_PROCESS 只给创建者 PID。实测网易云还有这种
                    // 独立于音乐输出的共享会话，不得把它当成当前歌曲的音量。
                    channels.Add(new Channel(pid, cloudMusic, state == 1,
                        volume.GetMasterVolume(), volume.GetMute(), control.GetSessionInstanceIdentifier()));
                    handles.Add(handle);
                }
                return action(channels, handles);
            }
            finally
            {
                foreach (var item in owned) Marshal.ReleaseComObject(item);
            }
        }
    }

    // audiopolicy.h，按 COM vtable 顺序保留未调用的槽位。
    [ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface ISessionManager2
    {
        void GetAudioSessionControl();
        void GetSimpleAudioVolume();
        ISessionList GetSessionEnumerator();
    }

    [ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface ISessionList
    {
        int GetCount();
        [return: MarshalAs(UnmanagedType.IUnknown)] object GetSession(int index);
    }

    [ComImport, Guid("BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface ISessionControl2
    {
        int GetState();
        void GetDisplayName();
        void SetDisplayName();
        void GetIconPath();
        void SetIconPath();
        void GetGroupingParam();
        void SetGroupingParam();
        void RegisterAudioSessionNotification();
        void UnregisterAudioSessionNotification();
        void GetSessionIdentifier();
        [return: MarshalAs(UnmanagedType.LPWStr)] string GetSessionInstanceIdentifier();
        [PreserveSig] int GetProcessId(out int pid);
    }

    [ComImport, Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface ISimpleVolume
    {
        void SetMasterVolume(float level, ref Guid context);
        float GetMasterVolume();
        void SetMute([MarshalAs(UnmanagedType.Bool)] bool muted, ref Guid context);
        [return: MarshalAs(UnmanagedType.Bool)] bool GetMute();
    }
}
