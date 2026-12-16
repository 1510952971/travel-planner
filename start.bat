@echo off
chcp 65001 >nul
cd /d "%~dp0"
title 旅途 · Fluid Travel

if /I "%~1"=="--web" (
  call "%~dp0scripts\start-web.bat"
  exit /b %errorlevel%
)

if exist "%~dp0dist\FluidTravel\FluidTravel.exe" (
  start "" "%~dp0dist\FluidTravel\FluidTravel.exe" %*
  exit /b 0
)

where python >nul 2>nul
if not errorlevel 1 (
  python "%~dp0desktop\app_desktop.py" %*
  if errorlevel 1 pause
  exit /b %errorlevel%
)

where py >nul 2>nul
if not errorlevel 1 (
  py -3 "%~dp0desktop\app_desktop.py" %*
  if errorlevel 1 pause
  exit /b %errorlevel%
)

start "" "%~dp0index.html"
