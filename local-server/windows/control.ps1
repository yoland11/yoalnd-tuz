[CmdletBinding()] param([Parameter(Mandatory)][ValidateSet('start','stop','restart','status')][string]$Action,[string]$Root='C:\AJN-ERP')
$ErrorActionPreference='Stop'; Set-StrictMode -Version Latest
Import-Module "$PSScriptRoot\modules\AjnPaths.psm1" -Force; Import-Module "$PSScriptRoot\modules\AjnServices.psm1" -Force; Import-Module "$PSScriptRoot\modules\AjnSecurity.psm1" -Force
$rootPath=Assert-AjnPath -Path $Root -Root 'C:\AJN-ERP'; $names=@('AJN-PostgreSQL','AJN-ERP','AJN-Caddy')
if($Action -ne 'status'){Assert-AjnAdministrator}
switch($Action){
  'start' {foreach($name in $names){Start-AjnService $name}}
  'stop' {foreach($name in @('AJN-Caddy','AJN-ERP','AJN-PostgreSQL')){Stop-AjnService $name}}
  'restart' {foreach($name in @('AJN-Caddy','AJN-ERP','AJN-PostgreSQL')){Stop-AjnService $name};foreach($name in $names){Start-AjnService $name}}
}
[pscustomobject]@{ok=$true;action=$Action;root=$rootPath;services=(Get-AjnServiceStatus -Names $names)}|ConvertTo-Json -Depth 5 -Compress
