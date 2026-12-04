[CmdletBinding(SupportsShouldProcess)] param([string]$Root = 'C:\AJN-ERP', [switch]$PreserveData = $true)
$ErrorActionPreference='Stop'; Set-StrictMode -Version Latest
Import-Module "$PSScriptRoot\modules\AjnPaths.psm1" -Force; Import-Module "$PSScriptRoot\modules\AjnServices.psm1" -Force; Import-Module "$PSScriptRoot\modules\AjnSecurity.psm1" -Force
Assert-AjnAdministrator; $rootPath=Assert-AjnPath -Path $Root -Root 'C:\AJN-ERP'
Remove-AjnService -Name 'AJN-Caddy' -ServiceDirectory "$rootPath\App"; Remove-AjnService -Name 'AJN-ERP' -ServiceDirectory "$rootPath\App"; Stop-Service -Name 'AJN-PostgreSQL' -ErrorAction SilentlyContinue; if(Get-Service -Name 'AJN-PostgreSQL' -ErrorAction SilentlyContinue){& sc.exe delete 'AJN-PostgreSQL'|Out-Null}; Unregister-ScheduledTask -TaskName 'AJN ERP Daily Backup' -Confirm:$false -ErrorAction SilentlyContinue
Get-NetFirewallRule -DisplayName 'AJN ERP Local HTTPS' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
if (-not $PreserveData) { throw "Data deletion is intentionally unsupported. Preserve or archive $rootPath\Data manually after verified backups." }
Write-Output "AJN services removed. Data preserved at $rootPath\Data"
