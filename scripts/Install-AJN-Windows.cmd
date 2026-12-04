@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-local-windows-pilot.ps1"
set "AJN_SETUP_CODE=%ERRORLEVEL%"
if not "%AJN_SETUP_CODE%"=="0" pause
exit /b %AJN_SETUP_CODE%
