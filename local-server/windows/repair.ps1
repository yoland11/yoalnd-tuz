[CmdletBinding()] param([string]$Root = 'C:\AJN-ERP', [string]$HostName='ajn.local', [int]$HttpsPort=443, [string]$PostgresUser='ajn_local', [ValidateRange(1024, 65535)][int]$PostgresPort=5432, [switch]$LoopbackOnly)
$ErrorActionPreference='Stop'; Set-StrictMode -Version Latest
& "$PSScriptRoot\install.ps1" -Root $Root -HostName $HostName -HttpsPort $HttpsPort -PostgresUser $PostgresUser -PostgresPort $PostgresPort -LoopbackOnly:$LoopbackOnly
Write-Output 'AJN repair completed without modifying business data.'
