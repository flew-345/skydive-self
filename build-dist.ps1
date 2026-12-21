$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$env:SKYDIVE_ELECTRON_DIST = Join-Path $PSScriptRoot 'node_modules\electron\dist'
npm.cmd run dist:win
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
$artifacts = Get-ChildItem -LiteralPath (Join-Path $PSScriptRoot 'release') -File -Filter 'Skydive-Self-*.exe'
$checksums = foreach ($artifact in $artifacts) {
  $hash = Get-FileHash -LiteralPath $artifact.FullName -Algorithm SHA256
  '{0} *{1}' -f $hash.Hash.ToLowerInvariant(), $artifact.Name
}
$checksums | Set-Content -LiteralPath (Join-Path $PSScriptRoot 'release\SHA256SUMS.txt') -Encoding ascii
