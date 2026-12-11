param([Parameter(Mandatory=$true)][string]$ProfilePath)
$ErrorActionPreference = 'Stop'
$loefoState = if ($env:LOEFO_STATE_DIR) { $env:LOEFO_STATE_DIR } elseif ($env:TABORA_STATE_DIR) { $env:TABORA_STATE_DIR } elseif (Test-Path -LiteralPath (Join-Path $env:LOCALAPPDATA 'TaboraBrowser')) { Join-Path $env:LOCALAPPDATA 'TaboraBrowser' } else { Join-Path $env:LOCALAPPDATA 'Loefo' }
$loefoManaged = [IO.Path]::GetFullPath((Join-Path $loefoState 'managed')) + [IO.Path]::DirectorySeparatorChar
$loefoProfile = [IO.Path]::GetFullPath($ProfilePath)
if (-not $loefoProfile.StartsWith($loefoManaged, [StringComparison]::OrdinalIgnoreCase) -or (Split-Path -Leaf $loefoProfile) -ne 'chromium') { throw 'Not a managed Loefo profile.' }
$loefoPattern = '--user-data-dir="?' + [Regex]::Escape($loefoProfile) + '(?=["\s]|$)'
$loefoProcesses = Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'chrome.exe' -and $_.CommandLine -match $loefoPattern -and $_.CommandLine -notmatch '--type=' }
foreach ($loefoProcess in $loefoProcesses) {
  & taskkill.exe /PID $loefoProcess.ProcessId /T /F | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'Could not close the managed Chromium process.' }
}
