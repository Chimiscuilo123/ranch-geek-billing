# Usa la imagen de marca como pantalla de inicio SOLO si no hay una configurada.
$ErrorActionPreference = 'SilentlyContinue'
$boot = Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) 'Boot'
if (-not (Test-Path -LiteralPath $boot)) { exit 0 }

$brand = Join-Path $boot 'brand.png'
$target = Join-Path $boot 'startup.png'
if (-not (Test-Path -LiteralPath $brand)) { exit 0 }
if (Test-Path -LiteralPath (Join-Path $boot 'startup.gif')) { exit 0 }
if (Test-Path -LiteralPath $target) { exit 0 }
if (Test-Path -LiteralPath (Join-Path $boot 'splash.off')) { exit 0 }

Copy-Item -LiteralPath $brand -Destination $target -Force
Write-Output "ARRANQUE: imagen de marca copiada a $target"
