$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$OutputEncoding = [Console]::OutputEncoding
. (Join-Path $PSScriptRoot '..\physical-directory.ps1')
$directory = if ($env:LOEFO_PHYSICAL_INPUT) { $env:LOEFO_PHYSICAL_INPUT } else { $env:TABORA_PHYSICAL_INPUT }
Resolve-LoefoPhysicalDirectory $directory
