<#
.SYNOPSIS
    Compila el instalador único de Ranch-Geek Billing (Inno Setup).

.DESCRIPTION
    Toma los onedir de PyInstaller que deja task-51 en:
        installer\build\exes\servidor\      -> RanchGeekServidor.exe + _internal\
        installer\build\exes\administrador\ -> RanchGeekAdministrador.exe + _internal\
        installer\build\exes\cliente\       -> RanchGeekCliente.exe + _internal\
    y produce:
        installer\build\RanchGeek-Setup.exe

    No modifica nada de Server/, Administrador/ ni Cliente/.

.PARAMETER Version
    Versión del instalador (ej. "2.0.0"). Si se omite, se lee de Cliente\VERSION
    (se descarta el sufijo no numérico, ej. "2.0.0-webview2" -> "2.0.0").

.PARAMETER IsccPath
    Ruta a ISCC.exe. Por defecto la instalación estándar de Inno Setup 6.

.PARAMETER Wait
    Si faltan los .exe, esperar a que aparezcan (los genera otro proceso).

.PARAMETER WaitMinutes
    Tiempo máximo de espera con -Wait. Por defecto 30.

.EXAMPLE
    .\build_installer.ps1
    .\build_installer.ps1 -Version 2.1.0
    .\build_installer.ps1 -Wait -WaitMinutes 45
