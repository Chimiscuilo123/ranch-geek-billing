# build_exes.ps1 — Compila Servidor / Administrador / Cliente con PyInstaller (onedir).
#
# Salida:
#   installer\build\exes\servidor\RanchGeekServidor.exe          (+ _internal\)
#   installer\build\exes\administrador\RanchGeekAdministrador.exe
#   installer\build\exes\cliente\RanchGeekCliente.exe
#
# Uso:
#   powershell -ExecutionPolicy Bypass -File .\build_exes.ps1
#   powershell -ExecutionPolicy Bypass -File .\build_exes.ps1 -Apps servidor
#
# Requiere: Python de cada .venv con PyInstaller 6.19 (el script lo instala si falta).

param(
    [ValidateSet("servidor", "administrador", "cliente")]
    [string[]]$Apps = @("servidor", "administrador", "cliente")
)

$ErrorActionPreference = "Stop"
# En PowerShell 7, el stderr de comandos nativos (PyInstaller loguea a stderr)
# no debe tratarse como error terminating.
if (Get-Variable PSNativeCommandUseErrorActionPreference -ErrorAction SilentlyContinue) {
    $PSNativeCommandUseErrorActionPreference = $false
}

$Installer = $PSScriptRoot
$Root = Split-Path -Parent $Installer            # ...\SistemaCyberCafe-WebView2
$Dist = Join-Path $Installer "build\exes"
$Work = Join-Path $Installer "build\work"
$Spec = Join-Path $Installer "build\spec"
$PyInstallerVersion = "6.19.0"

