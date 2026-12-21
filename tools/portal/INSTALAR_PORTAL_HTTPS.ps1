# INSTALAR_PORTAL_HTTPS.ps1 — deja listo un proxy HTTPS con Caddy para el portal.
#
# Uso:
#   powershell -ExecutionPolicy Bypass -File INSTALAR_PORTAL_HTTPS.ps1 -Dominio portal.midominio.com
#   powershell -ExecutionPolicy Bypass -File INSTALAR_PORTAL_HTTPS.ps1 -Dominio portal.local -CertificadoInterno
#
# No instala nada por su cuenta: si no encuentra caddy.exe, explica qué hacer.

param(
    [Parameter(Mandatory = $true)][string]$Dominio,
    [string]$Servidor = 'http://127.0.0.1:8060',
    [string]$CaddyExe = '',
    [switch]$CertificadoInterno
)

$ErrorActionPreference = 'Stop'
$dirServidor = 'C:\RanchGeek\Servidor'
$caddyfile = Join-Path $dirServidor 'Caddyfile'
$logDir = Join-Path $dirServidor 'logs'

if (-not $CaddyExe) {
    $cmd = Get-Command caddy.exe -ErrorAction SilentlyContinue
    if ($cmd) { $CaddyExe = $cmd.Source }
    elseif (Test-Path (Join-Path $dirServidor 'caddy.exe')) { $CaddyExe = Join-Path $dirServidor 'caddy.exe' }
}

if (-not $CaddyExe) {
    Write-Host ''
    Write-Host 'No encontré caddy.exe.' -ForegroundColor Yellow
    Write-Host 'Descargalo de https://caddyserver.com/download (Windows amd64) y copialo a:'
    Write-Host "  $dirServidor\caddy.exe"
    Write-Host 'Después volvé a ejecutar este script.'
    Write-Host ''
    Write-Host "Mientras tanto, el Caddyfile que necesita es:" -ForegroundColor Cyan
    Write-Host ''
    Write-Host "  $Dominio {"
    Write-Host "      encode zstd gzip"
    Write-Host "      reverse_proxy $Servidor"
    Write-Host "  }"
    exit 1
}

New-Item -ItemType Directory -Force -Path $logDir | Out-Null

$tls = ''
if ($CertificadoInterno) { $tls = "`n    tls internal" }

$contenido = @"
# Generado por INSTALAR_PORTAL_HTTPS.ps1
$Dominio {
    encode zstd gzip
    reverse_proxy $Servidor$tls
    header {
        Strict-Transport-Security "max-age=31536000; includeSubDomains"
        X-Content-Type-Options "nosniff"
        X-Frame-Options "DENY"
        Referrer-Policy "no-referrer"
    }
    log {
        output file $logDir\portal-access.log
    }
}
"@

Set-Content -Path $caddyfile -Value $contenido -Encoding UTF8
Write-Host "Caddyfile escrito en $caddyfile" -ForegroundColor Green
Write-Host ''
Write-Host 'Para probar el proxy:' -ForegroundColor Cyan
Write-Host "  & `"$CaddyExe`" run --config `"$caddyfile`""
Write-Host ''
Write-Host 'Para dejarlo como servicio de Windows, con Caddy instalado como servicio:' -ForegroundColor Cyan
Write-Host "  & `"$CaddyExe`" validate --config `"$caddyfile`""
Write-Host ''
Write-Host 'Luego, en el panel: Configuración → Red → URL personalizada:' -ForegroundColor Cyan
Write-Host "  https://$Dominio/portal/"
Write-Host ''
Write-Host 'Recordá: puertos 80 y 443 abiertos en el router hacia esta PC y el DNS apuntando al dominio.' -ForegroundColor Yellow
