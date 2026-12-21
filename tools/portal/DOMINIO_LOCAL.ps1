# DOMINIO_LOCAL.ps1 — resuelve un nombre lindo (ej. portal.ranchgeek.local)
# hacia la IP del servidor en esta PC, agregando una entrada al archivo hosts.
#
# Uso (como administrador):
#   powershell -ExecutionPolicy Bypass -File DOMINIO_LOCAL.ps1 -Nombre portal.ranchgeek.local
#   powershell -ExecutionPolicy Bypass -File DOMINIO_LOCAL.ps1 -Nombre portal.ranchgeek.local -Quitar

param(
    [Parameter(Mandatory = $true)][string]$Nombre,
    [string]$Ip = '',
    [switch]$Quitar
)

$ErrorActionPreference = 'Stop'
$hosts = Join-Path $env:SystemRoot 'System32\drivers\etc\hosts'

if (-not $Ip) {
    $Ip = (Get-NetIPAddress -AddressFamily IPv4 |
        Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' -and $_.PrefixOrigin -ne 'WellKnown' } |
        Sort-Object -Property InterfaceIndex |
        Select-Object -First 1 -ExpandProperty IPAddress)
}

if (-not $Ip) { throw 'No pude detectar la IP local. Pasala con -Ip.' }

$esAdmin = ([Security.Principal.WindowsPrincipal] [Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
    [Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $esAdmin) { throw 'Ejecutá este script como administrador (el archivo hosts lo requiere).' }

$linea = "$Ip`t$Nombre"
$contenido = Get-Content -LiteralPath $hosts -ErrorAction SilentlyContinue
$filtrado = $contenido | Where-Object { $_ -notmatch "^\s*[0-9.]+\s+$([regex]::Escape($Nombre))\s*$" }

if ($Quitar) {
    Set-Content -LiteralPath $hosts -Value $filtrado -Encoding ASCII
    Write-Host "Entrada $Nombre eliminada de hosts." -ForegroundColor Yellow
} else {
    Set-Content -LiteralPath $hosts -Value ($filtrado + $linea) -Encoding ASCII
    Write-Host "Listo: $Nombre -> $Ip" -ForegroundColor Green
    Write-Host 'El portal queda en:' -ForegroundColor Cyan
    Write-Host "  http://$Nombre`:8060/portal/"
}

Write-Host ''
Write-Host 'Nota: el archivo hosts solo aplica a ESTA PC. Para todos los celulares' -ForegroundColor Yellow
Write-Host 'hace falta configurarlo en el DNS del router (o usar un dominio real).' -ForegroundColor Yellow
