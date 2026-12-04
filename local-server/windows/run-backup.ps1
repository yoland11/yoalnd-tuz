[CmdletBinding()] param([string]$Root='C:\AJN-ERP')
$ErrorActionPreference='Stop'; Set-StrictMode -Version Latest
$envFile=Join-Path $Root 'Config\ajn-server.env'; if(-not(Test-Path -LiteralPath $envFile)){throw 'AJN environment file missing'}
foreach($line in Get-Content -LiteralPath $envFile){if($line -match '^\s*#' -or $line -notmatch '='){continue};$name,$value=$line.Split('=',2);[Environment]::SetEnvironmentVariable($name.Trim(),$value.Trim(),'Process')}
$node=Join-Path $Root 'App\node.exe'; $versionFile=Join-Path $Root 'App\current.version'; $runtimeRoot=Join-Path $Root 'App'
if(Test-Path -LiteralPath $versionFile){$version=(Get-Content -LiteralPath $versionFile -Raw).Trim();if($version -notmatch '^\d+\.\d+\.\d+'){throw 'Invalid current.version'};$runtimeRoot=Join-Path $Root "Versions\$version"}
$backup=Join-Path $runtimeRoot 'tools\scripts\local-server\backup.mjs'
if(-not(Test-Path -LiteralPath $node) -or -not(Test-Path -LiteralPath $backup)){throw 'AJN backup tool missing'}
Set-Location (Join-Path $runtimeRoot 'tools'); & $node $backup; exit $LASTEXITCODE
