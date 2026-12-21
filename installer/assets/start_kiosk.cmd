@echo off
REM Arranque del cliente. Se lanza ANTES que Explorer; Explorer abre pocos segundos despues.
setlocal
set "EXE=C:\RanchGeek\Cliente\RanchGeekCliente.exe"
if exist "%EXE%" (
  start "" "%EXE%" --watchdog
) else (
  goto :explorer
)
REM ping funciona sin consola (timeout falla en el contexto del shell)
ping -n 4 127.0.0.1 >nul 2>&1

:explorer
start "" "%windir%\explorer.exe"
exit /b 0
