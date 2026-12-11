param([switch]$FindDefault)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$OutputEncoding = [Console]::OutputEncoding
. (Join-Path $PSScriptRoot '..\physical-directory.ps1')
$canonical = Join-Path $env:LOCALAPPDATA 'Programs\Loefo'
$legacy = Join-Path $env:LOCALAPPDATA 'Programs\TaboraBrowser'
if ($FindDefault) { $requested = @($canonical, $legacy) }
else {
  $requestedRoot = $env:LOEFO_REQUESTED_INSTALL_ROOT
  if (-not $requestedRoot) { $requestedRoot = $env:TABORA_REQUESTED_INSTALL_ROOT }
  $requested = @([IO.Path]::GetFullPath($requestedRoot).TrimEnd('\'))
}
$loefoCandidates = @()
foreach ($loefoBrowser in @('Google\Chrome','Microsoft\Edge','Chromium')) {
  $loefoKey = "HKCU:\Software\$loefoBrowser\NativeMessagingHosts\com.tabora.browser"
  if (-not (Test-Path -LiteralPath $loefoKey)) { continue }
  $loefoManifest = (Get-Item -LiteralPath $loefoKey).GetValue('')
  if ([IO.Path]::GetFileName($loefoManifest) -ne 'native-host.json') { continue }
  $loefoDirectory = [IO.Path]::GetDirectoryName($loefoManifest)
  $loefoConfiguration = Join-Path $loefoDirectory 'installation.json'
  if (-not (Test-Path -LiteralPath $loefoConfiguration)) { continue }
  $loefoInstalled = Get-Content -LiteralPath $loefoConfiguration -Raw -Encoding UTF8 | ConvertFrom-Json
  if ($loefoInstalled.schema -eq 1 -and $loefoInstalled.product -in @('loefo','tabora-browser') -and $loefoInstalled.requestedInstallRoot -and [IO.Path]::GetFullPath($loefoInstalled.requestedInstallRoot).TrimEnd('\') -in $requested) {
    $loefoCandidates += $loefoDirectory
  }
}
if ($FindDefault) {
  foreach ($directory in $requested) {
    $metadata = Join-Path $directory 'installation.json'
    if (Test-Path -LiteralPath $metadata) {
      $config = Get-Content -LiteralPath $metadata -Raw -Encoding UTF8 | ConvertFrom-Json
      if ($config.schema -eq 1 -and $config.product -in @('loefo','tabora-browser')) { $loefoCandidates += (Resolve-LoefoPhysicalDirectory $directory) }
    }
  }
}
$loefoCandidates = @($loefoCandidates | Sort-Object -Unique)
if ($loefoCandidates.Count -gt 1) { throw 'installation_path_ambiguous' }
if ($loefoCandidates.Count -eq 1) { Resolve-LoefoPhysicalDirectory $loefoCandidates[0] }
elseif ($FindDefault) { $canonical }
else { Resolve-LoefoPhysicalDirectory $requested[0] }
