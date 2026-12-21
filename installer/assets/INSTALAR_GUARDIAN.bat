@echo off
REM Instala el guardian que repara el Shell si el cliente no esta instalado.
schtasks /create /tn "RanchGeek Reparar Shell" /tr "cmd.exe /c \"C:\ProgramData\RanchGeek\GUARDIAN_SHELL.bat\"" /sc onstart /ru SYSTEM /rl HIGHEST /f
exit /b 0
