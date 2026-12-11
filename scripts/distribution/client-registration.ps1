# An existing server key can carry client-specific approvals; upgrades keep that key.
function Get-LoefoClientEntry {
  param([string]$Client, [string]$Cli, [string]$Name)
  $query = @('mcp', 'get', $Name)
  if ($Client -eq 'codex') { $query += '--json' }
  $ErrorActionPreference = 'Continue'
  $output = @(& $Cli @query 2>&1)
  $code = $LASTEXITCODE
  $ErrorActionPreference = 'Stop'
  if ($code -ne 0) {
    $missing = "No MCP server named ['\x22]$([regex]::Escape($Name))['\x22]"
    if (($output -join [Environment]::NewLine) -match $missing) { return $null }
    throw "Cannot inspect the $Client registration $Name. Check the client configuration and retry."
  }
  $lines = @($output | Where-Object { $_ -isnot [System.Management.Automation.ErrorRecord] })
  $entry = @{ Key = $Name; Command = $null; Arguments = @(); Environment = @{}; CanReplace = $false }
  if ($Client -eq 'codex') {
    $config = $lines -join [Environment]::NewLine | ConvertFrom-Json
    $t = $config.transport
    if ($t.type -ne 'stdio') { return $entry }
    $entry.Command = $t.command
    $entry.Arguments = @($t.args)
    foreach ($prop in $t.env.PSObject.Properties) { $entry.Environment[$prop.Name] = [string]$prop.Value }
    # The CLI cannot reproduce custom timeouts, disabled servers, or tool allowlists on replacement.
    $custom = @($config.PSObject.Properties | Where-Object {
      $_.Name -notin @('name','enabled','transport') -and $null -ne $_.Value
    })
    $transportCustom = @($t.PSObject.Properties | Where-Object {
      $_.Name -notin @('type','command','args','env','env_vars','cwd') -and $null -ne $_.Value
    })
    $entry.CanReplace = ($config.enabled -eq $true -and -not $t.cwd -and -not $t.env_vars -and -not $custom.Count -and -not $transportCustom.Count)
  } else {
    $scope = @($lines | Where-Object { $_ -match '^\s*Scope:\s*User config\b' })
    $cmd = @($lines | Where-Object { $_ -match '^\s*Command:\s*(.+?)\s*$' })
    $argv = @($lines | Where-Object { $_ -match '^\s*Args:\s*(.*?)\s*$' })
    $stdio = @($lines | Where-Object { $_ -match '^\s*Type:\s*stdio\s*$' })
    if ($scope.Count -ne 1 -or $cmd.Count -ne 1 -or $argv.Count -ne 1 -or $stdio.Count -ne 1) { return $entry }
    $entry.Command = ($cmd[0] -replace '^\s*Command:\s*', '').Trim().Trim('"')
    # Both supported launchers have exactly one argument, including a possible path with spaces.
    $entry.Arguments = @(($argv[0] -replace '^\s*Args:\s*', '').Trim().Trim('"'))
    $inEnvironment = $false
    foreach ($line in $lines) {
      if ($line -match '^\s*Environment:\s*$') { $inEnvironment = $true; continue }
      if ($inEnvironment -and $line -match '^\s{4,}([^=\s]+)=(.*)$') { $entry.Environment[$matches[1]] = $matches[2]; continue }
      $inEnvironment = $false
    }
    # Claude's human-readable get output cannot round-trip arbitrary configuration.
  }
  return $entry
}

function Test-LoefoClientCommand {
  param($Entry, [string[]]$Commands, [string]$Argument)
  return ($null -ne $Entry -and $Entry.Command -in $Commands -and $Entry.Arguments.Count -eq 1 -and $Entry.Arguments[0] -eq $Argument)
}

function Get-LoefoServerNames {
  # Only new registrations use the new key; the other is a compatibility name.
  return @('loefo', 'tabora-browser')
}

function Add-LoefoClientEntry {
  param([string]$Client, [string]$Cli, [string]$Key, [string]$Command, [string[]]$Arguments, [hashtable]$Environment)
  $add = @('mcp', 'add')
  if ($Client -eq 'claude') { $add += @('--scope','user') }
  foreach ($setting in $Environment.GetEnumerator()) { $add += @('--env', "$($setting.Key)=$($setting.Value)") }
  if ($Client -eq 'claude') { $add += @('--transport','stdio') }
  $add += @($Key,'--',$Command) + $Arguments
  & $Cli @add | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "$Client MCP registration failed." }
}

function Remove-LoefoClientEntry {
  param([string]$Client, [string]$Cli, [string]$Key)
  $remove = @('mcp','remove',$Key)
  if ($Client -eq 'claude') { $remove += @('--scope','user') }
  & $Cli @remove | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "$Client MCP removal failed." }
}
