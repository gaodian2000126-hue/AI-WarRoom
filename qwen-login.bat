@echo off
chcp 65001 >nul
if defined QWEN_HOME set "PATH=%QWEN_HOME%;%PATH%"
set "PATH=%ProgramFiles%\nodejs;%APPDATA%\npm;%PATH%"
echo ======================================================
echo   千问 Qwen Code CLI 一次性授权登录引导
echo   启动后请选择 Qwen OAuth（浏览器授权登录），
echo   如未自动弹出选择界面，可输入 /auth 回车。
echo   登录成功后即可关闭本窗口，AI-WarRoom 将自动免 API 桥接。
echo ======================================================
echo.
call qwen
pause
