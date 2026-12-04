[CmdletBinding()] param(
  [string]$Root='C:\AJN-ERP',
  [Parameter(Mandatory)][string]$RestoreReportPath,
  [Parameter(Mandatory)][string]$PreRestoreBackupPath
)
$ErrorActionPreference='Stop'; Set-StrictMode -Version Latest
Import-Module "$PSScriptRoot\modules\AjnPaths.psm1" -Force; Import-Module "$PSScriptRoot\modules\AjnSecurity.psm1" -Force
Assert-AjnAdministrator; $rootPath=Assert-AjnPath -Path $Root -Root 'C:\AJN-ERP'
$report=Get-Content -LiteralPath $RestoreReportPath -Raw | ConvertFrom-Json
if($report.ready -ne $true -or -not $report.candidateId -or -not $report.targetDatabase -or -not $report.isolatedStorageRoot){throw 'Restore report is not a verified ready candidate'}
$candidateStorage=Assert-AjnPath -Path $report.isolatedStorageRoot -Root "$rootPath\Data"
$node="$rootPath\App\node.exe"; $verifier="$rootPath\App\tools\scripts\local-server\verify-backup.mjs"
$verification=& $node $verifier ([IO.Path]::GetFullPath($PreRestoreBackupPath)); if($LASTEXITCODE -ne 0){throw 'Pre-restore backup verification failed'}
$verified=$verification | ConvertFrom-Json; if($verified.valid -ne $true){throw 'Pre-restore backup is not valid'}
$envPath="$rootPath\Config\ajn-server.env"; if(-not(Test-Path -LiteralPath $envPath)){throw 'Active environment file missing'}
$preparationId=[guid]::NewGuid().ToString(); $phrase="SWAP $($report.candidateId) $preparationId"
$prepared=[ordered]@{schemaVersion=1;preparationId=$preparationId;candidateId=$report.candidateId;targetDatabase=$report.targetDatabase;isolatedStorageRoot=$candidateStorage;preRestoreBackupId=$verified.manifest.backupId;environmentSha256=(Get-FileHash -LiteralPath $envPath -Algorithm SHA256).Hash;requiredConfirmation=$phrase;preparedAt=[DateTime]::UtcNow.ToString('o')}
$preparedPath="$rootPath\Config\prepared-swap.json"; $prepared|ConvertTo-Json -Depth 6|Set-Content -LiteralPath $preparedPath -Encoding UTF8
Set-AjnFileAcl -Path $preparedPath
Write-Output "Prepared candidate $($report.candidateId). Required confirmation: $phrase"
