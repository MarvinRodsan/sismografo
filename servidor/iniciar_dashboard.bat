@echo off
title Sismografo - servidor del dashboard
cd /d "%~dp0"

rem Busca el Python del entorno virtual (.venv) en las carpetas de arriba
set "PY=python"
if exist "..\.venv\Scripts\python.exe" set "PY=..\.venv\Scripts\python.exe"
if exist "..\..\.venv\Scripts\python.exe" set "PY=..\..\.venv\Scripts\python.exe"

echo.
echo  Servidor del sismografo
echo  Dashboard: http://localhost:5000
echo  NO cierres esta ventana mientras uses el dashboard.
echo  Para apagarlo: Ctrl+C o cierra la ventana.
echo.

start "" /min cmd /c "timeout /t 4 >nul & start http://localhost:5000"
"%PY%" -u app.py

echo.
echo  El servidor se detuvo. Revisa los mensajes de arriba.
pause
