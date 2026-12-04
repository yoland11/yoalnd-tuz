[CmdletBinding()] param([string]$Root = 'C:\AJN-ERP')
$ErrorActionPreference='Stop'; Set-StrictMode -Version Latest
Import-Module "$PSScriptRoot\modules\AjnPaths.psm1" -Force; Import-Module "$PSScriptRoot\modules\AjnServices.psm1" -Force
$rootPath=Assert-AjnPath -Path $Root -Root 'C:\AJN-ERP'; $services=Get-AjnServiceStatus -Names @('AJN-ERP','AJN-Caddy','AJN-PostgreSQL')
[pscustomobject]@{ Root=$rootPath; Services=$services; DataPresent=(Test-Path -LiteralPath "$rootPath\Data"); LocalUrl='https://ajn.local' } | ConvertTo-Json -Depth 5
