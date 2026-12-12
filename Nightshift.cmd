@echo off
rem Starts Nightshift from this checkout. Flags: --rebuild (build first), --dev (development app).
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Nightshift needs Node 26.14 or newer on PATH. Install it from https://nodejs.org and try again.
  goto failed
)

for /f "delims=" %%v in ('node --version') do set "NODE_VERSION=%%v"
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>26||(a===26&&b>=14)?0:1)"
if errorlevel 1 (
  echo Nightshift needs Node 26.14 or newer ^(found %NODE_VERSION%^).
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
