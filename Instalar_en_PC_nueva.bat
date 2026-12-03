@echo off
title Instalador - Gestor de Recibos de Sueldo
cd /d "%~dp0"

echo =============================================================
echo   INSTALADOR - Gestor de Recibos de Sueldo
echo =============================================================
echo.

set "PATH=C:\Program Files\nodejs;%PATH%"

where node >nul 2>nul
if not errorlevel 1 goto HAS_NODE

echo [1/3] Node.js no esta instalado. Intentando instalar automaticamente con winget...
where winget >nul 2>nul
if errorlevel 1 goto MANUAL_NODE

winget install --id OpenJS.NodeJS.LTS --exact --accept-package-agreements --accept-source-agreements
set "PATH=C:\Program Files\nodejs;%PATH%"

where node >nul 2>nul
if not errorlevel 1 goto HAS_NODE

:MANUAL_NODE
echo.
echo [ATENCION] No se pudo instalar Node.js automaticamente.
echo 1. Descarga Node.js LTS desde: https://nodejs.org/
echo 2. Instalalo haciendo clic en Siguiente hasta finalizar.
echo 3. Cuando termine, volve a hacer doble clic en Instalar_en_PC_nueva.bat
echo.
start https://nodejs.org/
pause
exit /b 1

:HAS_NODE
echo [1/3] Node.js detectado correctamente:
node -v
echo.

echo [2/3] Instalando librerias de la aplicacion - puede demorar 30 segundos...
set "PUPPETEER_SKIP_DOWNLOAD=true"
set "PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=true"
call npm.cmd install
if errorlevel 1 (
  echo.
  echo [ERROR] Hubo un problema instalando las librerias. Verifica que haya internet y reintenta.
  pause
  exit /b 1
)

echo.
echo [3/3] Creando acceso directo en el Escritorio...
powershell -NoProfile -Command "$ws = New-Object -ComObject WScript.Shell; $desk = [Environment]::GetFolderPath('Desktop'); $dir = (Get-Location).Path; $sc = $ws.CreateShortcut((Join-Path $desk 'Gestor de Recibos.lnk')); $sc.TargetPath = 'wscript.exe'; $sc.Arguments = '\"' + (Join-Path $dir 'Iniciar_App.vbs') + '\"'; $sc.WorkingDirectory = $dir; $ico = Join-Path $dir 'assets\icon.ico'; if (Test-Path $ico) { $sc.IconLocation = $ico } else { $sc.IconLocation = 'shell32.dll,70' }; $sc.Save()"

echo.
echo =============================================================
echo   INSTALACION COMPLETA!
echo   Ya tenes el icono "Gestor de Recibos" en tu Escritorio.
echo   Se abre en ventana propia sin ventanas de CMD ni PowerShell.
echo =============================================================
echo.
echo Presiona una tecla para abrir la aplicacion ahora...
pause >nul
start "" wscript.exe "%~dp0Iniciar_App.vbs"
