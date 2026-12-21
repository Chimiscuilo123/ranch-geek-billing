# Actualización remota del cliente Ranch-Geek.
#
# Se ejecuta desde la tarea programada "RanchGeekClienteUpdate" (con privilegios
# elevados y sin UAC) o, si la tarea no está, a mano:
#     powershell -NoProfile -ExecutionPolicy Bypass -File client_update.ps1
#
# Todo queda en <cliente>\logs\update.log y, si algo falla, se muestra una
# ventana con el error (antes la ventana se cerraba sin decir nada).

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

# La tarea puede abrir una consola de PowerShell; se oculta enseguida para que
# no quede la ventana negra encima del cliente durante la actualización.
try {
    Add-Type -Namespace RG -Name Consola -MemberDefinition @'
[DllImport("user32.dll")] public static extern IntPtr GetConsoleWindow();
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
'@ -ErrorAction Stop
    $consola = [RG.Consola]::GetConsoleWindow()
    if ($consola -ne [IntPtr]::Zero) { [RG.Consola]::ShowWindow($consola, 0) | Out-Null }
} catch { }

$clientDir = Split-Path -Parent $PSCommandPath          # {app}\Cliente
$appRoot = Split-Path -Parent $clientDir                # {app}
$localDir = Join-Path $env:LOCALAPPDATA 'RanchGeekBilling'
$logDir = Join-Path $clientDir 'logs'
$logPath = Join-Path $logDir 'update.log'
$metaPath = Join-Path $localDir 'update.json'
$lockPath = Join-Path $localDir 'update.lock'
$destDir = Join-Path $localDir 'updates'
$setup = Join-Path $destDir 'RanchGeek-Setup.exe'
$clientExe = Join-Path $clientDir 'RanchGeekCliente.exe'

function Write-Log([string]$message) {
    $line = "$(Get-Date -Format o) $message"
    try { Add-Content -LiteralPath $logPath -Value $line -Encoding UTF8 } catch { }
    try { Write-Host $line } catch { }
}

function Show-Alert([string]$title, [string]$message) {
    # La ventana de la tarea no tiene consola visible al terminar: el error se
    # muestra en un cuadro de diálogo para que se pueda leer y reportar.
    try {
        Add-Type -AssemblyName System.Windows.Forms -ErrorAction Stop
        [System.Windows.Forms.MessageBox]::Show(
            $message + "`r`n`r`nRegistro: $logPath",
            $title,
            [System.Windows.Forms.MessageBoxButtons]::OK,
            [System.Windows.Forms.MessageBoxIcon]::Error) | Out-Null
    } catch {
        try { Write-Host "ERROR: $message" } catch { }
    }
}

function Stop-Client {
    # 1) desactivar el vigilante (si no, relanza el cliente y bloquea archivos)
    try { & schtasks.exe /End /TN 'RanchGeekClienteWatchdog' 2>$null | Out-Null } catch { }
    try { & schtasks.exe /Change /TN 'RanchGeekClienteWatchdog' /DISABLE 2>$null | Out-Null } catch { }
    # 2) matar el cliente y esperar a que libere los archivos
    # SIN /T: el árbol incluye este mismo script cuando la tarea se lanzó
    # desde el cliente, y se mataba a mitad de la actualización.
    try { & taskkill.exe /F /IM 'RanchGeekCliente.exe' 2>$null | Out-Null } catch { }
    # Si quedó un instalador anterior colgado, se termina para liberar archivos.
    try { & taskkill.exe /F /IM 'RanchGeek-Setup.exe' 2>$null | Out-Null } catch { }
    try { & taskkill.exe /F /IM 'is-RGSetup.tmp' 2>$null | Out-Null } catch { }
    for ($i = 0; $i -lt 25; $i++) {
        $alive = Get-Process -Name 'RanchGeekCliente' -ErrorAction SilentlyContinue
        if (-not $alive) { break }
        Start-Sleep -Milliseconds 200
        # SIN /T: el árbol incluye este mismo script cuando la tarea se lanzó
    # desde el cliente, y se mataba a mitad de la actualización.
    try { & taskkill.exe /F /IM 'RanchGeekCliente.exe' 2>$null | Out-Null } catch { }
    }
}

function Start-Client {
    try { & schtasks.exe /Change /TN 'RanchGeekClienteWatchdog' /ENABLE 2>$null | Out-Null } catch { }
    if (Test-Path -LiteralPath $clientExe) {
        Start-Process -FilePath $clientExe -ArgumentList '--watchdog' -WorkingDirectory $clientDir
        Write-Log 'Cliente reiniciado'
    }
}

function Close-UpdateState {
    Remove-Item -LiteralPath $lockPath -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $metaPath -Force -ErrorAction SilentlyContinue
}

$errorMessage = ''

