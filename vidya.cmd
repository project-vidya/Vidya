@echo off
rem Starts Vidya on Windows. Double-click it, or write .\vidya in a terminal. It needs only Docker Desktop.
rem .\vidya fresh deletes the local data first and loads the demo schools again.
cd /d "%~dp0"
docker info >nul 2>&1
if errorlevel 1 (
  echo Docker Desktop is not running. Open it, wait until it has started, and try again.
  pause
  exit /b 1
)
if "%~1"=="fresh" (
  docker compose down
  docker volume rm -f vidya_mysql
)
rem The address of this computer in the Wi-Fi, for the app on the phone. Docker cannot find it out by itself
set PHONE_ADDRESS=
for /f "usebackq delims=" %%a in (`powershell -NoProfile -Command "(Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway } | Select-Object -First 1).IPv4Address.IPAddress | Select-Object -First 1"`) do set PHONE_ADDRESS=%%a
docker compose up
pause
