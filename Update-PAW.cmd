@echo off
setlocal
cd /d "%~dp0"
if /i "%~1"=="--check" (
  node "%~dp0scripts\update-frontend.mjs" --check
  if errorlevel 1 exit /b 1
  exit /b 0
)
node "%~dp0scripts\update-frontend.mjs"
if errorlevel 1 (
  pause
  exit /b 1
)
pause
