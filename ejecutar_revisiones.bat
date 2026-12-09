@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ========================================================================
echo   AUTOMATIZACION APP_REVISIONES
echo ========================================================================
echo.
echo Fecha: %date% %time%
echo.

echo [PASO 1/3] Ejecutando pipeline...
python pipeline_unificado.py

if errorlevel 1 (
    echo.
    echo ERROR: El pipeline fallo. No se hara push.
    pause
    exit /b 1
)

echo.
echo [PASO 2/3] Preparando datos para Git...
git add dashboard/data/

git diff --cached --quiet
if errorlevel 1 (
    echo Cambios detectados. Preparando commit...
    git commit -m "data: actualizar revisiones %date% %time%"

    echo.
    echo [PASO 3/3] Sincronizando y subiendo a GitHub...
    git pull origin main --no-rebase --no-edit
    git push origin main

    if errorlevel 1 (
        echo.
        echo ERROR: Fallo el push.
    ) else (
        echo.
        echo ========================================================================
        echo   EXITO! Datos en GitHub y Netlify actualizandose.
        echo ========================================================================
    )
) else (
    echo.
    echo No hay cambios nuevos en los CSVs.
)

echo.

