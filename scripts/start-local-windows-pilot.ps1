[CmdletBinding()]
param([string]$ResumeReceiptPath)

$ErrorActionPreference = 'Stop'
$installer = Join-Path $PSScriptRoot 'install-local-windows-pilot.ps1'
$output = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../output')).Path
$receipt = Join-Path $output ('ajn-install-' + [guid]::NewGuid().ToString('N') + '.json')
$stage = Join-Path $output ('ajn-pg-stage-' + [guid]::NewGuid().ToString('N'))
$pgBin = Join-Path $output 'AJN-Windows-Runtime-1.0.2/PostgreSQL/bin'
if (-not (Test-Path -LiteralPath (Join-Path $pgBin 'initdb.exe'))) {
  throw 'The verified offline PostgreSQL binaries are missing.'
}
$pilotExists = Test-Path -LiteralPath 'C:\AJN-ERP'
if ($pilotExists -and -not $ResumeReceiptPath) { throw 'An AJN directory already exists. This launcher only resumes its own failed pilot installation.' }
if ($ResumeReceiptPath) { $ResumeReceiptPath = (Resolve-Path -LiteralPath $ResumeReceiptPath).Path }
$prior = if ($ResumeReceiptPath) { Get-Content -LiteralPath $ResumeReceiptPath -Raw | ConvertFrom-Json }
$reuseCluster = $prior -and ($prior.detail -eq 'WinSW service installation failed: AJN-ERP' -or $prior.phase -eq 'database')
if (-not $reuseCluster) {
New-Item -ItemType Directory -Path $stage | Out-Null
$tempPasswordFile = Join-Path $stage 'init.credential'
$pgPassword = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
try {
  # Initdb is run under the current Windows user. Its restricted subprocess
  # can access this private staging directory before the service ACL is applied.
  $ownerSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  & icacls.exe $stage /inheritance:r /grant:r "*${ownerSid}:(OI)(CI)F" '*S-1-5-18:(OI)(CI)F' | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'Unable to protect PostgreSQL staging files.' }
  [IO.File]::WriteAllText($tempPasswordFile, $pgPassword + [Environment]::NewLine)
  & (Join-Path $pgBin 'initdb.exe') -D (Join-Path $stage 'cluster') -U 'ajn_local' "--pwfile=$tempPasswordFile" '--auth=scram-sha-256' '--encoding=UTF8' '--locale=C'
  if ($LASTEXITCODE -ne 0) { throw 'PostgreSQL staging initialization failed.' }
  ConvertTo-SecureString $pgPassword -AsPlainText -Force | Export-Clixml -LiteralPath (Join-Path $stage 'bootstrap.xml')
} finally {
  if (Test-Path -LiteralPath $tempPasswordFile) { Remove-Item -LiteralPath $tempPasswordFile -Force }
}
}
$windowsPowerShell = (Get-Command powershell.exe).Source
$arguments = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ('"' + $installer + '"'),
  '-ReceiptPath', ('"' + $receipt + '"'))
if (-not $reuseCluster) { $arguments += @('-DatabaseStage', ('"' + $stage + '"')) }
if ($ResumeReceiptPath) { $arguments += @('-ResumeReceiptPath', ('"' + $ResumeReceiptPath + '"')) }

Write-Output "Installation receipt: $receipt"
try {
  $process = Start-Process -FilePath $windowsPowerShell -Verb RunAs -ArgumentList $arguments -PassThru -WindowStyle Hidden
} catch {
  throw 'Windows did not grant Administrator access. Launch again when the UAC prompt can be approved.'
}
$process.WaitForExit()
if (Test-Path -LiteralPath $receipt) { Get-Content -LiteralPath $receipt -Raw }
if ($process.ExitCode -ne 0) { exit $process.ExitCode }
if (-not (Test-Path -LiteralPath $receipt)) { throw 'The elevated installer did not return a receipt.' }
