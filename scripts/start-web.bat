@echo off
chcp 65001 >nul
cd /d "%~dp0\.."
title 旅途 · Fluid Travel 网页/局域网模式

python "%~dp0launch.py" %*
if errorlevel 1 pause
