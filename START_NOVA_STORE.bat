@echo off
setlocal
cd /d "%~dp0nova-web"
if errorlevel 1 (
  echo Could not find the nova-web folder next to this launcher.
  pause
  exit /b 1
)

if not exist package.json (
  echo Could not find package.json in the nova-web folder.
  pause
  exit /b 1
)

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 22 or 24 is required. Install it from https://nodejs.org/
  pause
  exit /b 1
)

where npm >nul 2>nul
if errorlevel 1 (
  echo npm was not found. Reinstall Node.js 22 LTS or 24 LTS and try again.
  pause
  exit /b 1
)

node -e "let major=Number(process.versions.node.split('.')[0]);process.exit(major===22||major===24?0:1)"
if errorlevel 1 (
  echo Use Node.js 22 LTS or 24 LTS from https://nodejs.org/
  pause
  exit /b 1
)

echo Checking and installing project dependencies...
call npm.cmd install --no-audit --no-fund
if errorlevel 1 (
  echo Dependency installation failed. Check your internet connection and try again.
  pause
  exit /b 1
)

echo Starting NOVA STORE. Open http://127.0.0.1:3000 in your browser.
call npm.cmd run dev
pause
