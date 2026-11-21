@echo off
chcp 65001 >nul
powershell.exe -NoProfile -STA -ExecutionPolicy Bypass -File "%~dp0run-label-test.ps1" %*
set "LABEL_TEST_EXIT=%ERRORLEVEL%"
echo.
pause
exit /b %LABEL_TEST_EXIT%
