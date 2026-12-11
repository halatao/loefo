$ErrorActionPreference = 'Stop'
$directory = $env:LOEFO_PROCESS_DIRECTORY
if (-not $directory) { $directory = $env:TABORA_PROCESS_DIRECTORY }
$excludedPid = $env:LOEFO_PROCESS_EXCLUDE
if (-not $excludedPid) { $excludedPid = $env:TABORA_PROCESS_EXCLUDE }
$prefix = [IO.Path]::GetFullPath($directory).TrimEnd('\') + '\'
$inUse = @(Get-CimInstance Win32_Process | Where-Object {
  $_.ProcessId -ne [int]$excludedPid -and (
    ($_.ExecutablePath -and $_.ExecutablePath.StartsWith($prefix,[StringComparison]::OrdinalIgnoreCase)) -or
    ($_.CommandLine -and $_.CommandLine.IndexOf($prefix,[StringComparison]::OrdinalIgnoreCase) -ge 0)
  )
})
if ($inUse.Count) { 'busy' } else { 'idle' }
