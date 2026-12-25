@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js 24 or newer is needed: https://nodejs.org & pause & exit /b 1)
node -e "process.exit(Number(process.versions.node.split(String.fromCharCode(46))[0]) < 24 ? 1 : 0)" || (echo Node.js 24 or newer is needed. Installed: & node --version & pause & exit /b 1)
call npm ci || (echo Installation failed. & pause & exit /b 1)
echo.
echo Installed. Next: start.bat
if not "%~1"=="nopause" pause
