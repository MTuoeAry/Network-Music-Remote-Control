# Stage 0 environment diagnostics: confirm the probe process runs in the
# interactive desktop session and list media-capable processes.
$ErrorActionPreference = 'Continue'

$lines = New-Object System.Collections.Generic.List[string]

$lines.Add("MY_PID=$PID")
$lines.Add("MY_SESSION=$((Get-Process -Id $PID).SessionId)")
$lines.Add("TOTAL_PROCESSES=$((Get-Process).Count)")

$lines.Add("--- MEDIA PROCESSES ---")
Get-Process -ErrorAction SilentlyContinue |
    Where-Object { $_.ProcessName -match 'cloudmusic|wmplayer|wmprph|msedge|chrome' } |
    ForEach-Object {
        $lines.Add("PROC=$($_.ProcessName) ID=$($_.Id) SESSION=$($_.SessionId) TITLE=[$($_.MainWindowTitle)]")
    }

$lines.Add("--- AUDIO ENDPOINTS ---")
try {
    $null = Get-CimInstance -ClassName Win32_SoundDevice -ErrorAction Stop
    Get-CimInstance -ClassName Win32_SoundDevice -ErrorAction SilentlyContinue |
        ForEach-Object { $lines.Add("SOUND=$($_.Name) STATUS=$($_.Status)") }
} catch {
    $lines.Add("SOUND_QUERY_ERROR=$($_.Exception.Message)")
}

$lines.Add("--- SMTC MANAGER SANITY ---")
try {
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
    $t = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType=WindowsRuntime]
    $m = Await ($t::RequestAsync()) $t
    $lines.Add("MANAGER_OK=True")
    $cur = $m.GetCurrentSession()
    $lines.Add("CURRENT_SESSION_NULL=$($null -eq $cur)")
    if ($null -ne $cur) {
        $lines.Add("CURRENT_APP=$($cur.SourceAppUserModelId)")
    }
} catch {
    $lines.Add("MANAGER_ERROR=$($_.Exception.Message)")
}

$lines | ForEach-Object { Write-Output $_ }
