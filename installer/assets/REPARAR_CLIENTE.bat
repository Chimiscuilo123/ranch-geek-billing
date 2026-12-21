@echo off
REM ============================================================================
REM  REPARAR_CLIENTE.bat — deja Windows usable en una PC con el cliente trabado
REM  Uso manual:   REPARAR_CLIENTE.bat
REM  Uso remoto:   cmd /c "C:\RanchGeekCliente\Cliente\REPARAR_CLIENTE.bat"
REM ============================================================================
setlocal
set "KEY=HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon"
set "META=HKLM\Software\Ranch-Geek\Billing"
set "CLIENTDIR=%~dp0"

echo [1/7] Cerrando cliente, vigilante e instalador...
schtasks /End /TN "RanchGeekClienteWatchdog" >nul 2>&1
schtasks /Change /TN "RanchGeekClienteWatchdog" /DISABLE >nul 2>&1
taskkill /F /IM "RanchGeekCliente.exe" >nul 2>&1
taskkill /F /IM "RanchGeek-Setup.exe" >nul 2>&1
taskkill /F /IM "is-RGSetup.tmp" >nul 2>&1

echo [2/7] Restaurando el arranque (Userinit)...
set "BACKUP="
for /f "tokens=2,*" %%A in ('reg query "%META%" /v UserinitBackup 2^>nul ^| findstr /i "UserinitBackup"') do set "BACKUP=%%B"
if defined BACKUP (
    reg add "%KEY%" /v Userinit /t REG_SZ /d "%BACKUP%" /f >nul
    echo     Userinit restaurado al valor original.
) else (
    reg add "%KEY%" /v Userinit /t REG_SZ /d "C:\Windows\system32\userinit.exe," /f >nul
    echo     Userinit restaurado al valor de fabrica.
)

echo [3/7] Desactivando el auto-logon...
reg add "%KEY%" /v AutoAdminLogon /t REG_SZ /d "0" /f >nul
reg add "%KEY%" /v DefaultPassword /t REG_SZ /d "" /f >nul

echo [4/7] Limpiando bloqueos de actualizacion...
if exist "%LOCALAPPDATA%\RanchGeekBilling\update.lock" del /f /q "%LOCALAPPDATA%\RanchGeekBilling\update.lock" >nul 2>&1
if exist "%CLIENTDIR%logs\ui_failed.flag" del /f /q "%CLIENTDIR%logs\ui_failed.flag" >nul 2>&1

echo [5/7] Habilitando el vigilante otra vez...
schtasks /Change /TN "RanchGeekClienteWatchdog" /ENABLE >nul 2>&1

echo [6/7] Asegurando el escritorio de Windows...
start "" "explorer.exe"

echo [7/7] Listo. La PC queda usable con Windows normal.
echo     Si queres volver a probar el cliente: "%CLIENTDIR%RanchGeekCliente.exe"
echo     (se vuelve a enganchar al iniciar sesion la proxima vez que se instale)
exit /b 0
