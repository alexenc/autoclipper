@echo off
rem One-time setup for clipper. Extra options are passed through, e.g.:
rem   setup.bat -SkipModel     setup.bat -Cpu     setup.bat -Football     setup.bat -DryRun
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\setup.ps1" %*
set RC=%ERRORLEVEL%
echo.
pause
exit /b %RC%
