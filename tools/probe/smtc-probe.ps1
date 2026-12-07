# SMTC read-only probe (stage 0 feasibility verification).
# Uses GetCurrentSession() to avoid enumerating the WinRT session list,
# which PowerShell cannot project as an enumerable collection.
# This script only READS state. It sends no control commands.

Add-Type -AssemblyName System.Runtime.WindowsRuntime

$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() |
    Where-Object {
        $_.Name -eq 'AsTask' -and
        $_.GetParameters().Count -eq 1 -and
        $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
    })[0]

function Await($WinRtTask, $ResultType) {
    $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
    $netTask = $asTask.Invoke($null, @($WinRtTask))
    $netTask.Wait(-1) | Out-Null
    return $netTask.Result
}

$smtcManagerType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType=WindowsRuntime]
$propsType       = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType=WindowsRuntime]

try {
    $manager = Await ($smtcManagerType::RequestAsync()) $smtcManagerType
} catch {
    Write-Output "RESULT=MANAGER_UNAVAILABLE"
    Write-Output "ERROR=$($_.Exception.Message)"
    exit 1
}

$session = $manager.GetCurrentSession()
if ($null -eq $session) {
    Write-Output "RESULT=NO_CURRENT_SESSION"
    exit 0
}

Write-Output "AppUserModelId=$($session.SourceAppUserModelId)"

$info = $session.GetPlaybackInfo()
Write-Output "PlaybackStatus=$($info.PlaybackStatus)"
Write-Output "PlaybackType=$($info.PlaybackType)"
Write-Output "IsShuffleActive=$($info.IsShuffleActive)"
Write-Output "AutoRepeatMode=$($info.AutoRepeatMode)"

$c = $info.Controls
Write-Output "CTL_IsPlayEnabled=$($c.IsPlayEnabled)"
Write-Output "CTL_IsPauseEnabled=$($c.IsPauseEnabled)"
Write-Output "CTL_IsNextEnabled=$($c.IsNextEnabled)"
Write-Output "CTL_IsPreviousEnabled=$($c.IsPreviousEnabled)"
Write-Output "CTL_IsShuffleEnabled=$($c.IsShuffleEnabled)"
Write-Output "CTL_IsRepeatEnabled=$($c.IsRepeatEnabled)"
Write-Output "CTL_IsPlaybackRateEnabled=$($c.IsPlaybackRateEnabled)"
Write-Output "CTL_IsPlaybackPositionEnabled=$($c.IsPlaybackPositionEnabled)"

try {
    $props = Await ($session.TryGetMediaPropertiesAsync()) $propsType
    Write-Output "META_Title=$($props.Title)"
    Write-Output "META_Artist=$($props.Artist)"
    Write-Output "META_AlbumTitle=$($props.AlbumTitle)"
    Write-Output "META_AlbumArtist=$($props.AlbumArtist)"
    Write-Output "META_TrackNumber=$($props.TrackNumber)"
    Write-Output "META_Genres=$($props.Genres -join '|')"
    Write-Output "META_HasThumbnail=$($null -ne $props.Thumbnail)"
} catch {
    Write-Output "META_ERROR=$($_.Exception.Message)"
}

try {
    $tl = $session.GetTimelineProperties()
    Write-Output "TL_StartTimeMs=$($tl.StartTime.TotalMilliseconds)"
    Write-Output "TL_EndTimeMs=$($tl.EndTime.TotalMilliseconds)"
    Write-Output "TL_PositionMs=$($tl.Position.TotalMilliseconds)"
    Write-Output "TL_MinSeekTimeMs=$($tl.MinSeekTime.TotalMilliseconds)"
    Write-Output "TL_MaxSeekTimeMs=$($tl.MaxSeekTime.TotalMilliseconds)"
} catch {
    Write-Output "TL_ERROR=$($_.Exception.Message)"
}

Write-Output "RESULT=OK"
