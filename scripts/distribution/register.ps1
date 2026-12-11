param([switch]$Unregister,[switch]$CheckOnly)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$OutputEncoding = [Console]::OutputEncoding
. (Join-Path $PSScriptRoot 'client-registration.ps1')
$installRoot = $env:LOEFO_INSTALL_ROOT
if (-not $installRoot) { $installRoot = $env:TABORA_INSTALL_ROOT }
$loefoRoot = [IO.Path]::GetFullPath($installRoot)
$migrateFrom = $env:LOEFO_MIGRATE_FROM
if (-not $migrateFrom) { $migrateFrom = $env:TABORA_MIGRATE_FROM }
$extensionId = $env:LOEFO_PREFLIGHT_EXTENSION_ID
if (-not $extensionId) { $extensionId = $env:TABORA_PREFLIGHT_EXTENSION_ID }
$extensionChannel = $env:LOEFO_PREFLIGHT_EXTENSION_CHANNEL
if (-not $extensionChannel) { $extensionChannel = $env:TABORA_PREFLIGHT_EXTENSION_CHANNEL }
if ($CheckOnly) {
  if ($extensionId -notmatch '^[a-p]{32}$') { throw 'invalid_extension_id' }
  $loefoConfig = @{extensionId=$extensionId;installKind=$extensionChannel}
} else { $loefoConfig = Get-Content -LiteralPath (Join-Path $loefoRoot 'installation.json') -Raw -Encoding UTF8 | ConvertFrom-Json }
$loefoLauncher = Join-Path $loefoRoot 'loefo.exe'
$loefoManifest = Join-Path $loefoRoot 'native-host.json'
$loefoPreviousManifest = $null
if ($migrateFrom) { $loefoPreviousManifest = Join-Path ([IO.Path]::GetFullPath($migrateFrom)) 'dist\native-host\com.tabora.browser.json' }
$loefoBrowsers = @('Google\Chrome','Microsoft\Edge','Chromium')
foreach ($loefoBrowser in $loefoBrowsers) {
  $loefoKey = "HKCU:\Software\$loefoBrowser\NativeMessagingHosts\com.tabora.browser"
  if (Test-Path -LiteralPath $loefoKey) {
    $loefoExisting = (Get-Item -LiteralPath $loefoKey).GetValue('')
    if (-not $Unregister -and $loefoExisting -ne $loefoManifest -and (-not $loefoPreviousManifest -or $loefoExisting -ne $loefoPreviousManifest)) { throw 'native_registration_conflict: use explicit migration from the registered source checkout.' }
  }
}
$loefoClients = @()
foreach ($client in @('codex','claude')) {
  $cli = Get-Command $client -ErrorAction SilentlyContinue
  if (-not $cli) { continue }
  $found = $false
  foreach ($serverName in (Get-LoefoServerNames)) {
    $entry = Get-LoefoClientEntry $client $cli.Source $serverName
    if (-not $entry) { continue }
    $owned = Test-LoefoClientCommand $entry @($loefoLauncher, (Join-Path $loefoRoot 'tabora.exe')) 'mcp'
    $migrate = $false
    if (-not $owned -and $migrateFrom) {
      $sourceExecutable = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
      $migrate = Test-LoefoClientCommand $entry @('node', 'node.exe', $sourceExecutable.Source) (Join-Path $migrateFrom 'dist\host\mcp.js')
      if ($migrate) {
        if (-not $entry.CanReplace) { throw 'migration_client_settings_review_required: the existing registration requires manual migration to retain its settings.' }
        foreach ($setting in $entry.Environment.Keys) {
          if ($setting -notmatch '^(LOEFO|TABORA)_(STATE_DIR|FILE_ROOTS|FILE_ROOTS_B64|UPDATE_CHECK)$') { throw 'migration_environment_review_required' }
        }
      }
    }
    if ($owned -or $migrate) {
      $found = $true
      $loefoClients += @{Name=$client; Path=$cli.Source; Key=$entry.Key; Same=$owned; Migrate=$migrate; Original=$entry; Environment=$entry.Environment}
    } elseif ($serverName -eq 'loefo' -and -not $Unregister) {
      throw 'mcp_registration_conflict: the existing loefo registration belongs to another configuration.'
    }
  }
  if (-not $found -and -not $Unregister) {
    $loefoClients += @{Name=$client; Path=$cli.Source; Key='loefo'; Same=$false; Migrate=$false; Environment=@{}}
  }
}
if ($CheckOnly) { exit }
if ($Unregister) {
  foreach ($c in $loefoClients) {
    if ($c.Same) { Remove-LoefoClientEntry $c.Name $c.Path $c.Key }
  }
  foreach ($loefoBrowser in $loefoBrowsers) {
    $loefoKey = "HKCU:\Software\$loefoBrowser\NativeMessagingHosts\com.tabora.browser"
    if ((Test-Path -LiteralPath $loefoKey) -and (Get-Item -LiteralPath $loefoKey).GetValue('') -eq $loefoManifest) { Remove-Item -LiteralPath $loefoKey }
  }
  Write-Output 'Owned registrations removed. User data retained.'
  exit
}
$loefoOrigins = @("chrome-extension://$($loefoConfig.extensionId)/")
if ($loefoConfig.installKind -eq 'store') {
  $loefoIdentities = Get-Content -LiteralPath (Join-Path $loefoRoot "versions\$($loefoConfig.current)\extension-identities.json") -Raw -Encoding UTF8 | ConvertFrom-Json
  if ($loefoIdentities.schema -ne 1 -or $loefoIdentities.unpacked -ne $loefoConfig.extensionId -or $loefoIdentities.store -notmatch '^[a-p]{32}$') { throw 'invalid_extension_identities' }
  $loefoOrigins += "chrome-extension://$($loefoIdentities.store)/"
}
$loefoDefinition = @{name='com.tabora.browser';description='Loefo Browser';path=$loefoLauncher;type='stdio';allowed_origins=$loefoOrigins}
[IO.File]::WriteAllText($loefoManifest, ($loefoDefinition | ConvertTo-Json), [Text.UTF8Encoding]::new($false))
foreach ($loefoBrowser in $loefoBrowsers) {
  $loefoKey = "HKCU:\Software\$loefoBrowser\NativeMessagingHosts\com.tabora.browser"
  New-Item -Path $loefoKey -Force | Out-Null
  Set-Item -LiteralPath $loefoKey -Value $loefoManifest
}
foreach ($c in $loefoClients) {
  if ($c.Same) { continue }
  if ($c.Migrate) { Remove-LoefoClientEntry $c.Name $c.Path $c.Key }
  try {
    Add-LoefoClientEntry $c.Name $c.Path $c.Key $loefoLauncher @('mcp') $c.Environment
  } catch {
    if ($c.Migrate) {
      Add-LoefoClientEntry $c.Name $c.Path $c.Key $c.Original.Command $c.Original.Arguments $c.Environment
    }
    throw
  }
}
Write-Output 'Loefo Browser registrations installed. Reconnect MCP and install the selected extension channel in the intended browser profile.'
