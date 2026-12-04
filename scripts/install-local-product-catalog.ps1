[CmdletBinding()]
param([Parameter(Mandatory)][string]$ReceiptPath)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$output = Join-Path (Split-Path -Parent $PSScriptRoot) 'output'
$receipt = [IO.Path]::GetFullPath($ReceiptPath)
if ((Split-Path -Parent $receipt) -ne $output -or (Split-Path -Leaf $receipt) -notmatch '^ajn-catalog-[0-9a-f]{32}\.json$' -or
    (Test-Path -LiteralPath $receipt)) { throw 'A new AJN catalog receipt in output is required.' }

$root = 'C:\AJN-ERP'
$logs = Join-Path $root 'Data\Logs'
$archives = Join-Path $root 'Data\Backups'
$app = Join-Path $root 'App'
$tool = Join-Path $app 'local-server\windows\run-product-catalog-pull.ps1'
$status = Join-Path $logs 'product-catalog-last-run.json'
$task = 'AJN ERP Published Catalog Pull'
$backupTask = 'AJN ERP Daily Backup'
$powershell = Join-Path $PSHOME 'powershell.exe'
$stage = 'preflight'

function Save-Receipt($state, $detail) {
  [IO.File]::WriteAllText($receipt, (@{ state=$state; stage=$script:stage; detail=$detail } | ConvertTo-Json -Compress -Depth 6))
}

function Wait-TaskResult($name, $since) {
  $deadline = (Get-Date).AddMinutes(3)
  do {
    Start-Sleep -Seconds 1
    $current = Get-ScheduledTask -TaskName $name
    $info = $current | Get-ScheduledTaskInfo
    if ($info.LastRunTime -gt $since -and $current.State -ne 'Running') {
      if ($info.LastTaskResult -ne 0) { throw "Windows task $name returned $($info.LastTaskResult)." }
      return
    }
  } while ((Get-Date) -lt $deadline)
  throw "Windows task $name exceeded the initial verification window."
}

