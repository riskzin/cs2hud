@echo off
rem ChudHUD launcher wrapper: forwards all arguments to launch-chudhud.ps1
rem with ExecutionPolicy Bypass (npm.ps1 and .ps1 files may be blocked by policy).
rem Examples:
rem   packaging\launch-chudhud.cmd
rem   packaging\launch-chudhud.cmd -Mode layer -Display 1
rem   packaging\launch-chudhud.cmd -Mode status
rem   packaging\launch-chudhud.cmd -Mode stop
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0launch-chudhud.ps1" %*
exit /b %ERRORLEVEL%
