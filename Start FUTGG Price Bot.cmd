@echo off
rem Double-click to start FUT.GG Price Bot on Windows and open the dashboard.
rem   "Start FUTGG Price Bot.cmd" demo    invented data, nothing is sent to FUT.GG
rem   "Start FUTGG Price Bot.cmd" api30   scan every 30 seconds
rem Any other arguments go to the bot unchanged, for example --poll-seconds 45.
rem Set FUTGG_NO_BROWSER=1 to skip opening the browser.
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
  echo Node.js 20 or newer is required, and it was not found.
  echo Install the LTS version from https://nodejs.org, then run this again.
  pause
  exit /b 1
)

set "NODE_MAJOR=0"
for /f %%v in ('node -p "parseInt(process.versions.node)"') do set "NODE_MAJOR=%%v"
if %NODE_MAJOR% LSS 20 (
  echo This computer has Node.js %NODE_MAJOR%. The bot needs Node.js 20 or newer.
  echo Install the LTS version from https://nodejs.org, then run this again.
  pause
  exit /b 1
)

powershell -NoProfile -Command "try { $null = Invoke-WebRequest -Uri '%STATE_URL%' -UseBasicParsing -TimeoutSec 2; exit 0 } catch { exit 1 }" >nul 2>nul
if %ERRORLEVEL%==0 (
  echo FUTGG Price Bot is already running. Opening the dashboard...
  if not "%FUTGG_NO_BROWSER%"=="1" start "" "%DASHBOARD_URL%"
  exit /b 0
)

cd /d "%BOT_DIR%"

rem Opens the dashboard as soon as the server answers, for up to 45 seconds.
if not "%FUTGG_NO_BROWSER%"=="1" (
  start "" powershell -NoProfile -WindowStyle Hidden -Command "$deadline = (Get-Date).AddSeconds(45); while ((Get-Date) -lt $deadline) { try { $null = Invoke-WebRequest -Uri '%STATE_URL%' -UseBasicParsing -TimeoutSec 2; Start-Process '%DASHBOARD_URL%'; break } catch {}; Start-Sleep -Seconds 1 }"
)

rem Nothing to install: the bot has no dependencies beyond Node.js itself.
echo Starting FUTGG Price Bot. Keep this window open while you use it.
if /I "%~1"=="demo" (
  node src\server.mjs --demo true
) else if /I "%~1"=="api30" (
  node src\server.mjs --poll-seconds 30
) else (
  node src\server.mjs %*
)

if errorlevel 1 (
  echo.
  echo The bot stopped with an error. Read the message above.
  pause
  exit /b 1
)
exit /b 0
