@echo off
rem Double-click to start the review UI and open it in the browser.
rem Keep this window open while you work; closing it stops the app.
cd /d "%~dp0"
title Book Scan Importer

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Install it from https://nodejs.org and run this again.
  pause
  exit /b 1
)

if not exist node_modules (
  echo First run: installing dependencies...
  call npm install
  if errorlevel 1 (
    echo npm install failed.
    pause
    exit /b 1
  )
)

node src/web.mjs --open
echo.
echo The importer stopped. See the messages above.
pause
