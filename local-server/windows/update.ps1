[CmdletBinding(SupportsShouldProcess)] param(
  [Parameter(Mandatory)][string]$BundlePath,
  [string]$Root = 'C:\AJN-ERP',
  [Parameter(Mandatory)][string]$PreUpdateBackupPath,
  [switch]$AllowDowngrade,
  [string]$HealthUrl = 'http://127.0.0.1:3000/api/healthz'
)
$ErrorActionPreference='Stop'; Set-StrictMode -Version Latest
Import-Module "$PSScriptRoot\modules\AjnPaths.psm1" -Force; Import-Module "$PSScriptRoot\modules\AjnServices.psm1" -Force; Import-Module "$PSScriptRoot\modules\AjnSecurity.psm1" -Force
Assert-AjnAdministrator; $rootPath=Assert-AjnPath -Path $Root -Root 'C:\AJN-ERP'; $bundle=[IO.Path]::GetFullPath($BundlePath)
$healthEndpoint = [uri]$HealthUrl
if ($healthEndpoint.Scheme -ne 'http' -or $healthEndpoint.Host -ne '127.0.0.1' -or $healthEndpoint.AbsolutePath -ne '/api/healthz') {
  throw 'Offline update health must use the loopback health endpoint'
}
$manifestPath=Join-Path $bundle 'manifest.json'; if(-not(Test-Path -LiteralPath $manifestPath)){throw 'Bundle manifest missing'}
$backupManifest=Join-Path $PreUpdateBackupPath 'manifest.json'; $backupMarker=Join-Path $PreUpdateBackupPath 'AJN_BACKUP_COMPLETE'
if(-not(Test-Path -LiteralPath $backupManifest) -or -not(Test-Path -LiteralPath $backupMarker)){throw 'A verified pre-update backup is required'}
$manifest=Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json; if($manifest.product -ne 'AJN-ERP-LOCAL'){throw 'Invalid bundle product'}
foreach($file in $manifest.files){$target=[IO.Path]::GetFullPath((Join-Path $bundle $file.path));if(-not $target.StartsWith($bundle+[IO.Path]::DirectorySeparatorChar)){throw 'Bundle path escape'};$hash=(Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash.ToLowerInvariant();if($hash -ne $file.sha256){throw "Checksum mismatch: $($file.path)"}}
$pointer = Join-Path $rootPath 'App\current.version'
$previous = if (Test-Path -LiteralPath $pointer) { (Get-Content -LiteralPath $pointer -Raw).Trim() } else { $null }
$versionPattern = '^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$'
if ($manifest.version -notmatch $versionPattern -or ($previous -and $previous -notmatch $versionPattern)) {
  throw 'Invalid AJN bundle or current version'
}
if (-not $AllowDowngrade -and $previous -and ([version]($manifest.version -split '[-+]', 2)[0] -lt [version]($previous -split '[-+]', 2)[0])) {
  throw 'Downgrade refused; use AllowDowngrade only after review'
}
$versionRoot=Assert-AjnPath -Path (Join-Path $rootPath "Versions\$($manifest.version)") -Root $rootPath
if(Test-Path -LiteralPath $versionRoot){throw 'Version already installed'}
if (-not $PSCmdlet.ShouldProcess($rootPath, "Install offline AJN version $($manifest.version)")) { return }
Copy-Item -LiteralPath $bundle -Destination $versionRoot -Recurse
Stop-AjnService 'AJN-Caddy'; Stop-AjnService 'AJN-ERP'
try{
  Set-Content -LiteralPath $pointer -Value $manifest.version -Encoding ASCII
  Start-AjnService 'AJN-ERP'; Start-AjnService 'AJN-Caddy'
  $healthy = $false
  for ($attempt = 0; $attempt -lt 12; $attempt++) {
    try {
      $health = Invoke-RestMethod -Uri $HealthUrl -Method Get -TimeoutSec 2 -MaximumRedirection 0
      if ($health.status -eq 'ok') { $healthy = $true; break }
    } catch {
      if ($attempt -eq 11) { throw }
    }
    Start-Sleep -Seconds 1
  }
  if (-not $healthy) { throw 'Health check failed' }
  Write-Output "AJN updated to $($manifest.version); previous binaries retained as $previous"
}catch{
  if ($previous) { Set-Content -LiteralPath $pointer -Value $previous -Encoding ASCII }
  elseif (Test-Path -LiteralPath $pointer) { Remove-Item -LiteralPath $pointer }
  Stop-AjnService 'AJN-Caddy'; Stop-AjnService 'AJN-ERP'; Start-AjnService 'AJN-ERP'; Start-AjnService 'AJN-Caddy'
  Write-Warning 'Binary rollback completed. Database data was not rolled back.'
  throw
}
