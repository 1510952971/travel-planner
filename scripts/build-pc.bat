@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0.."
set "PATH=%USERPROFILE%\.cargo\bin;%PATH%"

echo [1/2] 编译 Tauri 原生桌面程序与标准安装包...
call npm.cmd run tauri:build
if errorlevel 1 (
  echo [ERROR] 编译失败，请检查上方日志（需安装 Node.js、Rust 与 VS C++ Build Tools）。
  pause
  exit /b 1
)

echo [2/2] 整理安装包到 release\ 目录...
if not exist "release" mkdir "release"
copy /Y "src-tauri\target\release\fluid-travel.exe" "release\" >nul
for %%F in ("src-tauri\target\release\bundle\nsis\*.exe") do copy /Y "%%F" "release\" >nul
for %%F in ("src-tauri\target\release\bundle\msi\*.msi") do copy /Y "%%F" "release\" >nul

echo.
echo [OK] 编译完成，产物已汇总至 %CD%\release\ :
dir /B "release"
pause
