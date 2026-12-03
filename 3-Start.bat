@echo off
chcp 65001 >nul
cd /d "%~dp0"
title WhatsApp Todo - RUNNING (keep this window open)

if not exist .env (
  echo  Run 1-Setup.bat first.
  pause
  exit /b 1
)

echo.
echo  WhatsApp Todo is starting. Keep this window open (you can minimise it).
echo  New todos appear here and in TODOS.md. Close the window to stop.
echo.

:loop
node --env-file=.env src/index.js
if errorlevel 3 if not errorlevel 4 goto already
echo.
echo  Stopped unexpectedly. Restarting in 10 seconds... (close this window to quit)
timeout /t 10 >nul
goto loop

:already
pause
