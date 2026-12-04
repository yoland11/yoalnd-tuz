$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
Import-Module (Join-Path $PSScriptRoot '../local-server/windows/modules/AjnPostgres.psm1') -Force

$data = Join-Path ([IO.Path]::GetTempPath()) ('ajn-port-test-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $data | Out-Null
$config = Join-Path $data 'postgresql.conf'
$hba = Join-Path $data 'pg_hba.conf'
[IO.File]::WriteAllText($config, "#port = 5432`n")
[IO.File]::WriteAllText($hba, "# Local authentication`n")

Set-AjnPostgresLoopback -DataDirectory $data -Port 15432
$first = Get-Content -LiteralPath $config -Raw
if ($first -notmatch "(?m)^listen_addresses = '127\.0\.0\.1'\s*$" -or $first -notmatch '(?m)^port = 15432\s*$') {
  throw 'The isolated PostgreSQL cluster must bind to loopback on its chosen port'
}
Set-AjnPostgresLoopback -DataDirectory $data -Port 15432
if ((Get-Content -LiteralPath $config -Raw) -ne $first) { throw 'Reapplying the same port must be a no-op' }
$rejected = $false
try { Set-AjnPostgresLoopback -DataDirectory $data -Port 25432 } catch { $rejected = $true }
if (-not $rejected -or (Get-Content -LiteralPath $config -Raw) -ne $first) {
  throw 'Repair attempted to replace the managed PostgreSQL port'
}
Write-Output 'PASS PostgreSQL uses the dedicated loopback port and preserves the configured port during repair.'
