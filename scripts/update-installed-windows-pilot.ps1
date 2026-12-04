[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$BundlePath,
  [Parameter(Mandatory)][string]$ReceiptPath,
  [ValidateSet('1.0.5', '1.0.6')][string]$Version = '1.0.5',
  [switch]$VerifyCatalogSchedule
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$output = Join-Path $repo 'output'
$receipt = [IO.Path]::GetFullPath($ReceiptPath)
if ((Split-Path -Parent $receipt) -ne $output -or (Split-Path -Leaf $receipt) -notmatch '^ajn-update-[a-f0-9]{32}\.json$') {
  throw 'Invalid local update receipt path.'
}

$root = 'C:\AJN-ERP'
$phase = 'preflight'
$catalogSchedule = $null
function Save-Receipt($state, $detail) {
  [IO.File]::WriteAllText($receipt, (@{ state=$state; phase=$script:phase; detail=$detail; catalogSchedule=$script:catalogSchedule } | ConvertTo-Json -Compress))
}

try {
  Save-Receipt 'running' 'Checking the local test instance and update package.'
  $principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
  if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Windows Administrator privileges are required.' }
  $bundle = (Resolve-Path -LiteralPath $BundlePath).Path
  if ((Split-Path -Parent $bundle) -ne $output -or (Split-Path -Leaf $bundle) -ne "AJN-ERP-Local-$Version") {
    throw 'Unexpected local update bundle.'
  }
  $manifest = Get-Content -LiteralPath (Join-Path $bundle 'manifest.json') -Raw | ConvertFrom-Json
  if ($manifest.version -ne $Version) { throw 'Unexpected local update version.' }
  foreach ($folder in @($root, (Join-Path $root 'App'), (Join-Path $root 'Data/Backups'), $bundle)) {
    if ((Get-Item -LiteralPath $folder).Attributes -band [IO.FileAttributes]::ReparsePoint) {
      throw 'Unexpected reparse point in local update paths.'
    }
  }
  $cfg = Get-Content -LiteralPath (Join-Path $root 'Config/ajn-server.env') -Raw
  if ($cfg -notmatch '(?m)^AJN_RUNTIME_MODE=local\s*$' -or $cfg -notmatch '(?m)^AJN_ENV=test\s*$' -or
      $cfg -notmatch '(?m)^DATABASE_URL=postgresql://ajn_local:[0-9a-f]{64}@127\.0\.0\.1:15432/ajn_workstation_test(?:_[0-9a-f]{12})?\s*$') {
    throw 'The installed AJN instance does not identify the isolated local pilot.'
  }
  $phase = 'backup'
  Save-Receipt 'running' 'Verifying the recorded pre-update backup.'
  $backup = Get-ChildItem -LiteralPath (Join-Path $root 'Data/Backups') -Directory |
    Where-Object { $_.Name -match '^AJN-\d{8}T\d{9}Z$' -and (Test-Path -LiteralPath (Join-Path $_.FullName 'AJN_BACKUP_COMPLETE')) } |
    Sort-Object Name -Descending | Select-Object -First 1
  if (-not $backup -or ($backup.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'A completed local backup is required.' }
  $logs = Join-Path $root 'Data/Logs'
  $node = Join-Path $root 'App/node.exe'
  $verifier = Join-Path $root 'App/tools/scripts/local-server/verify-backup.mjs'
  $verify = Start-Process -FilePath $node -ArgumentList @(('"' + $verifier + '"'), ('"' + $backup.FullName + '"')) -RedirectStandardOutput (Join-Path $logs 'pre-update-backup.out') -RedirectStandardError (Join-Path $logs 'pre-update-backup.err') -PassThru -Wait -WindowStyle Hidden
  if ($verify.ExitCode -ne 0) { throw 'The local backup failed verification.' }

  $phase = 'program'
  Save-Receipt 'running' 'Installing the verified update on the isolated Windows pilot.'
  & (Join-Path $bundle 'local-server/windows/update.ps1') -Root $root -BundlePath $bundle -PreUpdateBackupPath $backup.FullName
  $phase = 'installed'
  if ($VerifyCatalogSchedule) {
    try {
      $task = Get-ScheduledTask -TaskName 'AJN ERP Published Catalog Pull'
      $info = $task | Get-ScheduledTaskInfo
      $catalogSchedule = @{ state=[string]$task.State; interval=@($task.Triggers)[0].Repetition.Interval;
        lastResult=$info.LastTaskResult; nextRun=$info.NextRunTime.ToString('o') }
    } catch {
      $catalogSchedule = @{ state='unverified'; detail='Windows did not return the catalog task status.' }
    }
  }
  Save-Receipt 'ready' "Local pilot package $Version installed and HTTPS service restarted."
} catch {
  Save-Receipt 'failed' $_.Exception.Message
  throw
}
