Set-StrictMode -Version Latest

function New-AjnCaddyfile {
  param(
    [Parameter(Mandatory)][string]$Path,
    [string]$HostName = 'ajn.local',
    [ValidateRange(1, 65535)][int]$HttpsPort = 443,
    [int]$NextPort = 3000,
    [string]$CertificateDataDirectory,
    [switch]$LoopbackOnly
  )
  if ($LoopbackOnly -and $HostName -ne '127.0.0.1') { throw 'Loopback-only HTTPS requires 127.0.0.1' }
  $tlsStorage = if ($CertificateDataDirectory) {
    $storagePath = [IO.Path]::GetFullPath($CertificateDataDirectory).Replace('\', '/')
    "  storage file_system {`n    root `"$storagePath`"`n  }`n"
  } else { '' }
  $bindAddress = if ($LoopbackOnly) { "  bind 127.0.0.1`n" } else { '' }
  $content = @"
{
  admin off
  auto_https disable_redirects
  skip_install_trust
$tlsStorage}
https://${HostName}:$HttpsPort {
${bindAddress}  tls internal
  encode zstd gzip
  reverse_proxy 127.0.0.1:$NextPort
  header -Server
}
"@
  Set-Content -LiteralPath $Path -Value $content -Encoding UTF8
}

function Export-AjnLocalCa {
  param([Parameter(Mandatory)][string]$Source, [Parameter(Mandatory)][string]$Destination)
  Copy-Item -LiteralPath $Source -Destination $Destination -Force
  return (Get-FileHash -LiteralPath $Destination -Algorithm SHA256).Hash
}

function New-AjnLanCaddyfile {
  param(
    [Parameter(Mandatory)][string]$Path,
    [Parameter(Mandatory)][ipaddress]$LanAddress,
    [Parameter(Mandatory)][string]$CertificateDataDirectory,
    [ValidateRange(1024, 65535)][int]$HttpsPort = 18443
  )
  if ($LanAddress.AddressFamily -ne [Net.Sockets.AddressFamily]::InterNetwork) { throw 'An IPv4 address is required.' }
  $octets = $LanAddress.GetAddressBytes()
  $private = $octets[0] -eq 10 -or ($octets[0] -eq 172 -and $octets[1] -in (16..31)) -or ($octets[0] -eq 192 -and $octets[1] -eq 168)
  if (-not $private -or $octets[3] -in @(0,255)) { throw 'Only a private LAN host address is supported.' }
  $subnet = ($octets[0..2] -join '.') + '.0/24'
  $certPath = [IO.Path]::GetFullPath($CertificateDataDirectory).Replace('\', '/')
  $content = @"
{
  admin off
  auto_https disable_redirects
  skip_install_trust
  storage file_system {
    root "$certPath"
  }
}
(ajn_pilot_proxy) {
  tls internal
  encode zstd gzip
  header -Server
  reverse_proxy 127.0.0.1:3000
}
https://127.0.0.1:$HttpsPort {
  bind 127.0.0.1
  import ajn_pilot_proxy
}
https://${LanAddress}:$HttpsPort {
  bind $LanAddress
  @outside not remote_ip $subnet
  respond @outside 403
  import ajn_pilot_proxy
}
"@
  Set-Content -LiteralPath $Path -Value $content -Encoding UTF8
}

Export-ModuleMember -Function New-AjnCaddyfile, New-AjnLanCaddyfile, Export-AjnLocalCa
