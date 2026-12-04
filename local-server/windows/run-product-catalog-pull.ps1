[CmdletBinding()]
param([switch]$Apply)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$root = 'C:\AJN-ERP'
$settings = @{}
foreach ($line in (Get-Content -LiteralPath (Join-Path $root 'Config/ajn-server.env'))) {
  $pair = $line.Split('=', 2)
  if ($pair.Count -eq 2 -and $pair[0] -in @('AJN_RUNTIME_MODE','AJN_ENV','ALLOW_TEST_WRITES','DATABASE_URL')) {
    $settings[$pair[0]] = $pair[1]
  }
}
if ($settings['AJN_RUNTIME_MODE'] -ne 'local' -or $settings['AJN_ENV'] -ne 'test' -or $settings['ALLOW_TEST_WRITES'] -ne 'true' -or
    $settings['DATABASE_URL'] -notmatch '^postgresql://ajn_local:[0-9a-f]{64}@127\.0\.0\.1:15432/ajn_workstation_test(?:_[a-f0-9]{12})?$') {
  throw 'The catalog pull only targets the installed AJN test profile.'
}
$runtime = Join-Path $root 'App'
$pointer = Join-Path $runtime 'current.version'
if (Test-Path -LiteralPath $pointer) {
  $version = (Get-Content -LiteralPath $pointer -Raw).Trim()
  if ($version -notmatch '^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$') { throw 'Invalid AJN version pointer.' }
  $runtime = Join-Path $root "Versions/$version"
}
$tool = Join-Path $root 'App/tools/scripts/local-server/pull-product-catalog.mjs'
$node = Join-Path $root 'App/node.exe'
$env:AJN_RUNTIME_MODE = 'local'
$env:AJN_ENV = 'test'
$env:ALLOW_TEST_WRITES = 'true'
$env:TEST_DATABASE_URL = $settings['DATABASE_URL']
$option = if ($Apply) { '--apply' } else { '--preview' }
try {
  $result = & $node $tool (Join-Path $runtime 'app') $option
  $code = $LASTEXITCODE
  if ($Apply) {
    $statusFile = Join-Path $root 'Data/Logs/product-catalog-last-run.json'
    [IO.File]::WriteAllText($statusFile, [string]$result)
  }
  Write-Output $result
  exit $code
} finally {
  Remove-Item Env:TEST_DATABASE_URL -ErrorAction SilentlyContinue
}
