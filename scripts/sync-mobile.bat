@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0.."
python scripts\prepare_mobile_web.py
if errorlevel 1 exit /b 1
if exist "node_modules\@capacitor\cli" (
  call npx.cmd cap sync android
) else (
  echo [INFO] 请先安装依赖: npm.cmd install
)
pause
