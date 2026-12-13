@echo off
title AI-WarRoom Launcher
cd /d "%~dp0"

set "PORT=7890"
set "URL=http://127.0.0.1:%PORT%"

if not defined PYTHON (
    where py >nul 2>nul && set "PYTHON=py -3"
)
if not defined PYTHON (
    where python >nul 2>nul && set "PYTHON=python"
)
if not defined PYTHON (
    echo [ERROR] Python 3.12+ not found. Install it from https://www.python.org/downloads/
    echo         or set PYTHON to your python.exe path.
    pause
    exit /b 1
)

powershell -NoProfile -Command "try { $r = Invoke-WebRequest -UseBasicParsing '%URL%/api/health' -TimeoutSec 2; if ($r.StatusCode -eq 200) { exit 0 } else { exit 1 } } catch { exit 1 }"
if errorlevel 1 (
    echo Starting AI-WarRoom server on %URL% ...
    start "AI-WarRoom Server" /min cmd /c "%PYTHON% server.py"
    timeout /t 2 >nul
) else (
    echo AI-WarRoom server is already running.
)

set "EDGE_EXE=%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
if not exist "%EDGE_EXE%" set "EDGE_EXE=%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"
set "CHROME_EXE=%ProgramFiles%\Google\Chrome\Application\chrome.exe"

if exist "%EDGE_EXE%" (
    start "" "%EDGE_EXE%" --app="%URL%"
) else if exist "%CHROME_EXE%" (
    start "" "%CHROME_EXE%" --app="%URL%"
) else (
    start "" "%URL%"
)
