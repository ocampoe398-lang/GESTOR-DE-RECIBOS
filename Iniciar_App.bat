@echo off
title Gestor de Recibos de Sueldo
cd /d "%~dp0"

set "PATH=C:\Program Files\nodejs;%PATH%"

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] No se encontro Node.js en el sistema.
  pause
  exit /b 1
)

for /f "tokens=5" %%a in ('netstat -aon ^| findstr ":3456 " ^| findstr "LISTENING"') do taskkill /F /T /PID %%a >nul 2>nul

echo Iniciando Gestor de Recibos de Sueldo...
echo Abriendo el navegador en http://localhost:3456
echo No cierres esta ventana mientras uses la aplicacion.
echo.

start "" cmd /c "timeout /t 2 /nobreak >nul && start http://localhost:3456"
node server.js
pause
