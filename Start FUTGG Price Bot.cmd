@echo off
setlocal

set "BOT_DIR=%~dp0"
set "DASHBOARD_URL=http://127.0.0.1:4321/"
set "STATE_URL=http://127.0.0.1:4321/api/state"

if not exist "%BOT_DIR%src\server.mjs" (
  echo Could not find the FUTGG Price Bot project folder.
  pause
  exit /b 1
)

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 20 or newer is required. Install it from https://nodejs.org and run this again.
  pause
  exit /b 1
)

powershell -NoProfile -Command "try { $response = Invoke-WebRequest -Uri '%STATE_URL%' -UseBasicParsing -TimeoutSec 2; if ($response.StatusCode -ge 200) { exit 0 } else { exit 1 } } catch { exit 1 }" >nul 2>nul
if %ERRORLEVEL%==0 (
  echo FUTGG Price Bot is already running. Opening the dashboard...
  start "" "%DASHBOARD_URL%"
  exit /b 0
)

cd /d "%BOT_DIR%"

rem Nothing to install: the bot has no dependencies beyond Node.js itself.
start "" powershell -NoProfile -WindowStyle Hidden -Command "$deadline = (Get-Date).AddSeconds(45); while ((Get-Date) -lt $deadline) { try { $response = Invoke-WebRequest -Uri '%STATE_URL%' -UseBasicParsing -TimeoutSec 2; if ($response.StatusCode -ge 200) { Start-Process '%DASHBOARD_URL%'; break } } catch {}; Start-Sleep -Seconds 1 }"

if /I "%~1"=="api30" (
  echo Starting FUTGG Price Bot with a 30 second refresh...
  node src\server.mjs --poll-seconds 30
) else (
  echo Starting FUTGG Price Bot...
  node src\server.mjs
)

exit /b %ERRORLEVEL%
