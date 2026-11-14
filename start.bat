@echo off
rem Starts the clipper review UI on http://localhost:8765 and opens the browser.
rem Close this window (or press Ctrl+C) to stop clipper.
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start.ps1" %*
set RC=%ERRORLEVEL%
if not "%RC%"=="0" pause
exit /b %RC%
