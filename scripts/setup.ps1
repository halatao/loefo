[CmdletBinding()]
param(
  [ValidateSet('auto','codex','claude','both','none')][string]$Client = 'auto',
  [switch]$Managed,
  [ValidatePattern('^[a-z0-9][a-z0-9-]{0,47}$')][string]$Profile = 'default',
  [string[]]$AllowOrigin = @(),
  [string[]]$FileRoot = @(),
  [switch]$Headless,
  [switch]$NoReporting
)
$ErrorActionPreference = 'Stop'
$loefoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
. (Join-Path $PSScriptRoot 'distribution\client-registration.ps1')
$loefoState = $env:LOEFO_STATE_DIR
if (-not $loefoState) { $loefoState = $env:TABORA_STATE_DIR }
if ($env:OS -ne 'Windows_NT') { throw 'This release supports Windows only.' }
$loefoNode = (Get-Command node -ErrorAction Stop).Source
$loefoMajor = & $loefoNode -p 'parseInt(process.versions.node)'
if ($LASTEXITCODE -ne 0 -or [int]$loefoMajor -lt 22) { throw 'Install Node.js 22 or newer, then retry.' }
$loefoNpm = (Get-Command npm.cmd -ErrorAction Stop).Source
$loefoOldFileRoots = $env:LOEFO_FILE_ROOTS
if (-not $env:LOEFO_FILE_ROOTS) { $env:LOEFO_FILE_ROOTS = $env:TABORA_FILE_ROOTS }
if ($FileRoot.Count) {
  $loefoFileRoots = @($FileRoot | ForEach-Object { $loefoResolved = Resolve-Path -LiteralPath $_ -ErrorAction Stop; if (-not (Test-Path -LiteralPath $loefoResolved.Path -PathType Container)) { throw 'FileRoot must be an existing directory.' }; $loefoResolved.Path })
  $env:LOEFO_FILE_ROOTS = ConvertTo-Json -InputObject $loefoFileRoots -Compress
}
$loefoEncodedFileRoots = if ($env:LOEFO_FILE_ROOTS) { [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($env:LOEFO_FILE_ROOTS)) } else { $null }
Push-Location -LiteralPath $loefoRoot
try {
  & $loefoNpm ci --no-fund
  if ($LASTEXITCODE -ne 0) { throw 'npm ci failed.' }
  & $loefoNpm run build
  if ($LASTEXITCODE -ne 0) { throw 'Build failed.' }
  & (Join-Path $PSScriptRoot 'install-host.ps1') -NoReporting:$NoReporting
  $loefoMain = Join-Path $loefoRoot 'dist\host\mcp.js'
  foreach ($loefoClient in @('codex','claude')) {
    if ($Client -eq 'none' -or ($Client -notin @('auto','both') -and $Client -ne $loefoClient)) { continue }
    $loefoCli = Get-Command $loefoClient -ErrorAction SilentlyContinue
    if (-not $loefoCli) {
      if ($Client -ne 'auto') { throw "$loefoClient CLI is not on PATH. Install it or use -Client none and mcp.config.json." }
      Write-Output "$loefoClient CLI not found; skipping registration."
      continue
    }
    $registered = $false
    foreach ($serverName in (Get-LoefoServerNames)) {
      $entry = Get-LoefoClientEntry $loefoClient $loefoCli.Source $serverName
      if (-not $entry) { continue }
      if (-not (Test-LoefoClientCommand $entry @($loefoNode) $loefoMain)) {
        if ($serverName -eq 'loefo') { throw "The $loefoClient server '$serverName' belongs to another configuration." }
        continue
      }
      $oldState = $entry.Environment.LOEFO_STATE_DIR
      if (-not $oldState) { $oldState = $entry.Environment.TABORA_STATE_DIR }
      $roots = $entry.Environment.LOEFO_FILE_ROOTS_B64
      if (-not $roots) { $roots = $entry.Environment.TABORA_FILE_ROOTS_B64 }
      $rawRoots = $entry.Environment.LOEFO_FILE_ROOTS
      if (-not $rawRoots) { $rawRoots = $entry.Environment.TABORA_FILE_ROOTS }
      if (($loefoState -and $oldState -ne $loefoState) -or ($loefoEncodedFileRoots -and $roots -ne $loefoEncodedFileRoots -and $rawRoots -ne $env:LOEFO_FILE_ROOTS)) {
        throw "$loefoClient server '$serverName' has different explicit access settings. Review those settings before replacing them."
      }
      $registered = $true
      Write-Output "$loefoClient MCP already registered as '$serverName'."
    }
    if ($registered) { continue }
    $settings = @{}
    if ($loefoState) { $settings.LOEFO_STATE_DIR = $loefoState }
    if ($loefoEncodedFileRoots) { $settings.LOEFO_FILE_ROOTS_B64 = $loefoEncodedFileRoots }
    Add-LoefoClientEntry $loefoClient $loefoCli.Source 'loefo' $loefoNode @($loefoMain) $settings
  }
  if ($Managed) {
    & $loefoNode (Join-Path $loefoRoot 'node_modules\playwright\cli.js') install chromium
    if ($LASTEXITCODE -ne 0) { throw 'Chromium installation failed.' }
    $loefoBrowserArgs = @((Join-Path $PSScriptRoot 'browser.mjs'),'start','--profile',$Profile)
    foreach ($loefoOrigin in $AllowOrigin) { $loefoBrowserArgs += @('--allow-origin',$loefoOrigin) }
    if ($Headless) { $loefoBrowserArgs += '--headless' }
    & $loefoNode @loefoBrowserArgs
    if ($LASTEXITCODE -ne 0) { throw 'Managed browser startup failed.' }
  } elseif ($AllowOrigin.Count -or $Headless) { throw '-AllowOrigin and -Headless require -Managed.' }
  $loefoDoctorArgs = @((Join-Path $PSScriptRoot 'doctor.mjs'))
  if ($Managed) { $loefoDoctorArgs += '--require-profile' }
  & $loefoNode @loefoDoctorArgs
  if ($LASTEXITCODE -ne 0) { throw 'Health check failed.' }
  Write-Output 'Loefo Browser is ready. Restart your MCP client to discover the server. See README.md for usage.'
} finally { Pop-Location; $env:LOEFO_FILE_ROOTS = $loefoOldFileRoots }
