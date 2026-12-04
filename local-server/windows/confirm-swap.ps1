[CmdletBinding()] param([string]$Root='C:\AJN-ERP',[Parameter(Mandatory)][string]$Confirmation)
$ErrorActionPreference='Stop'; Set-StrictMode -Version Latest
Import-Module "$PSScriptRoot\modules\AjnPaths.psm1" -Force; Import-Module "$PSScriptRoot\modules\AjnServices.psm1" -Force; Import-Module "$PSScriptRoot\modules\AjnSecurity.psm1" -Force
Assert-AjnAdministrator; $rootPath=Assert-AjnPath -Path $Root -Root 'C:\AJN-ERP'; $preparedPath="$rootPath\Config\prepared-swap.json"
if(-not(Test-Path -LiteralPath $preparedPath)){throw 'No prepared swap exists'};$prepared=Get-Content -LiteralPath $preparedPath -Raw|ConvertFrom-Json
if($Confirmation -cne $prepared.requiredConfirmation){throw 'Typed confirmation does not match the prepared candidate'}
$envPath="$rootPath\Config\ajn-server.env"; if((Get-FileHash -LiteralPath $envPath -Algorithm SHA256).Hash -ne $prepared.environmentSha256){throw 'Active configuration changed after preparation'}
$candidateStorage=Assert-AjnPath -Path $prepared.isolatedStorageRoot -Root "$rootPath\Data"; $rollback="$rootPath\Config\ajn-server.env.pre-swap-$($prepared.preparationId)"
Copy-Item -LiteralPath $envPath -Destination $rollback -ErrorAction Stop
$lines=Get-Content -LiteralPath $envPath; $databaseLine=$lines|Where-Object{$_ -match '^DATABASE_URL='}|Select-Object -First 1;if(-not $databaseLine){throw 'DATABASE_URL missing'}
$uri=[Uri]($databaseLine.Substring('DATABASE_URL='.Length));$builder=[UriBuilder]::new($uri);$builder.Path="/$($prepared.targetDatabase)"
$updated=$lines|ForEach-Object{if($_ -match '^DATABASE_URL='){"DATABASE_URL=$($builder.Uri.AbsoluteUri)"}elseif($_ -match '^AJN_STORAGE_ROOT='){"AJN_STORAGE_ROOT=$candidateStorage"}else{$_}}
$temporary="$envPath.$PID.tmp"
Stop-AjnService 'AJN-Caddy'; Stop-AjnService 'AJN-ERP'
try{
  $updated|Set-Content -LiteralPath $temporary -Encoding UTF8; Move-Item -LiteralPath $temporary -Destination $envPath -Force
  Start-AjnService 'AJN-ERP'; Start-AjnService 'AJN-Caddy'; Start-Sleep -Seconds 5
  $health=Invoke-WebRequest -Uri 'http://127.0.0.1:3000/' -UseBasicParsing -TimeoutSec 20
  if($health.StatusCode -lt 200 -or $health.StatusCode -ge 400){throw 'Post-swap health check failed'}
  Write-Output "Swap confirmed for candidate $($prepared.candidateId). Rollback configuration retained at $rollback"
}catch{
  Copy-Item -LiteralPath $rollback -Destination $envPath -Force
  Stop-AjnService 'AJN-Caddy'; Stop-AjnService 'AJN-ERP'; Start-AjnService 'AJN-ERP'; Start-AjnService 'AJN-Caddy'
  throw
}
