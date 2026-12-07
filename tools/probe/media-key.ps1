# Send a global media key (Play/Pause, Next, Previous, VolumeUp/Down, Mute)
# via keybd_event. Used during stage 0 verification to drive the target player.
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File .\media-key.ps1 -Key PlayPause

param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('PlayPause', 'Next', 'Previous', 'Stop', 'VolumeUp', 'VolumeDown', 'Mute')]
    [string]$Key,

    [int]$Repeat = 1
)

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class MediaKeys {
    [DllImport("user32.dll", SetLastError = true)]
    private static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);

    private const uint KEYEVENTF_KEYUP = 0x0002;

    public const byte VK_MEDIA_NEXT_TRACK = 0xB0;
    public const byte VK_MEDIA_PREV_TRACK = 0xB1;
    public const byte VK_MEDIA_STOP       = 0xB2;
    public const byte VK_MEDIA_PLAY_PAUSE = 0xB3;
    public const byte VK_VOLUME_MUTE      = 0xAD;
    public const byte VK_VOLUME_DOWN      = 0xAE;
    public const byte VK_VOLUME_UP        = 0xAF;

    public static void Press(byte vk) {
        keybd_event(vk, 0, 0, UIntPtr.Zero);
        System.Threading.Thread.Sleep(30);
        keybd_event(vk, 0, KEYEVENTF_KEYUP, UIntPtr.Zero);
    }
}
'@

$map = @{
    'PlayPause' = [MediaKeys]::VK_MEDIA_PLAY_PAUSE
    'Next'      = [MediaKeys]::VK_MEDIA_NEXT_TRACK
    'Previous'  = [MediaKeys]::VK_MEDIA_PREV_TRACK
    'Stop'      = [MediaKeys]::VK_MEDIA_STOP
    'VolumeUp'  = [MediaKeys]::VK_VOLUME_UP
    'VolumeDown'= [MediaKeys]::VK_VOLUME_DOWN
    'Mute'      = [MediaKeys]::VK_VOLUME_MUTE
}

$vk = $map[$Key]
for ($i = 0; $i -lt $Repeat; $i++) {
    [MediaKeys]::Press($vk)
    if ($i -lt $Repeat - 1) { Start-Sleep -Milliseconds 120 }
}

Write-Output "SENT_KEY=$Key REPEAT=$Repeat"
