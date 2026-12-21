@echo off
REM Comparte la carpeta del cliente en la red como \\ESTA-PC\RanchGeekCliente
REM Sin pausas: este archivo lo ejecuta el instalador y no debe bloquearlo.
setlocal
set "CARPETA=%~dp0"
if "%CARPETA:~-1%"=="\" set "CARPETA=%CARPETA:~0,-1%"
if "%~1"=="-q" goto :quiet
echo Compartiendo "%CARPETA%" como RanchGeekCliente...
:quiet
net share RanchGeekCliente /delete >nul 2>&1
net share RanchGeekCliente="%CARPETA%" /GRANT:Everyone,READ /REMARK:"Cliente Ranch-Geek" >nul 2>&1
if errorlevel 1 (
  echo No se pudo compartir. Ejecuta como Administrador.
) else (
  echo Compartido: \\%COMPUTERNAME%\RanchGeekCliente
)
exit /b 0
