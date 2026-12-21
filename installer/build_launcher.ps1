# build_launcher.ps1 — compila el launcher todo-en-uno RanchGeekBilling.exe.
#
# Salida:
#   installer\build\exes\launcher\RanchGeekBilling.exe  (+ _internal\)
#   installer\build\exes\launcher\Servidor\...           (si ya existe el build)
#   installer\build\exes\launcher\Administrador\...
#
# Uso:
#   powershell -ExecutionPolicy Bypass -File .\build_launcher.ps1
#   powershell -ExecutionPolicy Bypass -File .\build_launcher.ps1 -NoAssemble
#
# No compila ni firma el instalador. Requiere el venv del servidor (tiene
# Pillow/PyInstaller); pystray se instala si falta.

param(
    [switch]$NoAssemble
)

$ErrorActionPreference = "Stop"
if (Get-Variable PSNativeCommandUseErrorActionPreference -ErrorAction SilentlyContinue) {
    $PSNativeCommandUseErrorActionPreference = $false
}

$Installer = $PSScriptRoot
$Root = Split-Path -Parent $Installer
$Dist = Join-Path $Installer "build\exes"
$Work = Join-Path $Installer "build\work"
$Spec = Join-Path $Installer "build\spec"
$Python = Join-Path $Root "Server\.venv\Scripts\python.exe"
$PyInstallerVersion = "6.19.0"

function Write-Step([string]$Text) {
    Write-Host ""
    Write-Host "== $Text" -ForegroundColor Cyan
}

function Ensure-PyInstaller {
    & $Python -c "import PyInstaller" 2>$null
    if ($LASTEXITCODE -ne 0) {
        Write-Host "  PyInstaller no está; instalando $PyInstallerVersion ..."
        & $Python -m pip install --disable-pip-version-check "pyinstaller==$PyInstallerVersion"
        if ($LASTEXITCODE -ne 0) { throw "No se pudo instalar PyInstaller" }
    }
}

function Ensure-TrayDeps {
    & $Python -c "import pystray, PIL" 2>$null
    if ($LASTEXITCODE -ne 0) {
        Write-Host "  pystray/Pillow no están; instalando installer\launcher\requirements.txt ..."
        & $Python -m pip install --disable-pip-version-check -r (Join-Path $Installer "launcher\requirements.txt")
        if ($LASTEXITCODE -ne 0) { throw "No se pudieron instalar pystray/Pillow" }
    }
}

function Invoke-PyInstaller([string[]]$Arguments, [string]$Tag) {
    $outLog = Join-Path $Work "pyinstaller-$Tag.out.log"
    $errLog = Join-Path $Work "pyinstaller-$Tag.err.log"
    $pyArgs = @("-m", "PyInstaller") + $Arguments
    $proc = Start-Process -FilePath $Python -ArgumentList $pyArgs -WorkingDirectory $Root `
        -NoNewWindow -Wait -PassThru `
        -RedirectStandardOutput $outLog -RedirectStandardError $errLog
    if ($proc.ExitCode -ne 0) {
        Write-Host "--- PyInstaller ${Tag}: stderr ---" -ForegroundColor Yellow
        Get-Content $errLog -Tail 50 -ErrorAction SilentlyContinue
        throw "PyInstaller falló para $Tag (exit $($proc.ExitCode))"
    }
}

function Copy-Tree([string]$Source, [string]$Destination) {
    if (-not (Test-Path $Source)) { return $false }
    New-Item -ItemType Directory -Force -Path $Destination | Out-Null
    & robocopy $Source $Destination /E /NFL /NDL /NJH /NJS /NP > $null
    if ($LASTEXITCODE -ge 8) { throw "robocopy falló ($LASTEXITCODE): $Source -> $Destination" }
    return $true
}

New-Item -ItemType Directory -Force -Path $Work, $Spec | Out-Null

if (-not (Test-Path $Python)) { throw "Falta el venv: $Python" }
Ensure-TrayDeps
Ensure-PyInstaller

$target = Join-Path $Dist "launcher"
if (Test-Path $target) { Remove-Item $target -Recurse -Force }
$produced = Join-Path $Dist "RanchGeekBilling"
if (Test-Path $produced) { Remove-Item $produced -Recurse -Force }

$argsList = @(
    "--noconfirm", "--clean", "--onedir", "--windowed", "--noupx",
    "--name", "RanchGeekBilling",
    "--version-file", (Join-Path $Installer "version\launcher.txt"),
    "--icon", (Join-Path $Installer "assets\ranchgeek.ico"),
    "--distpath", $Dist, "--workpath", (Join-Path $Work "launcher"),
    "--specpath", $Spec,
    "--add-data", ((Join-Path $Installer "assets\ranchgeek.ico") + ";."),
    "--hidden-import", "pystray._win32",
    "--collect-submodules", "pystray",
    (Join-Path $Installer "launcher\launcher.py")
)

Write-Step "Compilando launcher todo-en-uno (onedir, ventana)"
Invoke-PyInstaller $argsList "launcher"

if (-not (Test-Path $produced)) { throw "PyInstaller no generó $produced" }
if (Test-Path $target) { Remove-Item $target -Recurse -Force }
Move-Item $produced $target
if (-not (Test-Path (Join-Path $target "ranchgeek.ico"))) {
    Copy-Item (Join-Path $Installer "assets\ranchgeek.ico") (Join-Path $target "ranchgeek.ico") -Force
}

if (-not $NoAssemble) {
    $serverOut = Join-Path $Dist "servidor"
    $adminOut = Join-Path $Dist "administrador"
    if ((Test-Path $serverOut) -and (Test-Path $adminOut)) {
        Write-Step "Armando paquete Servidor\ + Administrador\ junto al launcher"
        Copy-Tree $serverOut (Join-Path $target "Servidor") | Out-Null
        Copy-Tree $adminOut (Join-Path $target "Administrador") | Out-Null
    } else {
        Write-Host "  Aviso: faltan los builds servidor/administrador; launcher sin ensamblar." -ForegroundColor Yellow
    }
}

$exe = Join-Path $target "RanchGeekBilling.exe"
$size = [Math]::Round((Get-ChildItem $target -Recurse -File | Measure-Object Length -Sum).Sum / 1MB, 1)
Write-Host ""
Write-Host "== Resultado" -ForegroundColor Cyan
Write-Host "  launcher          $exe  total=$size MB"
Write-Host "  estructura        $target\Servidor, $target\Administrador"
Write-Host "  (sin instalar, sin firmar)"
exit 0
