@echo off
chcp 65001 >nul
cd /d "%~dp0"
title WhatsApp Todo - Dashboard
node --env-file=.env src/dashboard.js
if errorlevel 1 pause
