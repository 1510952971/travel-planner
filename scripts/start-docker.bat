@echo off
chcp 65001 >nul
cd /d "%~dp0\.."
title 旅途 · Fluid Travel Docker 一键启动

echo 正在构建并启动 Docker 容器 (端口 8765)...
docker compose up -d --build
if errorlevel 1 (
  echo [错误] Docker 启动失败，请确认 Docker Desktop 已运行。
  pause
  exit /b 1
)

echo [OK] 容器已就绪: http://127.0.0.1:8765
start "" "http://127.0.0.1:8765"
pause
