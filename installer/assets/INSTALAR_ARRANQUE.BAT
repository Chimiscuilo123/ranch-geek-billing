@echo off
REM Instala la tarea de arranque temprano (overlay + lanzamiento del cliente).
set "PS1=%~dp0..\Boot\boot_launcher.ps1"
if not exist "%PS1%" set "PS1=%~dp0boot_launcher.ps1"
schtasks /delete /tn "RanchGeek Boot Launcher" /f >nul 2>&1
schtasks /create /tn "RanchGeek Boot Launcher" /tr "powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File \"%PS1%\"" /sc onstart /ru SYSTEM /rl HIGHEST /f
exit /b 0
