@echo off
rem Starts Nightshift from this checkout. Flags: --rebuild (build first), --dev (development app).
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Nightshift needs Node.js 26 on PATH. Install it from https://nodejs.org and try again.
  goto failed
)

node scripts\nightshift-launch.ts %*
if errorlevel 1 goto failed
exit /b 0

:failed
echo.
echo Nightshift did not start. The reason is shown above.
pause
exit /b 1
