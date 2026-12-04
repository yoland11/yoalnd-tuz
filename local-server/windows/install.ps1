[CmdletBinding(SupportsShouldProcess)] param(
  [string]$Root = 'C:\AJN-ERP',
  [string]$HostName = 'ajn.local',
  [ValidateRange(1, 65535)][int]$HttpsPort = 443,
  [string]$PostgresUser = 'ajn_local',
  [ValidateRange(1024, 65535)][int]$PostgresPort = 5432,
  [switch]$LoopbackOnly
)
$ErrorActionPreference = 'Stop'; Set-StrictMode -Version Latest
$moduleRoot = Join-Path $PSScriptRoot 'modules'
Import-Module (Join-Path $moduleRoot 'AjnPaths.psm1') -Force
Import-Module (Join-Path $moduleRoot 'AjnServices.psm1') -Force
Import-Module (Join-Path $moduleRoot 'AjnSecurity.psm1') -Force
Import-Module (Join-Path $moduleRoot 'AjnCaddy.psm1') -Force
Import-Module (Join-Path $moduleRoot 'AjnPostgres.psm1') -Force
Assert-AjnAdministrator
$rootPath = Assert-AjnPath -Path $Root -Root 'C:\AJN-ERP'
$envPath = Join-Path $rootPath 'Config\ajn-server.env'
$databaseLine = @(Get-Content -LiteralPath $envPath | Where-Object { $_ -match '^\s*DATABASE_URL\s*=' })
if ($databaseLine.Count -ne 1) { throw 'Provide one DATABASE_URL in Config\ajn-server.env before installation.' }
$databaseEndpoint = $null
if (-not [uri]::TryCreate($databaseLine[0].Split('=', 2)[1].Trim(), [UriKind]::Absolute, [ref]$databaseEndpoint)) {
  throw 'DATABASE_URL must be an absolute PostgreSQL connection URL.'
}
$databasePort = if ($databaseEndpoint.Port -eq -1) { 5432 } else { $databaseEndpoint.Port }
if ($databaseEndpoint.Scheme -notin @('postgres', 'postgresql') -or $databaseEndpoint.Host -ne '127.0.0.1' -or $databasePort -ne $PostgresPort) {
  throw 'DATABASE_URL must use the configured AJN PostgreSQL port on 127.0.0.1.'
}
if (-not $PSCmdlet.ShouldProcess($rootPath, 'Configure the AJN Windows services')) { return }
$paths = Initialize-AjnPaths -Root $rootPath
Set-AjnDataAcl -Path $paths.Data
Set-AjnDataAcl -Path $paths.Config
if (-not $LoopbackOnly) { Set-AjnPrivateFirewall -HttpsPort $HttpsPort }
$caddyData = Join-Path $paths.Data 'Caddy'
New-AjnCaddyfile -Path "$($paths.Config)\Caddyfile" -HostName $HostName -HttpsPort $HttpsPort -CertificateDataDirectory $caddyData -LoopbackOnly:$LoopbackOnly
$pgBin=Assert-AjnPath -Path "$($paths.App)\PostgreSQL\bin" -Root $paths.Root
$pgData=Assert-AjnPath -Path "$($paths.Data)\PostgreSQL" -Root $paths.Root
$pgPassword=Assert-AjnPath -Path "$($paths.Config)\postgres-bootstrap-password.txt" -Root $paths.Root
Initialize-AjnPostgres -BinDirectory $pgBin -DataDirectory $pgData -PasswordFile $pgPassword -DatabaseUser $PostgresUser -Port $PostgresPort
$winsw = "$($paths.App)\WinSW.exe"; $powershell=(Get-Command powershell.exe).Source
$serverScript="$($paths.App)\local-server\windows\run-server.ps1"
if (-not (Test-Path -LiteralPath $serverScript)) { throw "Missing installed runner: $serverScript" }
if (-not (Test-Path -LiteralPath "$($paths.App)\caddy.exe")) { throw 'Missing Caddy executable.' }
Install-AjnService -Name 'AJN-ERP' -WinSwPath $winsw -Executable $powershell -Arguments "-NoProfile -ExecutionPolicy Bypass -File `"$serverScript`" -Root `"$($paths.Root)`"" -WorkingDirectory $paths.App -DisplayName 'AJN ERP Local Server'
Install-AjnService -Name 'AJN-Caddy' -WinSwPath $winsw -Executable "$($paths.App)\caddy.exe" -Arguments "run --config `"$($paths.Config)\Caddyfile`"" -WorkingDirectory $paths.App -DisplayName 'AJN ERP HTTPS Proxy'
Start-AjnService -Name 'AJN-ERP'; Start-AjnService -Name 'AJN-Caddy'
$caSource=Join-Path $caddyData 'pki\authorities\local\root.crt'
for($attempt=0;$attempt -lt 20 -and -not(Test-Path -LiteralPath $caSource);$attempt++){Start-Sleep -Seconds 1}
if(-not(Test-Path -LiteralPath $caSource)){throw 'Caddy local CA was not generated; certificate enrollment cannot continue'}
$fingerprint=Export-AjnLocalCa -Source $caSource -Destination "$($paths.Certificates)\AJN-Local-CA.crt"
$backupScript="$($paths.App)\local-server\windows\run-backup.ps1"
if (-not (Test-Path -LiteralPath $backupScript)) { throw "Missing backup runner: $backupScript" }
$taskAction = New-ScheduledTaskAction -Execute $powershell -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$backupScript`" -Root `"$($paths.Root)`""
$taskTrigger = New-ScheduledTaskTrigger -Daily -At 2am
Register-ScheduledTask -TaskName 'AJN ERP Daily Backup' -Action $taskAction -Trigger $taskTrigger -User 'SYSTEM' -RunLevel Highest -Force | Out-Null
$address = if ($HttpsPort -eq 443) { "https://$HostName" } else { "https://${HostName}:$HttpsPort" }
Write-Output "AJN local server installed. Open $address"
Write-Output "AJN Local CA SHA256 fingerprint: $fingerprint"
