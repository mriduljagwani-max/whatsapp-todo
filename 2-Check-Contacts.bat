@echo off
chcp 65001 >nul
cd /d "%~dp0"
title WhatsApp Todo - Check contacts (nothing is saved or sent)

if not exist .env (
  echo  Run 1-Setup.bat first.
  pause
  exit /b 1
)

echo.
echo  Linking to WhatsApp in check mode. Nothing is saved or sent to Claude.
echo  - Scan the QR code with your phone: WhatsApp - Settings - Linked devices - Link a device
echo  - After about 30 seconds you'll see which saved contacts match.
echo  - Close this window when you're done.
echo.
call npm run discover
pause
