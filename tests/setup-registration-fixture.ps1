param([Parameter(Mandatory=$true)] [string]$Directory)
$ErrorActionPreference = 'Stop'
$Directory = [IO.Path]::GetFullPath($Directory)
$root = Join-Path $Directory 'Install with spaces'
$env:LOEFO_INSTALL_ROOT = $root
$env:LOEFO_MIGRATE_FROM = ''
$env:TABORA_MIGRATE_FROM = ''
[IO.Directory]::CreateDirectory($root) | Out-Null
[IO.File]::WriteAllText((Join-Path $root 'installation.json'), '{"extensionId":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","installKind":"unpacked"}')
$register = Join-Path $PSScriptRoot '..\scripts\distribution\register.ps1'
# The fixture intercepts all registry writes; no installed user registration is inspected.
function Test-Path([string]$LiteralPath) {
  if ($LiteralPath.StartsWith('HKCU:')) { return $false }
  throw 'unexpected Test-Path'
}
function New-Item([string]$Path, [switch]$Force) {
  if (-not $Path.StartsWith('HKCU:')) { throw 'unexpected New-Item' }
}
function Set-Item([string]$LiteralPath, [string]$Value) {
  if (-not $LiteralPath.StartsWith('HKCU:')) { throw 'unexpected Set-Item' }
}
function Get-Command([string]$Name, [string]$ErrorAction, [string]$CommandType) {
  if ($Name -in @('codex','claude')) { return @{Source=(Join-Path $Directory "$Name.ps1")} }
  if ($Name -eq 'node') { return @{Source='C:\Tools\node.exe'} }
  throw "unexpected command $Name"
}
$mock = @'
$client = [IO.Path]::GetFileNameWithoutExtension($MyInvocation.MyCommand.Path)
if ($args[0] -ne 'mcp') { exit 1 }
$key = $args[2]
if ($args[1] -eq 'get') {
  $entry = $global:fixtureEntries["$client/$key"]
  if (-not $entry) { Write-Output "No MCP server named '$key' found."; exit 1 }
  if ($client -eq 'codex') {
    @{ name=$key; enabled=$true; transport=@{type='stdio'; command=$entry.Command; args=@($entry.Argument); env=$entry.Env} } | ConvertTo-Json -Depth 4
  } else {
    Write-Output "  Scope: $($entry.Scope)"
    Write-Output '  Type: stdio'
    Write-Output "  Command: $($entry.Command)"
    Write-Output "  Args: $($entry.Argument)"
  }
  exit 0
}
if ($args[1] -eq 'add') {
  $separator = [array]::IndexOf($args, '--')
  $key = $args[$separator-1]
  $settings = @{}
  for ($i=2; $i -lt $separator-1; $i++) {
    if ($args[$i] -eq '--env') {
      $pair = $args[$i+1] -split '=', 2
      $settings[$pair[0]] = $pair[1]
    }
  }
  $global:fixtureEntries["$client/$key"] = @{ Command=$args[$separator+1]; Argument=$args[$separator+2]; Env=$settings; Scope='User config (all projects)' }
} elseif ($args[1] -eq 'remove') {
  $global:fixtureEntries.Remove("$client/$key")
} else { throw 'unexpected fixture invocation' }
exit 0
'@
foreach ($client in @('codex','claude')) { [IO.File]::WriteAllText((Join-Path $Directory "$client.ps1"),$mock) }
$global:fixtureEntries = @{}
& $register
foreach ($client in @('codex','claude')) {
  if ($global:fixtureEntries["$client/loefo"].Command -ne (Join-Path $root 'loefo.exe')) { throw 'new registration missing' }
}
$global:fixtureEntries = @{}
foreach ($client in @('codex','claude')) {
  $global:fixtureEntries["$client/tabora-browser"] = @{ Command=(Join-Path $root 'tabora.exe'); Argument='mcp'; Env=@{TABORA_UPDATE_CHECK='0'}; Scope='User config (all projects)' }
}
& $register
if ($global:fixtureEntries.Count -ne 2 -or $global:fixtureEntries['codex/loefo'] -or $global:fixtureEntries['claude/loefo']) { throw 'duplicate legacy registration' }
if ($global:fixtureEntries['codex/tabora-browser'].Env.TABORA_UPDATE_CHECK -ne '0') { throw 'legacy settings changed' }
$global:fixtureEntries['claude/tabora-browser'].Scope = 'Local config'
& $register -Unregister
if ($global:fixtureEntries.Count -ne 1 -or -not $global:fixtureEntries['claude/tabora-browser']) { throw 'foreign registration removed' }
$global:fixtureEntries['claude/loefo'] = @{ Command='foreign.exe'; Argument='mcp'; Env=@{}; Scope='User config (all projects)' }
$failed = $false
try { & $register } catch { $failed = $_.Exception.Message -like 'mcp_registration_conflict*' }
if (-not $failed -or $global:fixtureEntries['codex/loefo']) { throw 'collision must fail before changing clients' }
$global:fixtureEntries = @{}
$env:LOEFO_MIGRATE_FROM = Join-Path $Directory 'source'
$global:fixtureEntries['codex/tabora-browser'] = @{ Command='C:\Tools\node.exe'; Argument=(Join-Path $env:LOEFO_MIGRATE_FROM 'dist\host\mcp.js'); Env=@{TABORA_FILE_ROOTS_B64='W10='} }
& $register
$upgraded = $global:fixtureEntries['codex/tabora-browser']
if ($upgraded.Command -ne (Join-Path $root 'loefo.exe') -or $upgraded.Env.TABORA_FILE_ROOTS_B64 -ne 'W10=' -or $global:fixtureEntries['codex/loefo']) { throw 'migration failed to keep explicit file roots or old key' }
