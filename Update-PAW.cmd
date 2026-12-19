@echo off
setlocal
cd /d "%~dp0"
if /i "%~1"=="--check" goto check
if /i "%~1"=="--wait" (
  node "%~dp0scripts\update-frontend.mjs" --wait
) else (
  node "%~dp0scripts\update-frontend.mjs"
)
set "result=%errorlevel%"
pause
exit /b %result%

:check
node "%~dp0scripts\update-frontend.mjs" --check
exit /b %errorlevel%
