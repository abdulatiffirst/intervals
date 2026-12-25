@echo off
setlocal
cd /d "%~dp0"
if not exist node_modules (call "%~dp0install.bat" nopause || exit /b 1)
echo Starting Intervals. Close this window to stop it.
if not "%~1"=="nobrowser" set INTERVALS_OPEN=1
call npm run dev
pause
