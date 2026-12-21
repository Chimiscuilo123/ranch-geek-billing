@echo off
REM Restaura el shell normal de Windows (explorer.exe).
REM Usar si el cliente no arranca y la PC queda sin escritorio.
reg add "HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon" /v Shell /t REG_SZ /d explorer.exe /f
echo Shell restaurado a explorer.exe. Reinicia la PC.
pause
