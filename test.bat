@echo off
setlocal
cd /d "%~dp0"
if not exist node_modules (call "%~dp0install.bat" nopause || exit /b 1)
call npm run check || (echo. & echo SOME CHECKS FAILED. & pause & exit /b 1)
call npm run build || (echo. & echo THE BUILD FAILED. & pause & exit /b 1)
call npm run test:e2e || (echo. & echo SOME BROWSER TESTS FAILED. & pause & exit /b 1)
echo.
echo Everything passed.
if not "%~1"=="nopause" pause