function Invoke-PyInstaller([string]$Python, [string[]]$Arguments, [string]$Tag) {
    # Se lanza como proceso aparte: el stderr de PyInstaller no debe ser
    # interpretado por PowerShell (provoca NativeCommandError y aborta el build).
    $outLog = Join-Path $Work "pyinstaller-$Tag.out.log"
    $errLog = Join-Path $Work "pyinstaller-$Tag.err.log"
    $pyArgs = @("-m", "PyInstaller") + $Arguments
    $proc = Start-Process -FilePath $Python -ArgumentList $pyArgs -WorkingDirectory $Root `
        -NoNewWindow -Wait -PassThru -RedirectStandardOutput $outLog -RedirectStandardError $errLog
    if ($proc.ExitCode -ne 0) {
        Write-Host "--- PyInstaller ${Tag}: últimas líneas de stderr ---" -ForegroundColor Yellow
        Get-Content $errLog -Tail 40 -ErrorAction SilentlyContinue
        throw "PyInstaller falló para $Tag (exit $($proc.ExitCode))"
    }
}

function Write-Step([string]$Text) {
    Write-Host ""
    Write-Host "== $Text" -ForegroundColor Cyan
}

function Ensure-PyInstaller([string]$Python) {
    & $Python -c "import PyInstaller" 2>$null
    if ($LASTEXITCODE -ne 0) {
        Write-Host "  PyInstaller no está en $Python; instalando $PyInstallerVersion ..."
        & $Python -m pip install --disable-pip-version-check "pyinstaller==$PyInstallerVersion"
        if ($LASTEXITCODE -ne 0) { throw "No se pudo instalar PyInstaller en $Python" }
    }
}

function Reset-Output([string]$Name) {
    $target = Join-Path $Dist $Name
    if (Test-Path $target) { Remove-Item $target -Recurse -Force }
    return $target
}

function Finish-Output([string]$ProducedName, [string]$Target) {
    # PyInstaller crea <dist>\<Name>\; lo renombramos a servidor/administrador/cliente.
    $produced = Join-Path $Dist $ProducedName
    if (-not (Test-Path $produced)) { throw "PyInstaller no generó $produced" }
    if (Test-Path $Target) { Remove-Item $Target -Recurse -Force }
    Move-Item $produced $Target
    return $Target
}

function Copy-Tree([string]$Source, [string]$Destination) {
    if (-not (Test-Path $Source)) { return }
    New-Item -ItemType Directory -Force -Path $Destination | Out-Null
    & robocopy $Source $Destination /E /NFL /NDL /NJH /NJS /NP > $null
    if ($LASTEXITCODE -ge 8) { throw "robocopy falló ($LASTEXITCODE): $Source -> $Destination" }
}

# .NET Framework se niega a cargar pythonnet/pywebview si la app vive en una
# unidad marcada como "zona Internet" (discos secundarios). Este .config permite
# loadFromRemoteSources; es inocuo cuando la app está en C:. Además, host/window.py
# copia pythonnet/webview al disco del sistema cuando detecta otra unidad.
function Add-RemoteSourcesConfig([string]$Dir, [string]$ExeName) {
    $config = @'
<?xml version="1.0" encoding="utf-8"?>
<configuration>
  <runtime>
    <loadFromRemoteSources enabled="true" />
  </runtime>
</configuration>
'@
    Set-Content -LiteralPath (Join-Path $Dir "$ExeName.exe.config") -Value $config -Encoding utf8
}

function Build-Server {
    $python = Join-Path $Root "Server\.venv\Scripts\python.exe"
    $entry = Join-Path $Installer "entries\server_entry.py"
    if (-not (Test-Path $python)) { throw "Falta el venv del servidor: $python" }
    Ensure-PyInstaller $python
    $out = Reset-Output "servidor"

    $argsList = @(
        "--noconfirm", "--clean", "--onedir", "--noconsole", "--noupx",
        "--name", "RanchGeekServidor",
        "--version-file", (Join-Path $Installer "version\servidor.txt"),
        "--icon", (Join-Path $Installer "assets\ranchgeek.ico"),
        "--distpath", $Dist, "--workpath", (Join-Path $Work "servidor"), "--specpath", $Spec,
        "--paths", (Join-Path $Root "Server"),
        "--hidden-import", "uvicorn.logging",
        "--hidden-import", "uvicorn.loops.auto",
        "--hidden-import", "uvicorn.lifespan.on",
        "--hidden-import", "uvicorn.protocols.http.auto",
        "--hidden-import", "uvicorn.protocols.http.h11_impl",
        "--hidden-import", "uvicorn.protocols.websockets.auto",
        "--hidden-import", "uvicorn.protocols.websockets.websockets_impl",
        "--hidden-import", "sqlalchemy.dialects.sqlite.aiosqlite",
        "--hidden-import", "aiosqlite",
    "--hidden-import", "python_multipart",
    "--collect-submodules", "multipart",
        "--hidden-import", "greenlet",
        "--hidden-import", "backend.main",
        "--hidden-import", "config",
        "--hidden-import", "backend.models.database",
        "--hidden-import", "backend.models.models",
        "--hidden-import", "backend.services.auth",
        "--hidden-import", "shared.constants",
        "--hidden-import", "shared.ntp_clock",
        "--collect-submodules", "backend",
        "--collect-submodules", "shared",
        "--collect-submodules", "sqlalchemy.dialects.sqlite",
        $entry
    )
    Write-Step "Compilando servidor (onedir, sin consola)"
    Invoke-PyInstaller $python $argsList "servidor"
    $out = Finish-Output "RanchGeekServidor" $out

    # Datos fuera de _internal: la app los busca en RANCHGEEK_HOME (carpeta del .exe).
    Copy-Tree (Join-Path $Root "Server\assets") (Join-Path $out "assets")
    Copy-Tree (Join-Path $Root "Server\static") (Join-Path $out "static")
    New-Item -ItemType Directory -Force -Path (Join-Path $out "logs") | Out-Null
    New-Item -ItemType Directory -Force -Path (Join-Path $out "static\avatars\public") | Out-Null
    return $out
}

function Build-Admin {
    $python = Join-Path $Root "Administrador\.venv\Scripts\python.exe"
    $entry = Join-Path $Installer "entries\admin_entry.py"
    if (-not (Test-Path $python)) { throw "Falta el venv del administrador: $python" }
    Ensure-PyInstaller $python
    $out = Reset-Output "administrador"

    $argsList = @(
        "--noconfirm", "--clean", "--onedir", "--windowed", "--noupx",
        "--name", "RanchGeekAdministrador",
        "--version-file", (Join-Path $Installer "version\administrador.txt"),
        "--icon", (Join-Path $Installer "assets\ranchgeek.ico"),
        "--distpath", $Dist, "--workpath", (Join-Path $Work "administrador"), "--specpath", $Spec,
        "--paths", (Join-Path $Root "Administrador"),
        "--collect-all", "webview",
        "--collect-all", "pythonnet",
        "--collect-all", "clr_loader",
        "--hidden-import", "clr",
        "--hidden-import", "webview.platforms.winforms",
        "--hidden-import", "webview.platforms.edgechromium",
        "--collect-submodules", "host",
        "--add-data", ((Join-Path $Root "Administrador\host\demo_menu.json") + ";host"),
        "--add-data", ((Join-Path $Root "Administrador\host\demo_games.json") + ";host"),
        $entry
    )
    Write-Step "Compilando administrador (onedir, ventana)"
    Invoke-PyInstaller $python $argsList "administrador"
    $out = Finish-Output "RanchGeekAdministrador" $out

    Copy-Tree (Join-Path $Root "Administrador\ui") (Join-Path $out "ui")
    Copy-Tree (Join-Path $Root "Administrador\config") (Join-Path $out "config")
    if (Test-Path (Join-Path $Root "Administrador\VERSION")) {
        Copy-Item (Join-Path $Root "Administrador\VERSION") (Join-Path $out "VERSION") -Force
    }
    # Los JSON de demo deben quedar junto al módulo host (Path(__file__).with_name).
    $internalHost = Join-Path $out "_internal\host"
    New-Item -ItemType Directory -Force -Path $internalHost | Out-Null
    foreach ($demo in @("demo_menu.json", "demo_games.json")) {
        $source = Join-Path $Root "Administrador\host\$demo"
        if (Test-Path $source) { Copy-Item $source (Join-Path $internalHost $demo) -Force }
    }
    New-Item -ItemType Directory -Force -Path (Join-Path $out "logs") | Out-Null
    Add-RemoteSourcesConfig $out "RanchGeekAdministrador"
    return $out
}

function Build-Client {
    $python = Join-Path $Root "Cliente\.venv\Scripts\python.exe"
    $entry = Join-Path $Installer "entries\client_entry.py"
    if (-not (Test-Path $python)) { throw "Falta el venv del cliente: $python" }
    Ensure-PyInstaller $python
    $out = Reset-Output "cliente"

    $argsList = @(
        "--noconfirm", "--clean", "--onedir", "--windowed", "--noupx",
        "--name", "RanchGeekCliente",
        "--version-file", (Join-Path $Installer "version\cliente.txt"),
        "--icon", (Join-Path $Installer "assets\ranchgeek.ico"),
        "--distpath", $Dist, "--workpath", (Join-Path $Work "cliente"), "--specpath", $Spec,
        "--paths", (Join-Path $Root "Cliente"),
        "--collect-all", "webview",
        "--collect-all", "pythonnet",
        "--collect-all", "clr_loader",
        "--collect-all", "pymupdf",
        "--collect-all", "fitz",
        "--collect-all", "pynput",
        "--collect-all", "mss",
        "--collect-all", "psutil",
        "--hidden-import", "clr",
        "--hidden-import", "webview.platforms.winforms",
        "--hidden-import", "webview.platforms.edgechromium",
        "--collect-submodules", "host",
        "--add-data", ((Join-Path $Root "Cliente\host\demo_menu.json") + ";host"),
        "--add-data", ((Join-Path $Root "Cliente\host\demo_games.json") + ";host"),
        $entry
    )
    Write-Step "Compilando cliente (onedir, ventana)"
    Invoke-PyInstaller $python $argsList "cliente"
    $out = Finish-Output "RanchGeekCliente" $out

    Copy-Tree (Join-Path $Root "Cliente\ui") (Join-Path $out "ui")
    Copy-Tree (Join-Path $Root "Cliente\host\demo_media") (Join-Path $out "demo_media")
    Copy-Tree (Join-Path $Root "Cliente\config") (Join-Path $out "config")
    Copy-Tree (Join-Path $Root "Cliente\remote_monitor") (Join-Path $out "remote_monitor")
    if (Test-Path (Join-Path $Root "Cliente\VERSION")) {
        Copy-Item (Join-Path $Root "Cliente\VERSION") (Join-Path $out "VERSION") -Force
    }
    # demo_api.py usa Path(__file__).with_name(...): los JSON deben quedar junto
    # al módulo host dentro de _internal para que el cliente --demo traiga 25 juegos.
    $internalHost = Join-Path $out "_internal\host"
    New-Item -ItemType Directory -Force -Path $internalHost | Out-Null
    foreach ($demo in @("demo_menu.json", "demo_games.json")) {
        $source = Join-Path $Root "Cliente\host\$demo"
        if (Test-Path $source) { Copy-Item $source (Join-Path $internalHost $demo) -Force }
    }
    New-Item -ItemType Directory -Force -Path (Join-Path $out "logs") | Out-Null
    Add-RemoteSourcesConfig $out "RanchGeekCliente"
    return $out
}

# ─────────────────────────────────────────────────────────────────────────────
New-Item -ItemType Directory -Force -Path $Dist, $Work, $Spec | Out-Null
Write-Host "Ranch-Geek — build de ejecutables (PyInstaller $PyInstallerVersion)" -ForegroundColor Green
Write-Host "  distribución: $Root"
Write-Host "  salida:       $Dist"

$built = @()
try {
    if ($Apps -contains "servidor") { $built += (Build-Server) }
    if ($Apps -contains "administrador") { $built += (Build-Admin) }
    if ($Apps -contains "cliente") { $built += (Build-Client) }
}
catch {
    Write-Host ""
    Write-Host "BUILD FALLÓ: $($_.Exception.Message)" -ForegroundColor Red
    exit 1
}

Write-Step "Resultado"
$fail = $false
foreach ($dir in $built) {
    $name = Split-Path $dir -Leaf
    $exe = Get-ChildItem $dir -Filter "RanchGeek*.exe" -File -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $exe) {
        Write-Host "  FALTA ejecutable en $dir" -ForegroundColor Red
        $fail = $true
        continue
    }
    $sizeMb = [Math]::Round($exe.Length / 1MB, 1)
    $totalMb = [Math]::Round(((Get-ChildItem $dir -Recurse -File | Measure-Object Length -Sum).Sum) / 1MB, 1)
    Write-Host ("  {0,-16} {1,-30} exe={2:N1} MB  total={3:N1} MB" -f $name, $exe.Name, $sizeMb, $totalMb) -ForegroundColor Green
}

if ($fail) { exit 1 }
Write-Host ""
Write-Host "Listo. Los onedir quedaron en $Dist" -ForegroundColor Green
exit 0








