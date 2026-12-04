@echo off
setlocal
cd /d "%~dp0"
set PGCLIENTENCODING=UTF8

echo ==========================================================
echo   Sismografo con alerta - Instalacion de la base de datos
echo ==========================================================
echo.

rem --- 1. Buscar psql (en el PATH o en la carpeta normal de instalacion) ---
set "PSQL="
where psql >nul 2>nul
if not errorlevel 1 set "PSQL=psql"
if defined PSQL goto :hay_psql
for %%v in (19 18 17 16 15 14 13) do (
    if exist "C:\Program Files\PostgreSQL\%%v\bin\psql.exe" (
        set "PSQL=C:\Program Files\PostgreSQL\%%v\bin\psql.exe"
        goto :hay_psql
    )
)
echo No encontre psql.exe. Revisen que PostgreSQL este instalado
echo o usen pgAdmin siguiendo el archivo LEEME.txt.
goto :fin

:hay_psql
echo Usando: %PSQL%
echo.

rem --- 2. Clave del usuario postgres (la que pusieron al instalar PostgreSQL) ---
set /p PGPASSWORD=Escriba la clave del usuario postgres y presione Enter:
echo.

rem --- 3. Crear la base sismografo si no existe ---
"%PSQL%" -U postgres -h localhost -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname='sismografo'" > "%TEMP%\sismo_existe.txt"
if errorlevel 1 (
    echo No me pude conectar a PostgreSQL. Revisen la clave y que el servicio este encendido.
    goto :fin
)
findstr "1" "%TEMP%\sismo_existe.txt" >nul
if errorlevel 1 (
    echo [1/3] Creando la base de datos sismografo...
    "%PSQL%" -U postgres -h localhost -d postgres -c "CREATE DATABASE sismografo"
    if errorlevel 1 goto :error
) else (
    echo [1/3] La base de datos sismografo ya existe.
)

rem --- 4. Crear tablas, vistas y datos iniciales ---
echo [2/3] Creando tablas y vistas (01_esquema.sql)...
"%PSQL%" -U postgres -h localhost -d sismografo -q -v ON_ERROR_STOP=1 -f "01_esquema.sql"
if errorlevel 1 goto :error
echo       Listo.
echo.

rem --- 5. Datos de prueba (opcional) ---
set "RESP=n"
set /p RESP=[3/3] Cargar datos de prueba de la simulacion? Borra lecturas y eventos existentes (s/n):
if /i "%RESP%"=="s" (
    "%PSQL%" -U postgres -h localhost -d sismografo -q -v ON_ERROR_STOP=1 -f "02_datos_prueba.sql"
    if errorlevel 1 goto :error
) else (
    echo       Se omitieron los datos de prueba.
)

echo.
echo ==========================================================
echo   Base de datos lista. Usuario del dashboard: admin
echo   Clave inicial: contra123  (cambienla antes de la demo)
echo ==========================================================
goto :fin

:error
echo.
echo Hubo un error. Lean el mensaje de arriba.

:fin
set "PGPASSWORD="
echo.
pause
