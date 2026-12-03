@echo off
chcp 65001 >nul
cd /d "%~dp0"
title WhatsApp Todo - Setup

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo  Node.js is not installed yet.
  echo  Your browser will now open the download page. Install the "LTS" version,
  echo  keep clicking Next with the default options, then run this file again.
  echo.
  start https://nodejs.org/en/download
  pause
  exit /b 1
)

node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>20||(a===20&&b>=6)?0:1)"
if errorlevel 1 (
  echo.
  echo  Your Node.js is too old. Install the latest "LTS" version from the page that opens, then run this again.
  start https://nodejs.org/en/download
  pause
  exit /b 1
)

echo.
echo  Installing... this takes a minute or two.
echo.
call npm install --no-audit --no-fund
if errorlevel 1 (
  echo.
  echo  Install failed. Check your internet connection and run this file again.
  pause
  exit /b 1
)

if exist .env goto edit

copy .env.example .env >nul
where ollama >nul 2>nul
if errorlevel 1 goto gemini

rem Ollama is installed: use the local model
echo.
echo  Ollama found - downloading the local AI model, about 2.5 GB, one time only...
ollama pull qwen3:4b
goto edit

:gemini
node -e "const fs=require('fs');fs.writeFileSync('.env',fs.readFileSync('.env','utf8').replace(/^LLM_PROVIDER=.*$/m,'LLM_PROVIDER=gemini'))"
echo.
echo  ============================================================
echo   This setup uses Google Gemini - free, nothing to install.
echo.
echo   Your browser will open Google AI Studio:
echo   1. Sign in with a Google account
echo   2. Click "Create API key" and copy the key
echo.
echo   Then come back here and press any key.
echo  ============================================================
echo.
start https://aistudio.google.com/apikey
pause

:edit
echo.
echo  ============================================================
echo   Notepad will now open your settings file.
echo.
echo   1. Paste your Gemini key after  GEMINI_API_KEY=   (no spaces)
echo   2. Check MY_NAME and WATCH_CONTACTS - defaults are filled in
echo   3. Save with Ctrl+S and close Notepad
echo  ============================================================
echo.
pause
start /wait notepad .env

echo.
echo  Testing the AI connection...
echo.
call node --env-file=.env src/check-ai.js
if errorlevel 1 (
  echo.
  echo  The test failed - see the message above. Fix the settings and run 1-Setup.bat again.
  pause
  exit /b 1
)

echo.
echo  Setup complete. Next: double-click 2-Check-Contacts.bat
echo.
pause
