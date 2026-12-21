@echo off
setlocal
cd /d "%~dp0"
title Ranch-Geek - Instalar certificado de confianza
color 0A

echo ============================================================
echo   Ranch-Geek - Certificado de confianza
echo ============================================================
echo.
echo   Esto instala el certificado de firma de Ranch-Geek en ESTA PC
echo   para que Windows reconozca los programas como "Ranch-Geek"
echo   y no como "editor desconocido".
echo.

net session >nul 2>&1
if errorlevel 1 (
    echo  ERROR: este archivo necesita permisos de administrador.
    echo  Cerrá esta ventana, clic derecho sobre el archivo y elegí
    echo  "Ejecutar como administrador".
    echo.
    pause
    exit /b 1
)

if not exist "ranchgeek-codesign.cer" (
    echo  ERROR: falta el archivo ranchgeek-codesign.cer al lado de este .bat.
    echo.
    pause
    exit /b 1
)

echo  [1/2] Agregando a "Entidades de certificación raíz de confianza"...
certutil -addstore -f Root "ranchgeek-codesign.cer" >nul
if errorlevel 1 (
    echo  Fallo el paso 1.
    pause
    exit /b 1
)

echo  [2/2] Agregando a "Editores de confianza"...
certutil -addstore -f "TrustedPublisher" "ranchgeek-codesign.cer" >nul
if errorlevel 1 (
    echo  Fallo el paso 2.
    pause
    exit /b 1
)

echo.
echo ============================================================
echo   Listo. Ahora los programas de Ranch-Geek figuran como
echo   firmados por "Ranch-Geek Code Signing".
echo.
echo   OJO: si Windows/Chrome ya mostro un aviso por un archivo
echo   descargado antes, volve a descargarlo/copiarlo despues de
echo   ejecutar esto.
echo ============================================================
echo.
pause
