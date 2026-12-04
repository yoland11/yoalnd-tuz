[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$PgBin,
  [Parameter(Mandatory)][string]$BundlePath,
  [ValidateSet('verify:strict', 'verify:critical', 'test:phase3-readiness', 'test:production-safety', 'test:workstation', 'test:local-product-catalog')]
  [string]$VerificationScript = 'verify:strict'
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$bin = (Resolve-Path -LiteralPath $PgBin).Path
$bundle = (Resolve-Path -LiteralPath $BundlePath).Path
$runId = [guid]::NewGuid().ToString('N')
$sandbox = Join-Path ([IO.Path]::GetTempPath()) "ajn-pg-test-$runId"
$cluster = Join-Path $sandbox 'cluster'
$uploads = Join-Path $sandbox 'uploads'
$archives = Join-Path $sandbox 'archives'
New-Item -ItemType Directory -Path $sandbox, $uploads, $archives | Out-Null
$credential = Join-Path $sandbox 'init.credential'
$sourceName = "ajn_source_test_$runId"
$targetName = "ajn_restore_test_$runId"
$pgUser = 'ajn_probe'
$password = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
$node = (Get-Command node.exe).Source
$pgctl = Join-Path $bin 'pg_ctl.exe'

function Invoke-Checked {
  param([string]$Exe, [string[]]$Arguments)
  & $Exe @Arguments
  if ($LASTEXITCODE -ne 0) { throw "$(Split-Path -Leaf $Exe) failed with exit code $LASTEXITCODE" }
}

$listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
$listener.Start()
$port = $listener.LocalEndpoint.Port
$listener.Stop()

# Explicitly keep libpq and AJN pointed at the cluster owned by this run.
$env:PGPASSWORD = $password
$env:PGSSLMODE = 'disable'
$env:PGCONNECT_TIMEOUT = '5'
$env:AJN_ENV = 'test'
$env:ALLOW_TEST_WRITES = 'true'
$connection = @('-h', '127.0.0.1', '-p', [string]$port, '-U', $pgUser)
$started = $false
try {
  [IO.File]::WriteAllText($credential, $password + [Environment]::NewLine)
  Invoke-Checked (Join-Path $bin 'initdb.exe') @('-D', $cluster, '-U', $pgUser, "--pwfile=$credential", '--auth=scram-sha-256', '--encoding=UTF8', '--locale=C')
  Remove-Item -LiteralPath $credential -Force
  $postgresModule = Join-Path $bundle 'local-server/windows/modules/AjnPostgres.psm1'
  Import-Module -Name $postgresModule -Force
  Set-AjnPostgresLoopback -DataDirectory $cluster -Port $port
  Invoke-Checked $pgctl @('start', '-D', $cluster, '-l', (Join-Path $sandbox 'postgres.log'), '-w', '-t', '20')
  $started = $true
  $psql = Join-Path $bin 'psql.exe'
  $reported = Invoke-Checked $psql ($connection + @('-X', '-Aqt', '-d', 'postgres', '-c', 'show data_directory'))
  if ([IO.Path]::GetFullPath([string]$reported) -ne $cluster) { throw 'Connected server does not own the temporary cluster' }
  Invoke-Checked (Join-Path $bin 'createdb.exe') ($connection + @($sourceName))
  Invoke-Checked (Join-Path $bin 'createdb.exe') ($connection + @($targetName))
  $sql = 'CREATE TABLE example_ledger (id int primary key, amount numeric(12,2) not null); INSERT INTO example_ledger VALUES (1, 41.25), (2, 12.75);'
  Invoke-Checked $psql ($connection + @('-X', '-v', 'ON_ERROR_STOP=1', '-d', $sourceName, '-c', $sql))
  $upload = Join-Path $uploads 'example.txt'
  [IO.File]::WriteAllText($upload, 'AJN isolated sample')

  $env:AJN_BACKUP_ROOT = $archives
  $env:AJN_STORAGE_ROOT = $uploads
  $env:AJN_PG_DUMP_PATH = Join-Path $bin 'pg_dump.exe'
  $env:AJN_APP_VERSION = (Get-Content -Raw -LiteralPath (Join-Path $bundle 'manifest.json') | ConvertFrom-Json).version
  $env:AJN_RUNTIME_MODE = 'local'
  $env:TEST_DATABASE_URL = "postgresql://${pgUser}:${password}@127.0.0.1:${port}/$sourceName"
  $env:DATABASE_URL = $env:TEST_DATABASE_URL
  $backup = Invoke-Checked $node @((Join-Path $bundle 'tools/scripts/local-server/backup.mjs'))
  $backupFolder = Join-Path $archives (($backup | ConvertFrom-Json).backupId)
  Invoke-Checked $node @((Join-Path $bundle 'tools/scripts/local-server/verify-backup.mjs'), $backupFolder) | Out-Null
  Invoke-Checked (Join-Path $bin 'pg_restore.exe') ($connection + @('--exit-on-error', '-d', $targetName, (Join-Path $backupFolder 'database.dump')))
  $summarySql = "SELECT count(*)::text || ':' || sum(amount)::text FROM example_ledger;"
  $summary = Invoke-Checked $psql ($connection + @('-X', '-Aqt', '-d', $targetName, '-c', $summarySql))
  if ($summary -ne '2:54.00') { throw 'Restored row count or total differs' }
  $copied = @(Get-ChildItem -LiteralPath $backupFolder -Recurse -File -Filter 'example.txt')
  if ($copied.Count -ne 1 -or (Get-FileHash -LiteralPath $copied[0].FullName).Hash -ne (Get-FileHash -LiteralPath $upload).Hash) {
    throw 'Backup attachment is missing or differs'
  }
  Write-Output 'PASS isolated PostgreSQL backup and restore: 2 rows, exact total 54.00, matching attachment.'

  Remove-Item Env:DATABASE_URL, Env:AJN_RUNTIME_MODE
  if ($VerificationScript -ne 'test:phase3-readiness') {
    $migrationDir = Join-Path $PSScriptRoot '../lib/db/migrations'
    $migrationArgs = foreach ($migration in (Get-ChildItem -LiteralPath $migrationDir -File -Filter '*.sql' | Where-Object Name -Match '^\d+' | Sort-Object Name)) {
      '-f'
      $migration.FullName
    }
    $migration = Start-Process -FilePath $psql -ArgumentList ($connection + @('-X', '-q', '-v', 'ON_ERROR_STOP=1', '-d', $sourceName) + $migrationArgs) `
      -RedirectStandardOutput (Join-Path $sandbox 'migration.out') -RedirectStandardError (Join-Path $sandbox 'migration.log') -PassThru -Wait -WindowStyle Hidden
    if ($migration.ExitCode -ne 0) {
      Get-Content -LiteralPath (Join-Path $sandbox 'migration.log') -Tail 20
      throw 'Could not initialize the disposable database for production-safety assertions'
    }
    Write-Output 'PASS AJN migrations initialized the dedicated source test database.'
  }
  if ($VerificationScript -eq 'test:workstation') {
    $runtimeRoot = Split-Path -Parent (Split-Path -Parent $bin)
    Invoke-Checked (Join-Path $runtimeRoot 'node.exe') @(
      (Join-Path $PSScriptRoot 'test-local-packaged-server.mjs'),
      $bundle,
      (Join-Path $runtimeRoot 'caddy.exe'),
      '--test-db'
    )
  } elseif ($VerificationScript -eq 'test:local-product-catalog') {
    Invoke-Checked $node @((Join-Path $PSScriptRoot 'test-local-product-catalog.mjs'), '--database')
  } else {
    Invoke-Checked (Get-Command pnpm.cmd).Source @('run', $VerificationScript)
  }
} finally {
  if ($started) { & $pgctl stop -D $cluster -m fast -w -t 20 }
  if (Test-Path -LiteralPath $credential) { Remove-Item -LiteralPath $credential -Force }
  Remove-Item Env:PGPASSWORD, Env:TEST_DATABASE_URL, Env:DATABASE_URL -ErrorAction SilentlyContinue
}
