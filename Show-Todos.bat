@echo off
chcp 65001 >nul
cd /d "%~dp0"
title WhatsApp Todo - My todos

call npm run todos --silent
echo.
set /p id=" To mark one done, type its id and press Enter (or just press Enter to close): "
if not "%id%"=="" (
  call npm run done --silent -- %id%
  pause
)
