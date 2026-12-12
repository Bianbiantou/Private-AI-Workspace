@echo off
setlocal
cd /d "%~dp0"
node "%~dp0scripts\connect.mjs"
if errorlevel 1 pause
