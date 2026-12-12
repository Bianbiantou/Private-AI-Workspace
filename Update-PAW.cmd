@echo off
setlocal
cd /d "%~dp0"
node "%~dp0scripts\update-frontend.mjs"
if errorlevel 1 (
  pause
  exit /b 1
)
pause
