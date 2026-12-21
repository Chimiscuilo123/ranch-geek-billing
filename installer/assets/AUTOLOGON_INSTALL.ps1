# Activa el auto-logon de Windows con una cuenta local para el cliente.
# Uso: AUTOLOGON_INSTALL.ps1 [-User RanchGeek]
param(
    [string]$User = 'RanchGeek'
)

$ErrorActionPreference = 'Stop'
$winlogon = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'
$meta = 'HKLM:\Software\Ranch-Geek\Billing'

# Contraseña aleatoria (no se muestra; queda en el registro del producto)
$bytes = New-Object 'System.Byte[]' 12
[System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
$pwd = 'RG' + ([System.BitConverter]::ToString($bytes) -replace '-', '') + 'k9'
$pwd = $pwd.Substring(0, [Math]::Min(20, $pwd.Length))

$created = 0
$existing = Get-LocalUser -Name $User -ErrorAction SilentlyContinue
if ($existing) {
    # Ya existía: se le actualiza la contraseña para el auto-logon
    $secure = ConvertTo-SecureString $pwd -AsPlainText -Force
    Set-LocalUser -Name $User -Password $secure -PasswordNeverExpires $true
    Write-Output "AUTOLOGON: usuario $User ya existía (contraseña actualizada)"
} else {
    $secure = ConvertTo-SecureString $pwd -AsPlainText -Force
    New-LocalUser -Name $User -Password $secure -PasswordNeverExpires $true `
        -AccountNeverExpires -Description 'Cuenta del cliente Ranch-Geek' | Out-Null
    $created = 1
    Write-Output "AUTOLOGON: usuario $User creado"
}

# Nunca administrador: solo Usuarios
try { Add-LocalGroupMember -Group 'Usuarios' -Member $User -ErrorAction SilentlyContinue } catch {}
try { Add-LocalGroupMember -Group 'Users' -Member $User -ErrorAction SilentlyContinue } catch {}

Set-ItemProperty -Path $winlogon -Name AutoAdminLogon -Value '1'
Set-ItemProperty -Path $winlogon -Name DefaultUserName -Value $User
Set-ItemProperty -Path $winlogon -Name DefaultDomainName -Value $env:COMPUTERNAME
Set-ItemProperty -Path $winlogon -Name DefaultPassword -Value $pwd

New-Item -Path $meta -Force | Out-Null
Set-ItemProperty -Path $meta -Name AutologonUser -Value $User
Set-ItemProperty -Path $meta -Name AutologonEnabled -Value 1 -Type DWord
Set-ItemProperty -Path $meta -Name AutologonCreated -Value $created -Type DWord

Write-Output "AUTOLOGON: activado para $env:COMPUTERNAME\$User (creado=$created)"
