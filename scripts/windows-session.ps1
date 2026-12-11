$ErrorActionPreference = 'Stop'
try {
  $loefoWhoami = Join-Path $env:SystemRoot 'System32\whoami.exe'
  $loefoLogon = (& $loefoWhoami /logonid | Out-String)
  if ($LASTEXITCODE -ne 0 -or $loefoLogon -notmatch 'S-1-5-5-\d+-\d+') { throw 'Logon identity unavailable' }
  $loefoSid = $Matches[0]
  $loefoBoot = (Get-CimInstance -ClassName Win32_OperatingSystem -Property LastBootUpTime).LastBootUpTime
  if ($null -eq $loefoBoot) { throw 'Boot identity unavailable' }
  [Console]::Out.Write((@{logonId=$loefoSid;bootId=$loefoBoot.ToUniversalTime().Ticks.ToString([Globalization.CultureInfo]::InvariantCulture)} | ConvertTo-Json -Compress))
} catch {
  [Console]::Error.Write('Windows session identity unavailable.')
  exit 1
}
