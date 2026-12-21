# Instala el arranque del cliente en Userinit (NO toca el Shell).
# Uso: USERINIT_INSTALL.ps1 -ClientExe "C:\RanchGeekCliente\Cliente\RanchGeekCliente.exe"
param(
    [Parameter(Mandatory = $true)][string]$ClientExe
)

$ErrorActionPreference = 'Stop'
$key = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'
$backupKey = 'HKLM:\Software\Ranch-Geek\Billing'

# Se engancha el arranque NATIVO si existe (pinta en milisegundos y luego
# lanza el cliente); si no, se engancha el cliente directamente.
$stub = Join-Path (Split-Path -Parent $ClientExe) 'RanchGeekBoot.exe'
if (Test-Path -LiteralPath $stub) { $ClientExe = $stub }

if (-not (Test-Path -LiteralPath $ClientExe)) {
    Write-Output "USERINIT: no existe $ClientExe"
    exit 0
}

$current = (Get-ItemProperty -Path $key -Name Userinit -ErrorAction SilentlyContinue).Userinit
if (-not $current) { $current = 'C:\Windows\system32\userinit.exe,' }

# Respaldo del valor original (solo la primera vez)
$backup = (Get-ItemProperty -Path $backupKey -Name UserinitBackup -ErrorAction SilentlyContinue).UserinitBackup
if (-not $backup) {
    New-Item -Path $backupKey -Force | Out-Null
    New-ItemProperty -Path $backupKey -Name UserinitBackup -Value $current -PropertyType String -Force | Out-Null
    Write-Output "USERINIT: respaldo guardado ($current)"
}

# Limpiar duplicados y dejar userinit.exe primero
$parts = @()
foreach ($p in ($current -split ',')) {
    $t = $p.Trim()
    if (-not $t) { continue }
    if ($t -like '*RanchGeekCliente.exe*') { continue }
    $parts += $t
}
if (-not ($parts | Where-Object { $_ -like '*userinit.exe*' })) {
    $parts = @('C:\Windows\system32\userinit.exe') + $parts
}
if (($parts -join ',') -like "*$ClientExe*") { exit 0 }

$new = ($parts -join ',') + ',' + $ClientExe
Set-ItemProperty -Path $key -Name Userinit -Value $new
# Marca para que el cliente sepa que está enganchado (diagnóstico)
Set-ItemProperty -Path $backupKey -Name UserinitHook -Value 1 -ErrorAction SilentlyContinue
Write-Output "USERINIT: $new"
