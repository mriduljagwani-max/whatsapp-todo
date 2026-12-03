@echo off
chcp 65001 >nul
cd /d "%~dp0"
title WhatsApp Todo - CATCH-UP then RUNNING (keep this window open)

if not exist .env (
  echo  Run 1-Setup.bat first.
  pause
  exit /b 1
)

echo.
echo  ============================================================
echo   CATCH-UP: finds open todos in your work chats from the last 7 days.
echo   First CLOSE any other WhatsApp Todo window.
echo.
echo   1 = Quick: re-check messages already saved on this laptop
echo       No QR code. Takes a minute or two.
echo.
echo   2 = Full: re-link WhatsApp and fetch recent history from your phone
echo       Scan a QR code. Use this the first time, or after the laptop
echo       was off for several days.
echo  ============================================================
echo.
choice /c 12 /n /m " Press 1 or 2: "
if errorlevel 2 (set "MODE=") else (set "MODE=--from-archive")

node --env-file=.env src/index.js --catch-up %MODE%
if errorlevel 3 if not errorlevel 4 goto already

:loop
echo.
echo  Stopped. Restarting in normal mode in 10 seconds... (close this window to quit)
timeout /t 10 >nul
node --env-file=.env src/index.js
if errorlevel 3 if not errorlevel 4 goto already
goto loop

:already
pause
