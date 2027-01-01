@echo off
rem Starts Vidya on Windows. Double-click it, or write .\vidya in a terminal. It needs only Docker Desktop.
rem .\vidya fresh deletes the local data first and loads the demo schools again.
setlocal
cd /d "%~dp0"
docker info >nul 2>&1
if errorlevel 1 (
  echo Docker Desktop is not running. Open it, wait until it has started, and try again.
  pause
  exit /b 1
)
if "%~1"=="fresh" (
  docker compose down
  docker volume rm -f vidya_mysql vidya_files
)
rem Another program on the same port, such as "npm run dev" in WSL. When Vidya itself runs already, the port is its own
set OURS=
for /f "delims=" %%i in ('docker compose ps -q --status running') do set OURS=1
set BUSY=
if not defined OURS for %%p in (5173 8900 8081 8082) do (
  netstat -ano | findstr /r /c:":%%p .*LISTENING" >nul && set BUSY=%%p
)
if defined BUSY (
  echo Another program uses port %BUSY%, perhaps Vidya in WSL or another project. Stop it there and try again.
  pause
  exit /b 1
)
rem The address of this computer in the Wi-Fi, for the app on the phone. Docker cannot find it out by itself
set PHONE_ADDRESS=
for /f "usebackq delims=" %%a in (`powershell -NoProfile -Command "(Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway } | Select-Object -First 1).IPv4Address.IPAddress | Select-Object -First 1"`) do set PHONE_ADDRESS=%%a
docker compose up
pause
