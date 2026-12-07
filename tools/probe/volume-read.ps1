# Read system master volume (read-only). Verifies whether volume key injection works.
# C# implementation: AudioVolume.cs in the same directory.
$csPath = 'H:\Network-Music-Remote-Control\tools\probe\AudioVolume.cs'
$cs = Get-Content -Path $csPath -Raw -Encoding UTF8
Add-Type -TypeDefinition $cs -ErrorAction Stop

Write-Output "VOLUME=$([AudioVolume]::GetLevelPercent())"
Write-Output "MUTE=$([AudioVolume]::GetMute())"
