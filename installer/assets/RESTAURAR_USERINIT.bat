@echo off
REM Restaura el arranque de Windows si el cliente quedo enganchado en Userinit.
REM Userinit ejecuta userinit.exe y LUEGO lo que figure despues de la coma.
REM Este script deja SOLO userinit.exe, sin tocar el Shell (Explorer).
setlocal enabledelayedexpansion
set "KEY=HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon"
set "EXE=userinit.exe"

for /f "tokens=2,*" %%A in ('reg query "%KEY%" /v Userinit 2^>nul ^| findstr /i "Userinit"') do set "CURRENT=%%B"

if "%CURRENT%"=="" (
  reg add "%KEY%" /v Userinit /t REG_SZ /d "C:\Windows\system32\userinit.exe," /f >nul
  echo Userinit estaba vacio: se restauro el valor de fabrica.
  exit /b 0
)

echo Valor actual: %CURRENT%
reg add "%KEY%" /v Userinit /t REG_SZ /d "C:\Windows\system32\userinit.exe," /f >nul
reg delete "HKLM\Software\Ranch-Geek\Billing" /v UserinitBackup /f >nul 2>&1
echo Arranque restaurado: solo userinit.exe. Reinicia el equipo.
exit /b 0
