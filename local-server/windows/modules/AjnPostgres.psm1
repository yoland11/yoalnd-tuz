Set-StrictMode -Version Latest

function Set-AjnPostgresLoopback {
  [CmdletBinding()]
  param([Parameter(Mandatory)][string]$DataDirectory, [ValidateRange(1024, 65535)][int]$Port = 5432)
  $config = Join-Path $DataDirectory 'postgresql.conf'
  $hba = Join-Path $DataDirectory 'pg_hba.conf'
  if (-not (Test-Path -LiteralPath $config) -or -not (Test-Path -LiteralPath $hba)) { throw 'PostgreSQL data directory is not initialized.' }
  $configText=Get-Content -LiteralPath $config -Raw
  if ($configText -match '# AJN-LOCAL-LOOPBACK') {
    $declaredPorts = [regex]::Matches($configText, '(?m)^\s*port\s*=\s*(\d+)\s*(?:#.*)?$')
    $configuredPort = if ($declaredPorts.Count) { [int]$declaredPorts[$declaredPorts.Count - 1].Groups[1].Value } else { 5432 }
    if ($configuredPort -ne $Port) { throw "The existing AJN PostgreSQL cluster uses port $configuredPort. Repair must preserve that port." }
  } else {
    Add-Content -LiteralPath $config -Value "`n# AJN-LOCAL-LOOPBACK`nlisten_addresses = '127.0.0.1'`nport = $Port`n"
  }
  $hbaText=Get-Content -LiteralPath $hba -Raw
  if($hbaText -notmatch '# AJN-LOCAL-LOOPBACK'){Add-Content -LiteralPath $hba -Value "`n# AJN-LOCAL-LOOPBACK`nhost all all 127.0.0.1/32 scram-sha-256`n"}
}

function Initialize-AjnPostgres {
  param(
    [Parameter(Mandatory)][string]$BinDirectory,
    [Parameter(Mandatory)][string]$DataDirectory,
    [Parameter(Mandatory)][string]$PasswordFile,
    [string]$ServiceName='AJN-PostgreSQL',
    [string]$DatabaseUser='ajn_local',
    [ValidateRange(1024, 65535)][int]$Port = 5432
  )
  $initdb=Join-Path $BinDirectory 'initdb.exe'; $pgctl=Join-Path $BinDirectory 'pg_ctl.exe'
  if(-not(Test-Path -LiteralPath $initdb) -or -not(Test-Path -LiteralPath $pgctl)){throw 'Offline PostgreSQL binaries are missing'}
  $existingService = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
  if (-not $existingService -and (Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue)) {
    throw "PostgreSQL port $Port is already occupied. Choose a dedicated port for AJN."
  }
  if(-not(Test-Path -LiteralPath (Join-Path $DataDirectory 'PG_VERSION'))){
    if(-not(Test-Path -LiteralPath $PasswordFile)){throw 'PostgreSQL bootstrap password file is required for first initialization'}
    New-Item -ItemType Directory -Path $DataDirectory -Force|Out-Null
    & $initdb -D $DataDirectory -U $DatabaseUser "--pwfile=$PasswordFile" '--auth=scram-sha-256' '--encoding=UTF8' '--locale=C'
    if($LASTEXITCODE -ne 0){throw 'PostgreSQL initialization failed'}
    Clear-Content -LiteralPath $PasswordFile; Remove-Item -LiteralPath $PasswordFile -Force
  }
  Set-AjnPostgresLoopback -DataDirectory $DataDirectory -Port $Port
  if(-not $existingService){
    & $pgctl register -N $ServiceName -D $DataDirectory -S auto
    if($LASTEXITCODE -ne 0){throw 'PostgreSQL service registration failed'}
  }
  & sc.exe failure $ServiceName reset= 86400 actions= restart/5000/restart/15000/restart/60000|Out-Null
  Start-Service -Name $ServiceName
}

function Test-AjnPostgres { param([string]$PgIsReadyPath, [int]$Port = 5432) & $PgIsReadyPath -h 127.0.0.1 -p $Port -q; return $LASTEXITCODE -eq 0 }
Export-ModuleMember -Function Set-AjnPostgresLoopback, Initialize-AjnPostgres, Test-AjnPostgres
