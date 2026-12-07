using System;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;

namespace Nmrc.Desktop.Platform;

/// <summary>
/// 全局媒体键注入。
/// </summary>
/// <remarks>
/// 第 0 阶段实测（doc/TESTING.md 0.10）确认：对网易云音乐 3.1.43，
/// 播放暂停、上一首、下一首均能通过 keybd_event 生效。
/// 注意：音量类按键作用于 Windows 系统主音量，而非播放器独立音量。
/// </remarks>
public static class MediaKeys
{
    private const uint KEYEVENTF_KEYUP = 0x0002;

    private const byte VK_MEDIA_NEXT_TRACK = 0xB0;
    private const byte VK_MEDIA_PREV_TRACK = 0xB1;
    private const byte VK_MEDIA_PLAY_PAUSE = 0xB3;
    private const byte VK_VOLUME_MUTE = 0xAD;
    private const byte VK_VOLUME_DOWN = 0xAE;
    private const byte VK_VOLUME_UP = 0xAF;

    [DllImport("user32.dll", SetLastError = true)]
    private static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);

    /// <summary>按下并释放一个媒体键。</summary>
    private static void Press(byte vk)
    {
        keybd_event(vk, 0, 0, UIntPtr.Zero);
        Thread.Sleep(30);
        keybd_event(vk, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
    }

    public static void PlayPause() => Press(VK_MEDIA_PLAY_PAUSE);
    public static void Next() => Press(VK_MEDIA_NEXT_TRACK);
    public static void Previous() => Press(VK_MEDIA_PREV_TRACK);

    /// <summary>
    /// 将系统主音量设置为指定值。
    /// 通过音量键步进无法精确到位，故改用 CoreAudio 直接设置（见 SystemVolume）。
    /// </summary>
    public static void VolumeUp() => Press(VK_VOLUME_UP);
    public static void VolumeDown() => Press(VK_VOLUME_DOWN);
    public static void ToggleMute() => Press(VK_VOLUME_MUTE);
}
