Set-StrictMode -Version Latest

function Assert-AjnPath {
  param([Parameter(Mandatory)][string]$Path, [string]$Root = 'C:\AJN-ERP')
  $resolvedRoot = [IO.Path]::GetFullPath($Root).TrimEnd('\')
  $resolvedPath = [IO.Path]::GetFullPath($Path).TrimEnd('\')
  if ($resolvedPath -ne $resolvedRoot -and -not $resolvedPath.StartsWith($resolvedRoot + '\', [StringComparison]::OrdinalIgnoreCase)) {
    throw "Path is outside the AJN root: $resolvedPath"
  }
  return $resolvedPath
}

function Initialize-AjnPaths {
  param([string]$Root = 'C:\AJN-ERP')
  $rootPath = Assert-AjnPath -Path $Root -Root $Root
  $paths = [ordered]@{ Root=$rootPath; App="$rootPath\App"; Data="$rootPath\Data"; Storage="$rootPath\Data\Storage"; Backups="$rootPath\Data\Backups"; Logs="$rootPath\Data\Logs"; Config="$rootPath\Config"; Certificates="$rootPath\Certificates"; Versions="$rootPath\Versions" }
  foreach ($item in $paths.Values) { New-Item -ItemType Directory -Path (Assert-AjnPath -Path $item -Root $rootPath) -Force | Out-Null }
  return [pscustomobject]$paths
}

Export-ModuleMember -Function Assert-AjnPath, Initialize-AjnPaths
