# Desactiva el auto-logon y borra la cuenta solo si la creó el instalador.
$ErrorActionPreference = 'SilentlyContinue'
$winlogon = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'
$meta = 'HKLM:\Software\Ranch-Geek\Billing'

Set-ItemProperty -Path $winlogon -Name AutoAdminLogon -Value '0'
Set-ItemProperty -Path $winlogon -Name DefaultPassword -Value ''
Set-ItemProperty -Path $winlogon -Name DefaultUserName -Value ''
Set-ItemProperty -Path $winlogon -Name DefaultDomainName -Value ''

$user = (Get-ItemProperty -Path $meta -Name AutologonUser).AutologonUser
$created = (Get-ItemProperty -Path $meta -Name AutologonCreated).AutologonCreated

if ($user -and $created -eq 1) {
    Remove-LocalUser -Name $user -ErrorAction SilentlyContinue
    Write-Output "AUTOLOGON: cuenta $user eliminada"
}

Remove-ItemProperty -Path $meta -Name AutologonUser -ErrorAction SilentlyContinue
Remove-ItemProperty -Path $meta -Name AutologonEnabled -ErrorAction SilentlyContinue
Remove-ItemProperty -Path $meta -Name AutologonCreated -ErrorAction SilentlyContinue
Write-Output 'AUTOLOGON: desactivado'
