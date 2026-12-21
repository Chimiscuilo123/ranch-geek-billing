# Quita el cliente de Userinit y restaura el valor original.
# Uso: USERINIT_RESTORE.ps1
$ErrorActionPreference = 'SilentlyContinue'
$key = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'
$backupKey = 'HKLM:\Software\Ranch-Geek\Billing'

$current = (Get-ItemProperty -Path $key -Name Userinit).Userinit
if (-not $current) { exit 0 }

$restored = ''
$backup = (Get-ItemProperty -Path $backupKey -Name UserinitBackup).UserinitBackup
if ($backup) {
    $restored = $backup
} else {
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
    $restored = ($parts -join ',')
}

if ($current -like '*RanchGeekCliente.exe*') {
    Set-ItemProperty -Path $key -Name Userinit -Value $restored
    Write-Output "USERINIT: restaurado a $restored"
}
Remove-ItemProperty -Path $backupKey -Name UserinitBackup -ErrorAction SilentlyContinue
Remove-ItemProperty -Path $backupKey -Name UserinitHook -ErrorAction SilentlyContinue
