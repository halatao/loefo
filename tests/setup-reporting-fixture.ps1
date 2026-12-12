param([string]$Directory, [switch]$NoReporting)
$ErrorActionPreference = 'Stop'
$env:LOEFO_STATE_DIR = Join-Path $Directory 'state'
$registrations = [Collections.Generic.List[string]]::new()

# Simulate the registry in this child process. Only create real fixture directories.
function Test-Path([string]$LiteralPath) {
  if ($LiteralPath.StartsWith('HKCU:')) { return $false }
  return [IO.File]::Exists($LiteralPath) -or [IO.Directory]::Exists($LiteralPath)
}
function New-Item([string]$Path, [string]$ItemType, [switch]$Force) {
  if ($Path.StartsWith('HKCU:')) { return }
  if ($ItemType -ne 'Directory' -or -not $Path.StartsWith($Directory + '\')) { throw 'Unexpected fixture write.' }
  [IO.Directory]::CreateDirectory($Path) | Out-Null
}
function Set-Item([string]$LiteralPath, [string]$Value) {
  if (-not $LiteralPath.StartsWith('HKCU:') -or -not $Value.StartsWith($Directory + '\')) { throw 'Unexpected registry call.' }
  $registrations.Add($LiteralPath)
}
& (Join-Path $Directory 'scripts\install-host.ps1') -NoReporting:$NoReporting
if ($registrations.Count -ne 3) { throw 'Expected three simulated registrations.' }
