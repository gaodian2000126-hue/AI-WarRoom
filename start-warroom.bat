@echo off
chcp 65001 >nul
title AI-WarRoom
cd /d "%~dp0"

if not defined PYTHON (
    where py >nul 2>nul && set "PYTHON=py -3"
)
if not defined PYTHON (
    where python >nul 2>nul && set "PYTHON=python"
)
if not defined PYTHON (
    echo [ERROR] Python 3.11+ not found. Install it from https://www.python.org/downloads/
    echo         or set PYTHON to your python.exe path.
    pause
    exit /b 1
)

echo Starting AI-WarRoom (local-only) and opening browser...
echo Press Ctrl+C in this window to stop the server.
%PYTHON% server.py --open
pause
