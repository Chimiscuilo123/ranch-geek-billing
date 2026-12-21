@echo off
REM Guardian: si el cliente no existe, devuelve el Shell a explorer.exe.
if exist "%~dp0..\Cliente\RanchGeekCliente.exe" exit /b 0
if exist "C:\RanchGeekCliente\Cliente\RanchGeekCliente.exe" exit /b 0
if exist "C:\RanchGeek\Cliente\RanchGeekCliente.exe" exit /b 0
reg add "HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon" /v Shell /t REG_SZ /d explorer.exe /f
