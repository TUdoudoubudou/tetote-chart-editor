@echo off
chcp 936 >nul
cd /d "%~dp0"
title Tetote 谱面编辑器

if not exist "editor_server.py" goto nofile

set "PY="
where python >nul 2>nul
if not errorlevel 1 set "PY=python"
if defined PY goto run

where py >nul 2>nul
if not errorlevel 1 set "PY=py -3"
if defined PY goto run

echo.
echo   [!] 没有找到 Python 3
echo       请先安装 Python 3: https://www.python.org/downloads/
echo       安装时勾选 "Add python.exe to PATH"，装完再双击本文件。
echo.
pause
exit /b 1

:nofile
echo.
echo   [!] 缺少 editor_server.py，请把整个「谱面编辑器」文件夹一起复制出来。
echo.
pause
exit /b 1

:run
rem 清理上一次残留的编辑器服务器，避免多个进程抢占 8777 端口加载旧文件
for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":8777" ^| findstr "LISTENING"') do (
  taskkill /F /PID %%a >nul 2>&1
)
timeout /t 1 >nul
start "Tetote chart server" /min cmd /k %PY% editor_server.py 8777
timeout /t 2 >nul
rem 带随机参数打开，强制浏览器加载最新的 index.html / app.js（防缓存）
start "" "http://127.0.0.1:8777/index.html?reload=%RANDOM%"
exit /b 0
