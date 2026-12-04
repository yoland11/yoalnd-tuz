Set-StrictMode -Version Latest

function Assert-AjnAdministrator {
  $principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
  if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Administrator privileges are required.' }
}

function Set-AjnDataAcl {
  param([Parameter(Mandatory)][string]$Path, [string]$ServiceAccount = 'NT AUTHORITY\SYSTEM')
  & icacls.exe $Path /inheritance:r /grant:r "Administrators:(OI)(CI)F" "$ServiceAccount`:(OI)(CI)F" | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "Failed to apply ACL: $Path" }
}

function Set-AjnFileAcl {
  param([Parameter(Mandatory)][string]$Path, [string]$ServiceAccount = 'NT AUTHORITY\SYSTEM')
  & icacls.exe $Path /inheritance:r /grant:r 'Administrators:F' "$ServiceAccount`:F" | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "Failed to apply file ACL: $Path" }
}

function Set-AjnPrivateFirewall {
  param([int]$HttpsPort = 443)
  Get-NetFirewallRule -DisplayName 'AJN ERP Local HTTPS' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  New-NetFirewallRule -DisplayName 'AJN ERP Local HTTPS' -Direction Inbound -Action Allow -Protocol TCP -LocalPort $HttpsPort -Profile Private -RemoteAddress LocalSubnet | Out-Null
}

Export-ModuleMember -Function Assert-AjnAdministrator, Set-AjnDataAcl, Set-AjnFileAcl, Set-AjnPrivateFirewall
