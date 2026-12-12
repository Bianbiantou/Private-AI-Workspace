@echo off
setlocal
cd /d "%~dp0"
set "PAW_PORT=4310"
if exist "%LOCALAPPDATA%\Programs\OpenAI\Codex\bin\codex.exe" set "PATH=%PATH%;%LOCALAPPDATA%\Programs\OpenAI\Codex\bin"
node "%~dp0scripts\open-personal.mjs"
if errorlevel 1 pause