try {
  $principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
  if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Windows Administrator privileges are required.' }
  Save-Receipt 'running' 'Checking the installed database profile.'
  foreach ($folder in @($root, $app, (Join-Path $root 'Config'), (Join-Path $root 'Data'), $logs, $archives,
      (Join-Path $app 'tools'), (Join-Path $app 'tools\scripts'), (Join-Path $app 'tools\scripts\local-server'),
      (Join-Path $app 'local-server'), (Join-Path $app 'local-server\windows'))) {
    if ((Get-Item -LiteralPath $folder).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unexpected local AJN path.' }
  }
  $config = Get-Content -LiteralPath (Join-Path $root 'Config\ajn-server.env') -Raw
  if ($config -notmatch '(?m)^AJN_RUNTIME_MODE=local\s*$' -or $config -notmatch '(?m)^AJN_ENV=test\s*$' -or
      $config -notmatch '(?m)^ALLOW_TEST_WRITES=true\s*$' -or
      $config -notmatch '(?m)^DATABASE_URL=postgresql://ajn_local:[0-9a-f]{64}@127\.0\.0\.1:15432/ajn_workstation_test(?:_[0-9a-f]{12})?\s*$') {
    throw 'Catalog sync requires the installed isolated workstation database.'
  }
  if (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) { throw 'The catalog task has already been registered.' }

  $stage = 'preview'
  Save-Receipt 'running' 'Previewing the published catalog against the local database.'
  foreach ($file in @('product-catalog-sync.mjs', 'pull-product-catalog.mjs')) {
    $source = Join-Path $PSScriptRoot "local-server\$file"
    $dest = Join-Path $app "tools\scripts\local-server\$file"
    if (-not (Test-Path -LiteralPath $dest)) { [IO.File]::Copy($source, $dest) }
    if ((Get-Item -LiteralPath $dest).Attributes -band [IO.FileAttributes]::ReparsePoint -or
        (Get-FileHash -LiteralPath $source).Hash -ne (Get-FileHash -LiteralPath $dest).Hash) { throw 'Unexpected existing catalog tool.' }
  }
  $runner = Join-Path $PSScriptRoot '..\local-server\windows\run-product-catalog-pull.ps1'
  if (-not (Test-Path -LiteralPath $tool)) { [IO.File]::Copy($runner, $tool) }
  if ((Get-Item -LiteralPath $tool).Attributes -band [IO.FileAttributes]::ReparsePoint -or
      (Get-FileHash -LiteralPath $runner).Hash -ne (Get-FileHash -LiteralPath $tool).Hash) { throw 'Unexpected existing catalog runner.' }
  $previewPath = Join-Path $logs 'product-catalog-initial-preview.json'
  $previewError = Join-Path $logs 'product-catalog-initial-preview.err'
  $arguments = '-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $tool + '"'
  $previewProcess = Start-Process -FilePath $powershell -ArgumentList $arguments -RedirectStandardOutput $previewPath `
    -RedirectStandardError $previewError -Wait -PassThru -WindowStyle Hidden
  $preview = Get-Content -LiteralPath $previewPath -Raw | ConvertFrom-Json
  if ($previewProcess.ExitCode -ne 0 -or -not $preview.ok) {
    Save-Receipt 'failed' $preview
    exit 1
  }
  if ($preview.received -lt 1) { throw 'The public catalog is empty. Initial setup requires a nonempty preview.' }

  $stage = 'backup'
  Save-Receipt 'running' 'Creating and checking a fresh local backup before the first pull.'
  $backupSince = (Get-ScheduledTaskInfo -TaskName $backupTask).LastRunTime
  Start-ScheduledTask -TaskName $backupTask
  Wait-TaskResult $backupTask $backupSince
  $backup = Get-ChildItem -LiteralPath $archives -Directory | Where-Object {
    $_.Name -match '^AJN-\d{8}T\d{9}Z$' -and $_.CreationTime -gt $backupSince -and
      (Test-Path -LiteralPath (Join-Path $_.FullName 'AJN_BACKUP_COMPLETE'))
  } | Sort-Object Name -Descending | Select-Object -First 1
  if (-not $backup -or ($backup.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'The completed local backup could not be located.' }
  $verifier = Join-Path $app 'tools\scripts\local-server\verify-backup.mjs'
  $verified = Start-Process -FilePath (Join-Path $app 'node.exe') -ArgumentList ('"' + $verifier + '" "' + $backup.FullName + '"') `
    -RedirectStandardOutput (Join-Path $logs 'product-catalog-backup.out') -RedirectStandardError (Join-Path $logs 'product-catalog-backup.err') `
    -Wait -PassThru -WindowStyle Hidden
  if ($verified.ExitCode -ne 0) { throw 'The local backup failed hash verification.' }

  $stage = 'first-pull'
  Save-Receipt 'running' 'Running the initial product sync under Windows Task Scheduler.'
  $action = New-ScheduledTaskAction -Execute $powershell -Argument "$arguments -Apply"
  $trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(15) -RepetitionInterval (New-TimeSpan -Minutes 15)
  $settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable -AllowStartIfOnBatteries `
    -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 8)
  Register-ScheduledTask -TaskName $task -Action $action -Trigger $trigger -Settings $settings -User 'SYSTEM' -RunLevel Highest | Out-Null
  $since = (Get-ScheduledTaskInfo -TaskName $task).LastRunTime
  Start-ScheduledTask -TaskName $task
  try { Wait-TaskResult $task $since } catch {
    Disable-ScheduledTask -TaskName $task | Out-Null
    if (Test-Path -LiteralPath $status) {
      Save-Receipt 'failed' (Get-Content -LiteralPath $status -Raw | ConvertFrom-Json)
      exit 1
    }
    throw
  }
  $result = Get-Content -LiteralPath $status -Raw | ConvertFrom-Json
  Save-Receipt 'ready' @{ preview=$preview; result=$result; intervalMinutes=15; backup=$backup.Name }
} catch {
  Save-Receipt 'failed' $_.Exception.Message
  exit 1
}