try {
    if (-not (Test-Path -LiteralPath $logDir)) { New-Item -ItemType Directory -Force -Path $logDir | Out-Null }
    New-Item -ItemType Directory -Force -Path $destDir | Out-Null
    New-Item -ItemType File -Force -Path $lockPath | Out-Null
    Write-Log '── Actualización del cliente iniciada ──'
    Write-Log "Cliente: $clientDir"

    if (-not (Test-Path -LiteralPath $metaPath)) { throw "No existe $metaPath. La orden de actualización no llegó al cliente." }
    $meta = Get-Content -LiteralPath $metaPath -Raw | ConvertFrom-Json
    if (-not $meta.url) { throw 'update.json no tiene URL de descarga.' }

    $url = [string]$meta.url
    Write-Log "Descargando $url"

    # WebClient es mucho más rápido que Invoke-WebRequest con 180 MB en
    # PowerShell 5.1 (que se queda "colgado" sin mostrar nada).
    $downloaded = $false
    for ($attempt = 1; $attempt -le 3 -and -not $downloaded; $attempt++) {
        try {
            if (Test-Path -LiteralPath $setup) { Remove-Item -LiteralPath $setup -Force -ErrorAction SilentlyContinue }
            $sw = [System.Diagnostics.Stopwatch]::StartNew()
            $wc = New-Object System.Net.WebClient
            $wc.Headers.Add('User-Agent', 'RanchGeek-Client-Updater')
            $wc.DownloadFile($url, $setup)
            $sw.Stop()
            $mb = [math]::Round(((Get-Item -LiteralPath $setup).Length / 1MB), 1)
            Write-Log ("Descargado {0} MB en {1:N1} s" -f $mb, $sw.Elapsed.TotalSeconds)
            $downloaded = $true
        } catch {
            Write-Log "Intento $attempt/3 falló: $($_.Exception.Message)"
            if ($attempt -lt 3) { Start-Sleep -Seconds 3 }
        }
    }
    if (-not $downloaded) { throw "No se pudo descargar el instalador desde $url" }

    if ($meta.sha256) {
        $actual = (Get-FileHash -LiteralPath $setup -Algorithm SHA256).Hash.ToLowerInvariant()
        $expected = ([string]$meta.sha256).ToLowerInvariant()
        if ($actual -ne $expected) { throw "El archivo descargado no coincide. Esperado $expected, obtenido $actual" }
        Write-Log 'SHA256 verificado'
    }

    if (-not (Test-Path -LiteralPath $setup)) { throw 'El instalador no quedó en disco.' }
    $before = $null
    if (Test-Path -LiteralPath $clientExe) {
        $before = (Get-Item -LiteralPath $clientExe).LastWriteTimeUtc
    }

    Write-Log 'Cerrando el cliente antes de instalar'
    Stop-Client
    Start-Sleep -Milliseconds 1200

    Write-Log 'Ejecutando el instalador en modo silencioso'
    $installArgs = @(
        '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/NOCLOSEAPPLICATIONS',
        '/COMPONENTS=cliente', "/DIR=$appRoot",
        "/LOG=$logDir\install-update.log"
    )
    # OJO: con -Wait PowerShell espera también a los HIJOS del instalador. El
    # instalador arranca el cliente al terminar (que no termina nunca), así que
    # el script se quedaba colgado con la ventana abierta. Se espera solo al
    # proceso del instalador, con tope de tiempo.
    $proc = Start-Process -FilePath $setup -ArgumentList $installArgs -PassThru
    $deadline = (Get-Date).AddMinutes(6)
    while (-not $proc.HasExited -and (Get-Date) -lt $deadline) {
        Start-Sleep -Milliseconds 400
    }
    if ($proc.HasExited) {
        Write-Log "Instalador terminó con código $($proc.ExitCode)"
    } else {
        Write-Log 'AVISO: el instalador no terminó en 6 minutos; se continúa'
    }

    $after = $null
    if (Test-Path -LiteralPath $clientExe) {
        $after = (Get-Item -LiteralPath $clientExe).LastWriteTimeUtc
    }
    if (-not $after) { throw "Después de instalar no está $clientExe" }
    if ($before -and ($after -eq $before)) {
        Write-Log 'AVISO: el .exe del cliente no cambió de fecha (¿ya era la misma versión?)'
    } else {
        Write-Log 'Cliente actualizado en disco'
    }

    Close-UpdateState
    Start-Client
    Write-Log '── Actualización finalizada ──'
    exit 0
} catch {
    $errorMessage = $_.Exception.Message
    Write-Log "ERROR: $errorMessage"
    Close-UpdateState
    Start-Client
    Show-Alert 'Ranch-Geek · actualización del cliente' ("No se pudo actualizar el cliente.`r`n`r`n$errorMessage")
    exit 1
}
