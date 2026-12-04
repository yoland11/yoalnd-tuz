Set-StrictMode -Version Latest

function Install-AjnService {
  param(
    [Parameter(Mandatory)][string]$Name,
    [Parameter(Mandatory)][string]$WinSwPath,
    [Parameter(Mandatory)][string]$Executable,
    [string]$Arguments = '',
    [Parameter(Mandatory)][string]$WorkingDirectory,
    [string]$DisplayName = $Name
  )
  if (-not (Test-Path -LiteralPath $WinSwPath)) { throw "WinSW executable missing: $WinSwPath" }
  $serviceExe = Join-Path $WorkingDirectory "$Name.exe"
  $serviceXml = Join-Path $WorkingDirectory "$Name.xml"
  Copy-Item -LiteralPath $WinSwPath -Destination $serviceExe -Force
  $escape = { param($value) [Security.SecurityElement]::Escape([string]$value) }
  $xml = @"
<service>
  <id>$(& $escape $Name)</id><name>$(& $escape $DisplayName)</name>
  <executable>$(& $escape $Executable)</executable><arguments>$(& $escape $Arguments)</arguments>
  <workingdirectory>$(& $escape $WorkingDirectory)</workingdirectory>
  <startmode>Automatic</startmode><delayedAutoStart>true</delayedAutoStart>
  <log mode="roll-by-size"><sizeThreshold>10240</sizeThreshold><keepFiles>5</keepFiles></log>
</service>
"@
  Set-Content -LiteralPath $serviceXml -Value $xml -Encoding UTF8
  $existing = Get-Service -Name $Name -ErrorAction SilentlyContinue
  if ($existing) {
    $registered = (Get-ItemProperty -LiteralPath "HKLM:\SYSTEM\CurrentControlSet\Services\$Name").ImagePath
    if ($registered.Trim('"') -ne $serviceExe) { throw "Existing service $Name points outside AJN." }
    if ($existing.Status -ne 'Stopped') { Stop-Service -Name $Name -ErrorAction Stop }
    & sc.exe config $Name start= delayed-auto | Out-Null
  } else {
    & sc.exe create $Name binPath= ('"' + $serviceExe + '"') start= delayed-auto DisplayName= $DisplayName | Out-Null
  }
  if ($LASTEXITCODE -ne 0) { throw "Windows service registration failed: $Name" }
  & sc.exe failure $Name reset= 86400 actions= restart/5000/restart/15000/restart/60000 | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "Windows service failure recovery setup failed: $Name" }
}

function Start-AjnService { param([string]$Name) Start-Service -Name $Name -ErrorAction Stop }
function Stop-AjnService { param([string]$Name) Stop-Service -Name $Name -Force -ErrorAction SilentlyContinue }
function Remove-AjnService { param([string]$Name, [string]$ServiceDirectory = 'C:\AJN-ERP\App') Stop-AjnService $Name; $wrapper=Join-Path $ServiceDirectory "$Name.exe"; if ((Get-Service -Name $Name -ErrorAction SilentlyContinue) -and (Test-Path -LiteralPath $wrapper)) { & $wrapper uninstall | Out-Null } }
function Get-AjnServiceStatus { param([string[]]$Names) $Names | ForEach-Object { $svc=Get-Service -Name $_ -ErrorAction SilentlyContinue; [pscustomobject]@{ Name=$_; Installed=[bool]$svc; Status=if($svc){[string]$svc.Status}else{'Missing'} } } }

Export-ModuleMember -Function Install-AjnService, Start-AjnService, Stop-AjnService, Remove-AjnService, Get-AjnServiceStatus
