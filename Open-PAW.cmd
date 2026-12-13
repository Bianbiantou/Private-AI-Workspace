@echo off
setlocal
cd /d "%~dp0"
set "pawMode="
if /i "%~1"=="--setup" set "pawMode=--setup"
if /i "%~1"=="--ssh" set "pawMode=--ssh"
node "%~dp0scripts\connect.mjs" %pawMode%
set "result=%errorlevel%"
if errorlevel 1 pause
exit /b %result%
