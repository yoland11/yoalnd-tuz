[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$NetworkName,
  [Parameter(Mandatory)][ipaddress]$LanAddress,
  [Parameter(Mandatory)][string]$ReceiptPath
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$output = Join-Path $repo 'output'
$receipt = [IO.Path]::GetFullPath($ReceiptPath)
if ((Split-Path -Parent $receipt) -ne $output -or (Split-Path -Leaf $receipt) -notmatch '^ajn-lan-[a-f0-9]{32}\.json$') {
  throw 'Invalid LAN receipt path.'
}
$root = 'C:\AJN-ERP'
$port = 18443
$baseUrl = "https://${LanAddress}:$port"
$loopbackUrl = "https://127.0.0.1:$port"
$firewallName = 'AJN-ERP-Pilot-LAN-18443'
$caddy = Join-Path $root 'App/caddy.exe'
$config = Join-Path $root 'Config/Caddyfile'
$envFile = Join-Path $root 'Config/ajn-server.env'
$id = [guid]::NewGuid().ToString('N')
$caddyCandidate = "$config.candidate-$id"
$caddyPrevious = "$config.before-lan-$id"
$envPrevious = "$envFile.before-lan-$id"
$phase = 'preflight'
$hasChangedSetup = $false
$firewallAdded = $false
$profile = $null

function Save-Receipt($state, $detail) {
  $record = [ordered]@{ state=$state; phase=$script:phase; detail=$detail; localUrl=$loopbackUrl; lanUrl=$baseUrl }
  [IO.File]::WriteAllText($receipt, ($record | ConvertTo-Json -Compress))
}

function Wait-Healthy($url) {
  for ($n = 0; $n -lt 20; $n++) {
    try {
      $health = Invoke-RestMethod -Uri "$url/api/healthz" -TimeoutSec 3
      if ($health.status -eq 'ok') { return }
    } catch { if ($n -eq 19) { throw } }
    Start-Sleep -Seconds 1
  }
  throw 'AJN did not provide a healthy response.'
}

try {
  Save-Receipt 'running' 'Checking the installed pilot and active LAN address.'
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  if (-not [Security.Principal.WindowsPrincipal]::new($identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Windows Administrator privileges are required.'
  }
  foreach ($folder in @($root, (Join-Path $root 'Config'), (Join-Path $root 'Data'))) {
    if ((Get-Item -LiteralPath $folder).Attributes -band [IO.FileAttributes]::ReparsePoint) {
      throw 'An AJN directory is linked to a different location.'
    }
  }
  $profile = @(Get-NetConnectionProfile -Name $NetworkName -ErrorAction Stop)
  if ($profile.Count -ne 1) { throw 'The selected network must identify one connected interface.' }
  $profile = $profile[0]
  $sameAddress = Get-NetIPAddress -InterfaceIndex $profile.InterfaceIndex -IPAddress $LanAddress.ToString() -AddressFamily IPv4 -ErrorAction Stop
  if ($sameAddress.PrefixLength -ne 24 -or $sameAddress.AddressState -ne 'Preferred') {
    throw 'The selected address is not a usable /24 LAN address on that interface.'
  }
  $category = [string]$profile.NetworkCategory
  if ($category -ne 'Private') { throw 'Confirm the shop network and use a Private Windows profile before enabling AJN LAN access.' }
  if (-not (Get-NetFirewallProfile -Name $category).Enabled) { throw 'Turn on Windows Firewall before enabling AJN LAN access.' }
  $cfg = Get-Content -LiteralPath $envFile -Raw
  if ($cfg -notmatch '(?m)^AJN_RUNTIME_MODE=local\s*$' -or $cfg -notmatch '(?m)^AJN_ENV=test\s*$' -or
      $cfg -notmatch '(?m)^DATABASE_URL=postgresql://ajn_local:[0-9a-f]{64}@127\.0\.0\.1:15432/ajn_workstation_test(?:_[0-9a-f]{12})?\s*$') {
    throw 'The installed configuration does not identify the isolated AJN pilot.'
  }
  if (Get-NetFirewallRule -Name $firewallName -ErrorAction SilentlyContinue) { throw 'An AJN pilot LAN firewall rule already exists.' }
  foreach ($name in @('AJN-Caddy', 'AJN-ERP')) {
    $servicePath = (Get-ItemProperty -LiteralPath "HKLM:\SYSTEM\CurrentControlSet\Services\$name").ImagePath
    if ($servicePath.Trim('"') -ne "$root\App\$name.exe" -or (Get-Service -Name $name).Status -ne 'Running') {
      throw "$name is not the running local pilot service."
    }
  }
  $subnet = ($LanAddress.GetAddressBytes()[0..2] -join '.') + '.0/24'

  $phase = 'configuration'
  Save-Receipt 'running' 'Preparing a scoped HTTPS listener and firewall rule.'
  Import-Module (Join-Path $repo 'local-server/windows/modules/AjnCaddy.psm1') -Force
  New-AjnLanCaddyfile -Path $caddyCandidate -LanAddress $LanAddress -CertificateDataDirectory (Join-Path $root 'Data/Caddy')
  $process = Start-Process -FilePath $caddy -ArgumentList @('adapt','--config',$caddyCandidate,'--adapter','caddyfile') -RedirectStandardOutput "$caddyCandidate.json" -RedirectStandardError "$caddyCandidate.log" -PassThru -Wait -WindowStyle Hidden
  if ($process.ExitCode -ne 0) { throw 'The local Caddy configuration did not pass validation.' }
  Copy-Item -LiteralPath $config -Destination $caddyPrevious
  Copy-Item -LiteralPath $envFile -Destination $envPrevious
  $hasChangedSetup = $true
  Copy-Item -LiteralPath $caddyCandidate -Destination $config -Force
  $updated = [regex]::Replace($cfg, '(?m)^APP_BASE_URL=[^\r\n]+', "APP_BASE_URL=$baseUrl")
  if ($updated -notmatch [regex]::Escape("APP_BASE_URL=$baseUrl")) { throw 'The AJN base URL setting is missing.' }
  [IO.File]::WriteAllText($envFile, $updated, (New-Object System.Text.UTF8Encoding($false)))
  Restart-Service -Name 'AJN-ERP'
  Restart-Service -Name 'AJN-Caddy'
  Wait-Healthy $loopbackUrl
  Wait-Healthy $baseUrl

  $phase = 'firewall'
  $active = Get-NetConnectionProfile -InterfaceIndex $profile.InterfaceIndex
  if ($active.Name -ne $NetworkName -or [string]$active.NetworkCategory -ne $category) {
    throw 'The connected network changed during setup.'
  }
  New-NetFirewallRule -Name $firewallName -DisplayName 'AJN Pilot HTTPS on the selected local subnet' -Direction Inbound -Action Allow -Protocol TCP -Profile $category -InterfaceAlias $profile.InterfaceAlias -LocalAddress $LanAddress.ToString() -LocalPort $port -RemoteAddress $subnet -Program $caddy -EdgeTraversalPolicy Block | Out-Null
  $firewallAdded = $true
  $phase = 'ready'
  Save-Receipt 'ready' "HTTPS verified on both addresses. Firewall limited to $subnet on the selected Wi-Fi. Network profile unchanged."
} catch {
  $failure = $_.Exception.Message
  if ($firewallAdded) { Remove-NetFirewallRule -Name $firewallName -ErrorAction SilentlyContinue }
  if ($hasChangedSetup) {
    Copy-Item -LiteralPath $caddyPrevious -Destination $config -Force
    Copy-Item -LiteralPath $envPrevious -Destination $envFile -Force
    Restart-Service -Name AJN-Caddy,AJN-ERP -ErrorAction SilentlyContinue
  }
  Save-Receipt 'failed' $failure
  throw
}
