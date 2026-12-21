@echo off
REM DIAGNOSTICO.bat — Informe del arranque de Ranch-Geek. Ejecutar como Administrador.
setlocal
set "OUT=%ProgramData%\RanchGeek\diagnostico.txt"
if not exist "%ProgramData%\RanchGeek" mkdir "%ProgramData%\RanchGeek" >nul 2>&1

echo ==== DIAGNOSTICO RANCH-GEEK ==== > "%OUT%"
echo Fecha: %DATE% %TIME% >> "%OUT%"
echo. >> "%OUT%"

echo --- Shell de Windows --- >> "%OUT%"
reg query "HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon" /v Shell >> "%OUT%" 2>&1

echo --- Bienvenida de Windows --- >> "%OUT%"
reg query "HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System" /v DisableStatusMessages >> "%OUT%" 2>&1

echo --- Arranque del cliente (Policies Run) --- >> "%OUT%"
reg query "HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer\Run" >> "%OUT%" 2>&1
reg query "HKLM\Software\Microsoft\Windows\CurrentVersion\Run" /v RanchGeekClienteStartup >> "%OUT%" 2>&1

echo --- Tareas programadas --- >> "%OUT%"
schtasks /query /tn "RanchGeek Boot Launcher" /v /fo LIST >> "%OUT%" 2>&1
schtasks /query /tn "RanchGeek Reparar Shell" /v /fo LIST >> "%OUT%" 2>&1

echo --- Archivos del arranque --- >> "%OUT%"
dir "C:\ProgramData\RanchGeek" >> "%OUT%" 2>&1
dir "C:\RanchGeek\Cliente\RanchGeekCliente.exe" >> "%OUT%" 2>&1

echo --- Log del lanzador --- >> "%OUT%"
if exist "%ProgramData%\RanchGeek\boot_launcher.log" type "%ProgramData%\RanchGeek\boot_launcher.log" >> "%OUT%" 2>&1

echo --- Log del overlay --- >> "%OUT%"
if exist "%ProgramData%\RanchGeek\splash_overlay.log" type "%ProgramData%\RanchGeek\splash_overlay.log" >> "%OUT%" 2>&1

echo.
echo Informe creado en:
echo   %OUT%
echo.
echo Copialo y enviadolo. Con eso se ve exactamente que falta.
pause