#>
[CmdletBinding()]
param(
    [string] $Version = '',
    [string] $IsccPath = '',
    [switch] $Wait,
    [int]    $WaitMinutes = 30
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

# ── Rutas ────────────────────────────────────────────────────────────────────
$InstallerDir = $PSScriptRoot
$ProjectRoot  = Split-Path -Parent $InstallerDir
$IssFile      = Join-Path $InstallerDir 'RanchGeek.iss'
$ExesRoot     = Join-Path $InstallerDir 'build\exes'
$BuildDir     = Join-Path $InstallerDir 'build'

function Write-Step([string] $msg) { Write-Host "  $msg" }
function Write-Ok  ([string] $msg) { Write-Host "  [OK] $msg" -ForegroundColor Green }
function Write-Warn([string] $msg) { Write-Host "  [!]  $msg" -ForegroundColor Yellow }
function Write-Err ([string] $msg) { Write-Host "  [X]  $msg" -ForegroundColor Red }

Write-Host ''
Write-Host '============================================================' -ForegroundColor Cyan
Write-Host '  Ranch-Geek Billing - Compilador del instalador único' -ForegroundColor Cyan
Write-Host '============================================================' -ForegroundColor Cyan

# ── ISCC ─────────────────────────────────────────────────────────────────────
if (-not $IsccPath) {
    $IsccPath = Join-Path $env:LOCALAPPDATA 'Programs\Inno Setup 6\ISCC.exe'
}
if (-not (Test-Path -LiteralPath $IsccPath)) {
    Write-Err "No se encontró ISCC.exe en: $IsccPath"
    Write-Step 'Instalá Inno Setup 6 o pasá -IsccPath "C:\ruta\ISCC.exe".'
    exit 1
}
Write-Ok "ISCC: $IsccPath"

# ── Arranque nativo (pantalla de inicio en milisegundos) ────────────────────
$csc = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$stubSrc = Join-Path $PSScriptRoot 'assets\boot_stub.cs'
$stubMan = Join-Path $PSScriptRoot 'assets\boot_stub.manifest'
$stubOut = Join-Path $PSScriptRoot 'assets\RanchGeekBoot.exe'
if ((Test-Path -LiteralPath $csc) -and (Test-Path -LiteralPath $stubSrc)) {
    $rebuild = $true
    if (Test-Path -LiteralPath $stubOut) {
        $rebuild = (Get-Item -LiteralPath $stubSrc).LastWriteTime -gt (Get-Item -LiteralPath $stubOut).LastWriteTime
    }
    if ($rebuild) {
        Write-Step 'Compilando arranque nativo (RanchGeekBoot.exe)'
        & $csc /nologo /target:winexe /optimize+ /platform:anycpu ("/win32manifest:" + $stubMan) ("/out:" + $stubOut) /reference:System.dll /reference:System.Drawing.dll /reference:System.Windows.Forms.dll $stubSrc | Out-Null
        if (-not (Test-Path -LiteralPath $stubOut)) {
            Write-Err 'No se pudo compilar RanchGeekBoot.exe'
            exit 1
        }
    }
    Write-Ok "Arranque nativo: $stubOut"
} else {
    Write-Warn 'Sin csc.exe: el arranque usara el cliente directo (mas lento)'
}

# ── Versión ──────────────────────────────────────────────────────────────────
# Prioridad: -Version  >  installer\APP_VERSION  >  installer\VERSION (archivo)
#            >  Cliente\VERSION  >  Administrador\VERSION  >  2.0.2
# OJO: installer\version\ es una CARPETA de host-nativo (recursos de versión de
# los .exe). Por eso se usa -PathType Leaf y un nombre propio (APP_VERSION).
if ($Version) {
    Write-Ok "Versión (parámetro): $Version"
} else {
    $candidates = @(
        (Join-Path $InstallerDir 'APP_VERSION'),
        (Join-Path $InstallerDir 'VERSION'),
        (Join-Path $ProjectRoot  'Cliente\VERSION'),
        (Join-Path $ProjectRoot  'Administrador\VERSION')
    )
    $raw = ''
    $src = ''
    foreach ($c in $candidates) {
        if (Test-Path -LiteralPath $c -PathType Leaf) {
            $raw = (Get-Content -LiteralPath $c -Raw).Trim()
            $src = $c
            break
        }
    }
    if ($raw -match '^(\d+\.\d+\.\d+)') {
        $Version = $Matches[1]
        Write-Ok "Versión (desde $(Split-Path -Leaf $src) '$raw'): $Version"
    } else {
        $Version = '2.0.2'
        Write-Warn "No se pudo leer la versión; uso $Version"
    }
}
if ($Version -notmatch '^\d+\.\d+\.\d+$') {
    Write-Err "Versión inválida '$Version'. Tiene que ser numérica: X.Y.Z (ej. 2.0.0)."
    exit 1
}

# ── Verificar los onedir de PyInstaller ──────────────────────────────────────
# Se aceptan dos esquemas de nombre de carpeta:
#   build\exes\servidor\            (el acordado en task-51)
#   build\exes\RanchGeekServidor\   (el que usa el spec de PyInstaller)
$Apps = @(
    @{ Key = 'servidor';      Exe = 'RanchGeekServidor.exe';      Candidates = @('servidor',      'RanchGeekServidor')      },
    @{ Key = 'administrador'; Exe = 'RanchGeekAdministrador.exe'; Candidates = @('administrador', 'RanchGeekAdministrador') },
    @{ Key = 'cliente';       Exe = 'RanchGeekCliente.exe';       Candidates = @('cliente',       'RanchGeekCliente')       },
    @{ Key = 'launcher';      Exe = 'RanchGeekBilling.exe';       Candidates = @('launcher',      'RanchGeekBilling')       }
)

function Resolve-AppDir($app) {
    foreach ($c in $app.Candidates) {
        $dir = Join-Path $ExesRoot $c
        if (Test-Path -LiteralPath (Join-Path $dir $app.Exe)) { return $c }
    }
    return $null
}

function Test-Exes {
    $missing = @()
    foreach ($a in $Apps) {
        if (-not (Resolve-AppDir $a)) {
            $names = ($a.Candidates | ForEach-Object { "exes\$_\$($a.Exe)" }) -join '  o  '
            $missing += "build\$names"
        }
    }
    return $missing
}

$deadline = (Get-Date).AddMinutes($WaitMinutes)
$missing  = @(Test-Exes)
if ($missing.Count -gt 0 -and $Wait) {
    Write-Warn "Faltan $($missing.Count) ejecutable(s). Esperando hasta $WaitMinutes min..."
    while ($missing.Count -gt 0 -and (Get-Date) -lt $deadline) {
        Start-Sleep -Seconds 15
        $missing = @(Test-Exes)
        if ($missing.Count -gt 0) { Write-Step "  ...siguen faltando $($missing.Count) ($((Get-Date).ToString('HH:mm:ss')))" }
    }
}
if ($missing.Count -gt 0) {
    Write-Err 'Faltan los ejecutables empaquetados con PyInstaller:'
    foreach ($m in $missing) { Write-Step "  - $m" }
    Write-Host ''
    Write-Step 'Los genera task-51 con:  installer\build_exes.ps1 + installer\build_launcher.ps1'
    Write-Step 'Cuando existan, volvé a correr este script. El .iss no hay que tocarlo.'
    exit 1
}
Write-Ok 'Los 4 onedir están en su lugar:'

$dirDefines = @()
$versionMismatch = @()
foreach ($a in $Apps) {
    $resolved = Resolve-AppDir $a
    $dir      = Join-Path $ExesRoot $resolved
    $sz       = (Get-ChildItem -LiteralPath $dir -Recurse -File -Force -ErrorAction SilentlyContinue |
                 Measure-Object Length -Sum)
    $exePath  = Join-Path $dir $a.Exe
    $fileVer  = ''
    try { $fileVer = (Get-Item -LiteralPath $exePath).VersionInfo.FileVersion } catch { }
    $flag = ''
    if ($fileVer -and ($fileVer -notlike "$Version*")) { $flag = '  <-- VERSION DISTINTA'; $versionMismatch += "$($a.Key) ($fileVer)" }
    Write-Step ("{0,-14} {1,8:N1} MB  ({2} archivos)  FileVersion={3,-8}{4}  <- exes\{5}" -f `
                $a.Key, ($sz.Sum / 1MB), $sz.Count, $(if ($fileVer) { $fileVer } else { '?' }), $flag, $resolved)
    $defName = (Get-Culture).TextInfo.ToTitleCase($a.Key) + 'Dir'
    $dirDefines += "/D$($defName)=build\exes\$resolved"
}
if ($versionMismatch.Count -gt 0) {
    Write-Warn "El instalador se compila como $Version pero estos onedir tienen otro FileVersion:"
    foreach ($m in $versionMismatch) { Write-Step "  - $m" }
    Write-Warn 'Verificá que host-nativo haya terminado el rebuild antes de distribuir.'
}

# ── Limpiar salidas viejas ───────────────────────────────────────────────────
# Solo se borra el .exe de ESTA versión (permite conservar releases anteriores).
Get-ChildItem -LiteralPath $BuildDir -Filter "RanchGeek-Setup.exe" -File -ErrorAction SilentlyContinue |
    ForEach-Object { Remove-Item -LiteralPath $_.FullName -Force; Write-Step "borrado: $($_.Name)" }
foreach ($tmpDir in @('_stub', '_syntax', '_stub_extra', '_inter')) {
    $p = Join-Path $BuildDir $tmpDir
    if (Test-Path -LiteralPath $p) { Remove-Item -LiteralPath $p -Recurse -Force }
}

# ── Compilar ─────────────────────────────────────────────────────────────────
Write-Host ''
Write-Host '  Compilando con Inno Setup...' -ForegroundColor Cyan
$logTmp = Join-Path ([IO.Path]::GetTempPath()) ("rgiscc_" + [guid]::NewGuid().ToString('N') + '.log')


# Guardia: sin estos módulos la UI queda en "Error cargando <módulo>.js".
$requiredUi = @(
  'installer\build\exes\administrador\ui\js\login.js',
  'installer\build\exes\administrador\ui\js\app.js',
  'installer\build\exes\cliente\ui\js\panel.js'
)
foreach ($req in $requiredUi) {
  if (-not (Test-Path $req)) { throw "Falta archivo requerido en el paquete: $req" }
}

$isccArgs = @("/DAppVersion=$Version") + $dirDefines + @($IssFile)
$proc = Start-Process -FilePath $IsccPath -ArgumentList $isccArgs -Wait -PassThru `
                      -NoNewWindow -RedirectStandardOutput $logTmp -RedirectStandardError "$logTmp.err"
$code = $proc.ExitCode

$logLines = @()
if (Test-Path -LiteralPath $logTmp)     { $logLines += Get-Content -LiteralPath $logTmp }
if (Test-Path -LiteralPath "$logTmp.err") { $logLines += Get-Content -LiteralPath "$logTmp.err" }
$logLines | Where-Object { $_ -match 'Error|Warning|Column|Compiling|Successful' } | ForEach-Object { Write-Step $_ }

if ($code -ne 0) {
    Write-Err "La compilación falló (exit $code). Log completo:"
    $logLines | ForEach-Object { Write-Step $_ }
    Write-Step "Log: $logTmp"
    exit $code
}

# ── Preflight: no se compila nada si el código está roto ─────────────────────
$preflightPy = Join-Path $PSScriptRoot 'preflight.py'
$venvPy = Join-Path $PSScriptRoot '..\Server\.venv\Scripts\python.exe'
if (Test-Path -LiteralPath $preflightPy) {
    Write-Step 'Preflight: validando código antes de compilar'
    $pyExe = if (Test-Path -LiteralPath $venvPy) { $venvPy } else { 'python' }
    & $pyExe $preflightPy
    if ($LASTEXITCODE -ne 0) {
        Write-Err 'El preflight falló: se cancela la compilación del instalador.'
        exit 1
    }
}

# ── Resultado ────────────────────────────────────────────────────────────────
$setupExe = Join-Path $BuildDir "RanchGeek-Setup.exe"
if (-not (Test-Path -LiteralPath $setupExe)) {
    Write-Err "La compilación dijo OK pero no encuentro $setupExe"
    exit 1
}

$info = Get-Item -LiteralPath $setupExe
$hash = (Get-FileHash -LiteralPath $setupExe -Algorithm SHA256).Hash

Write-Host ''
Write-Host '============================================================' -ForegroundColor Green
Write-Host '  LISTO' -ForegroundColor Green
Write-Host '============================================================' -ForegroundColor Green
Write-Step "Instalador : $($info.FullName)"
Write-Step ("Tamaño     : {0:N1} MB ({1:N0} bytes)" -f ($info.Length / 1MB), $info.Length)
Write-Step "Versión    : $Version"
Write-Step "SHA256     : $hash"
Write-Host ''
Write-Step 'Prueba rápida (silenciosa) en una carpeta temporal:'
Write-Step "  `"$($info.FullName)`" /VERYSILENT /SUPPRESSMSGBOXES /COMPONENTS=`"cliente`" /DIR=`"$env:TEMP\RGTEST`""
exit 0

