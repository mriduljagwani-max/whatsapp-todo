@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "STARTUP=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
(
  echo @echo off
  echo cd /d "%~dp0"
  echo start "WhatsApp Todo" /min cmd /c "3-Start.bat"
) > "%STARTUP%\WhatsApp Todo.bat"

if exist "%STARTUP%\WhatsApp Todo.bat" (
  echo.
  echo  Done. WhatsApp Todo will now start by itself, minimised, every time you sign in to Windows.
  echo  To turn this off, double-click Disable-Autostart.bat.
) else (
  echo.
  echo  Could not set this up. You can do it by hand - see START-HERE.txt.
)
echo.
pause
