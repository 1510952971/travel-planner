@echo off
cd /d "%~dp0\.."
python "%~dp0build_pc.py"
if errorlevel 1 pause
