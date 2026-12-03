@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ========================================================================
echo   AUTOMATIZACION APP_REVISIONES
echo ========================================================================
echo.
echo 📅 Fecha: %date% %time%
echo.

python pipeline_unificado.py

echo.
echo ========================================================================
echo   PROCESO FINALIZADO
echo ========================================================================
pause
