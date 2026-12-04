[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$ReceiptPath,
  [string]$DatabaseStage,
  [string]$ResumeReceiptPath
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$output = Join-Path $repo 'output'
$receipt = [IO.Path]::GetFullPath($ReceiptPath)
if ((Split-Path -Parent $receipt) -ne $output -or (Split-Path -Leaf $receipt) -notmatch '^ajn-install-[a-f0-9]{32}\.json$') {
  throw 'Invalid pilot installation receipt path.'
}

$root = 'C:\AJN-ERP'
$app = Join-Path $root 'App'
$config = Join-Path $root 'Config'
$data = Join-Path $root 'Data'
$serverArchive = Join-Path $output 'AJN-ERP-Local-1.0.4.zip'
$runtimeArchive = Join-Path $output 'AJN-Windows-Runtime-1.0.3.zip'
$services = @('AJN-ERP', 'AJN-Caddy', 'AJN-PostgreSQL')
$dbPort = 15432
$httpsPort = 18443
$url = "https://127.0.0.1:$httpsPort"
$database = 'ajn_workstation_test'
$pgUser = 'ajn_local'
$admin = 'ajn_pilot'
$startedHere = $false
$ownsRoot = $false
$baseEnvironment = $null
$phase = 'preflight'
$bootstrap = Join-Path $config 'postgres-bootstrap-password.txt'
$envFile = Join-Path $config 'ajn-server.env'
$credentialPath = Join-Path $output 'AJN-Pilot-Credential.xml'
$certExport = Join-Path $output 'AJN-Pilot-CA.crt'
$utf8 = New-Object System.Text.UTF8Encoding($false)

function Save-Receipt($state, $detail) {
  $record = [ordered]@{ state=$state; phase=$script:phase; detail=$detail; url=$url; root=$root }
  [IO.File]::WriteAllText($receipt, ($record | ConvertTo-Json -Compress), $utf8)
}

function Invoke-Checked([string]$exe, [string[]]$argv) {
  & $exe @argv
  if ($LASTEXITCODE -ne 0) { throw "$(Split-Path -Leaf $exe) exited with code $LASTEXITCODE" }
}

function Wait-AjnHttp {
  for ($attempt = 0; $attempt -lt 24; $attempt++) {
    try {
      $health = Invoke-RestMethod -Uri "$url/api/healthz" -TimeoutSec 3
      if ($health.status -eq 'ok') { return }
    } catch { if ($attempt -eq 23) { throw } }
    Start-Sleep -Seconds 1
  }
  throw 'AJN local health check did not become ready.'
}

try {
  Save-Receipt 'running' 'Checking Windows and offline archives.'
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  if (-not [Security.Principal.WindowsPrincipal]::new($identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Windows requires elevated Administrator privileges to register services.'
  }
  if ($DatabaseStage) {
  $stage = (Resolve-Path -LiteralPath $DatabaseStage).Path
  if ((Split-Path -Parent $stage) -ne $output -or (Split-Path -Leaf $stage) -notmatch '^ajn-pg-stage-[a-f0-9]{32}$') {
    throw 'Unexpected PostgreSQL staging path.'
  }
  $stageCluster = Join-Path $stage 'cluster'
  if ((Get-Item -LiteralPath $stage).Attributes -band [IO.FileAttributes]::ReparsePoint -or
      (Get-Item -LiteralPath $stageCluster).Attributes -band [IO.FileAttributes]::ReparsePoint -or
      (Get-Content -LiteralPath (Join-Path $stageCluster 'PG_VERSION') -Raw).Trim() -ne '16' -or
      (Test-Path -LiteralPath (Join-Path $stageCluster 'postmaster.pid'))) {
    throw 'The offline staging cluster is unexpected or already running.'
  }
  $stagePassword = Import-Clixml -LiteralPath (Join-Path $stage 'bootstrap.xml')
  $pgPassword = [PSCredential]::new('ajn_local', $stagePassword).GetNetworkCredential().Password
  if ($pgPassword -notmatch '^[0-9a-f]{64}$') { throw 'Invalid pilot PostgreSQL staging credential.' }
  }
  $resume = $false
  $reuseCluster = $false
  $retryDatabase = $false
  if (Test-Path -LiteralPath $root) {
    if (-not $ResumeReceiptPath) { throw 'C:\AJN-ERP already exists. The installer preserves existing directories.' }
    $priorPath = (Resolve-Path -LiteralPath $ResumeReceiptPath).Path
    if ((Split-Path -Parent $priorPath) -ne $output -or (Split-Path -Leaf $priorPath) -notmatch '^ajn-install-[a-f0-9]{32}\.json$') {
      throw 'Invalid earlier pilot receipt.'
    }
    $prior = Get-Content -LiteralPath $priorPath -Raw | ConvertFrom-Json
    $rootItem = Get-Item -LiteralPath $root
    $rootAge = ((Get-Item -LiteralPath $priorPath).LastWriteTimeUtc - $rootItem.CreationTimeUtc).Duration()
    $canResumeServices = $prior.phase -eq 'services' -and $prior.detail -in @('PostgreSQL initialization failed', 'WinSW service installation failed: AJN-ERP')
    $retryDatabase = $prior.phase -eq 'database' -and $prior.detail -like 'psql:*NOTICE:*'
    if ($prior.root -ne $root -or $prior.state -ne 'failed' -or (-not $canResumeServices -and -not $retryDatabase) -or $rootAge.TotalMinutes -gt 25) {
      throw 'The existing directory could not be tied to this failed pilot.'
    }
    foreach ($path in @($root, $app, $config, $data)) {
      if ((Get-Item -LiteralPath $path).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'The existing pilot contains a linked directory.' }
    }
    $oldConfig = Get-Content -LiteralPath $envFile -Raw
    if ($oldConfig -notmatch '(?m)^AJN_ENV=test\s*$' -or $oldConfig -notmatch '(?m)^DATABASE_URL=postgresql://ajn_local:[0-9a-f]{64}@127\.0\.0\.1:15432/ajn_workstation_test\s*$') {
      throw 'The existing AJN directory has no isolated pilot configuration.'
    }
    $resume = $true
    $reuseCluster = ($prior.detail -eq 'WinSW service installation failed: AJN-ERP') -or $retryDatabase
    if ($reuseCluster) {
      $null = $oldConfig -match '(?m)^DATABASE_URL=postgresql://ajn_local:([0-9a-f]{64})@127\.0\.0\.1:15432/ajn_workstation_test\s*$'
      $pgPassword = $Matches[1]
    }
    if ($retryDatabase) {
      $database = 'ajn_workstation_test_' + [guid]::NewGuid().ToString('N').Substring(0, 12)
    }
  }
  if (-not $reuseCluster -and -not $DatabaseStage) { throw 'The new PostgreSQL staging cluster is required.' }
  foreach ($installed in @(Get-Service -Name $services -ErrorAction SilentlyContinue)) {
    if (-not $reuseCluster -or $installed.Status -ne 'Stopped') { throw 'An unexpected active or existing AJN service was found.' }
    $registered = (Get-ItemProperty -LiteralPath "HKLM:\SYSTEM\CurrentControlSet\Services\$($installed.Name)").ImagePath
    $validCommand = switch ($installed.Name) {
      'AJN-ERP' { $registered.Trim('"') -eq "$app\AJN-ERP.exe" }
      'AJN-Caddy' { $retryDatabase -and $registered.Trim('"') -eq "$app\AJN-Caddy.exe" }
      'AJN-PostgreSQL' { $registered -like ('"' + $app + '\PostgreSQL\bin\pg_ctl.exe" runservice * -D "' + $data + '\PostgreSQL"*') }
      default { $false }
    }
    if (-not $validCommand) { throw 'The existing Windows service does not belong to this pilot.' }
  }
  $priorTask = Get-ScheduledTask -TaskName 'AJN ERP Daily Backup' -ErrorAction SilentlyContinue
  if ($priorTask) {
    $backupRunner = Join-Path $app 'local-server\windows\run-backup.ps1'
    if (-not $retryDatabase -or @($priorTask.Actions).Count -ne 1 -or
        $priorTask.Actions[0].Arguments -notlike ('*"' + $backupRunner + '"*')) {
      throw 'An unexpected AJN backup task was found.'
    }
  }
  if ((Test-Path -LiteralPath $credentialPath) -or (Test-Path -LiteralPath $certExport)) { throw 'Existing pilot credential or CA export was found.' }
  foreach ($port in @($dbPort, 3000, $httpsPort)) {
    if (Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue) { throw "Port $port is occupied." }
  }
  if ((Get-FileHash -LiteralPath $serverArchive -Algorithm SHA256).Hash -ne '0CB2F87C43A1C8C593FEAD8FDE6A337CFD442DF08EC68B85421A45FA784593D1' -or
      (Get-FileHash -LiteralPath $runtimeArchive -Algorithm SHA256).Hash -ne '82423222DEE996346C04DF068A0114CD89E959B1C62C36F516BDA65B1271D23C') {
    throw 'The offline archive checksum does not match the tested files.'
  }

  $phase = 'staging'
  Save-Receipt 'running' 'Staging files in a new, protected AJN directory.'
  if (-not $resume) {
    New-Item -ItemType Directory -Path $root | Out-Null
    $ownsRoot = $true
    Invoke-Checked 'icacls.exe' @($root, '/inheritance:r', '/grant:r', '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F') | Out-Null
    New-Item -ItemType Directory -Path $app, $config, $data | Out-Null
    $tar = (Get-Command tar.exe).Source
    Invoke-Checked $tar @('-xf', $runtimeArchive, '-C', $app)
    Invoke-Checked $tar @('-xf', $serverArchive, '-C', $app, '--strip-components', '1',
      'AJN-ERP-Local-1.0.4/app', 'AJN-ERP-Local-1.0.4/tools', 'AJN-ERP-Local-1.0.4/local-server')
  } else {
    $ownsRoot = $true
  }
  $cluster = Join-Path $data 'PostgreSQL'
  if ($reuseCluster) {
    if ((Get-Item -LiteralPath $cluster).Attributes -band [IO.FileAttributes]::ReparsePoint -or
        (Get-Content -LiteralPath (Join-Path $cluster 'PG_VERSION') -Raw).Trim() -ne '16' -or
        (Test-Path -LiteralPath (Join-Path $cluster 'postmaster.pid'))) {
      throw 'The previously initialized pilot cluster is unexpected or still active.'
    }
  } elseif (Test-Path -LiteralPath $cluster) {
    $clusterItem = Get-Item -LiteralPath $cluster
    if (-not $resume -or $clusterItem.FullName -ne 'C:\AJN-ERP\Data\PostgreSQL' -or
        ($clusterItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        (Test-Path -LiteralPath (Join-Path $cluster 'postmaster.pid'))) {
      throw 'The existing PostgreSQL directory requires manual review.'
    }
    Rename-Item -LiteralPath $cluster -NewName ('PostgreSQL.failed-' + [guid]::NewGuid().ToString('N'))
  }
  if (-not $reuseCluster) { Copy-Item -LiteralPath $stageCluster -Destination $cluster -Recurse }
  foreach ($asset in @('install.ps1','repair.ps1','modules/AjnCaddy.psm1','modules/AjnSecurity.psm1','modules/AjnServices.psm1')) {
    Copy-Item -LiteralPath (Join-Path $repo "local-server/windows/$asset") -Destination (Join-Path $app "local-server/windows/$asset") -Force
  }

  $adminPlain = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
  $authSecret = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
  $cronSecret = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
  $baseEnvironment = @(
    'AJN_RUNTIME_MODE=local', 'AJN_ENV=test', 'ALLOW_TEST_WRITES=true', 'AJN_STORAGE_PROVIDER=local',
    "APP_BASE_URL=$url", "AJN_DATA_ROOT=$data", "AJN_STORAGE_ROOT=$data\Storage",
    "AJN_BACKUP_ROOT=$data\Backups", "AJN_LOG_ROOT=$data\Logs", 'AJN_INTERNAL_HOST=127.0.0.1',
    'AJN_INTERNAL_PORT=3000', 'RATE_LIMIT_BACKEND=postgres', 'NEXT_TELEMETRY_DISABLED=1', 'AJN_APP_VERSION=1.0.4',
    "AUTH_SECRET=$authSecret", "CRON_SECRET=$cronSecret", "AJN_PG_DUMP_PATH=$app\PostgreSQL\bin\pg_dump.exe",
    "DATABASE_URL=postgresql://${pgUser}:${pgPassword}@127.0.0.1:${dbPort}/$database"
  )
  [IO.File]::WriteAllLines($envFile, [string[]]($baseEnvironment + @('ADMIN_BOOTSTRAP_ENABLED=true',"ADMIN_USERNAME=$admin","ADMIN_PASSWORD=$adminPlain")), $utf8)

  $phase = 'services'
  Save-Receipt 'running' 'Registering local-only AJN Windows services.'
  $startedHere = $true
  & (Join-Path $app 'local-server/windows/install.ps1') -Root $root -HostName '127.0.0.1' -HttpsPort $httpsPort -PostgresUser $pgUser -PostgresPort $dbPort -LoopbackOnly | Out-Null

  $phase = 'database'
  Save-Receipt 'running' 'Initializing the new local test database.'
  $env:AJN_ENV = 'test'
  $env:ALLOW_TEST_WRITES = 'true'
  $env:TEST_DATABASE_URL = "postgresql://${pgUser}:${pgPassword}@127.0.0.1:${dbPort}/$database"
  $env:PGPASSWORD = $pgPassword
  $env:PGSSLMODE = 'disable'
  $env:PGCONNECT_TIMEOUT = '5'
  $bin = Join-Path $app 'PostgreSQL/bin'
  $psql = Join-Path $bin 'psql.exe'
  $connection = @('-h','127.0.0.1','-p',[string]$dbPort,'-U',$pgUser,'-w')
  $actual = Invoke-Checked $psql ($connection + @('-d','postgres','-X','-Aqt','-c','show data_directory'))
  if ([IO.Path]::GetFullPath([string]$actual) -ne (Join-Path $data 'PostgreSQL')) { throw 'Refusing to initialize an unexpected PostgreSQL cluster.' }
  Invoke-Checked (Join-Path $bin 'createdb.exe') ($connection + @($database))
  $migrationArgs = foreach ($migration in (Get-ChildItem -LiteralPath (Join-Path $repo 'lib/db/migrations') -Filter '*.sql' -File | Where-Object Name -Match '^\d+' | Sort-Object Name)) {
    '-f'
    $migration.FullName
  }
  if ($migrationArgs.Count -lt 2) { throw 'No AJN test migrations were found.' }
  $migrationLog = Join-Path $data "Logs/$database-migrations.log"
  $psqlArgs = $connection + @('-X','-q','-v','ON_ERROR_STOP=1','-d',$database) + $migrationArgs
  $quotedArgs = $psqlArgs | ForEach-Object { '"' + $_ + '"' }
  $migrationProcess = Start-Process -FilePath $psql -ArgumentList $quotedArgs -RedirectStandardOutput "$migrationLog.out" -RedirectStandardError "$migrationLog.err" -PassThru -Wait -WindowStyle Hidden
  if ($migrationProcess.ExitCode -ne 0) { throw "AJN isolated migrations failed with PostgreSQL exit code $($migrationProcess.ExitCode)." }

  $phase = 'verification'
  Save-Receipt 'running' 'Checking HTTPS, administrator login and a scheduled backup.'
  $ca = Join-Path $root 'Certificates/AJN-Local-CA.crt'
  Import-Certificate -FilePath $ca -CertStoreLocation 'Cert:\CurrentUser\Root' | Out-Null
  Copy-Item -LiteralPath $ca -Destination $certExport
  Wait-AjnHttp
  $body = @{ username=$admin; password=$adminPlain } | ConvertTo-Json -Compress
  $login = Invoke-RestMethod -Uri "$url/api/admin/auth/login" -Method Post -ContentType 'application/json' -Headers @{Origin=$url} -Body $body -SessionVariable pilotSession -TimeoutSec 20
  if ($login.user.username -ne $admin) { throw 'The local administrator login check failed.' }
  Invoke-RestMethod -Uri "$url/api/admin/auth/logout" -Method Post -Headers @{Origin=$url} -WebSession $pilotSession -TimeoutSec 20 | Out-Null
  $credential = [PSCredential]::new($admin, (ConvertTo-SecureString $adminPlain -AsPlainText -Force))
  $credential | Export-Clixml -LiteralPath $credentialPath
  [IO.File]::WriteAllLines($envFile, [string[]]($baseEnvironment + 'ADMIN_BOOTSTRAP_ENABLED=false'), $utf8)
  Restart-Service -Name 'AJN-ERP'
  Wait-AjnHttp
  Start-ScheduledTask -TaskName 'AJN ERP Daily Backup'
  $verifiedBackup = $null
  for ($attempt = 0; $attempt -lt 45 -and -not $verifiedBackup; $attempt++) {
    $verifiedBackup = Get-ChildItem -LiteralPath (Join-Path $data 'Backups') -Recurse -Filter 'AJN_BACKUP_COMPLETE' -File | Select-Object -First 1
    if (-not $verifiedBackup) { Start-Sleep -Seconds 1 }
  }
  if (-not $verifiedBackup) { throw 'The scheduled test backup did not finish.' }
  $snapshot = @(Get-Service -Name $services)
  if (@($snapshot | Where-Object Status -ne 'Running').Count) { throw 'One or more AJN services stopped.' }
  $phase = 'installed'
  Save-Receipt 'ready' 'Three Windows services are running. Test login and scheduled backup succeeded.'
} catch {
  $failure = $_.Exception.Message
  if ($startedHere) {
    foreach ($name in $services) { Stop-Service -Name $name -ErrorAction SilentlyContinue }
  }
  if ($ownsRoot -and $baseEnvironment -and (Test-Path -LiteralPath $envFile)) {
    [IO.File]::WriteAllLines($envFile, [string[]]($baseEnvironment + 'ADMIN_BOOTSTRAP_ENABLED=false'), $utf8)
  }
  Save-Receipt 'failed' $failure
  throw
} finally {
  if ($ownsRoot -and (Test-Path -LiteralPath $bootstrap)) { Remove-Item -LiteralPath $bootstrap -Force }
  Remove-Item Env:PGPASSWORD, Env:TEST_DATABASE_URL -ErrorAction SilentlyContinue
}
