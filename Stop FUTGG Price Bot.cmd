@echo off
rem Double-click to stop FUT.GG Price Bot on Windows.
rem Asks the bot to shut down. If it does not stop within 8 seconds, ends the
rem process listening on port 4321, but only when that process is this bot.
setlocal

echo Stopping FUTGG Price Bot...
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$port = 4321;" ^
  "function Test-Listening { [bool](Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) };" ^
  "if (-not (Test-Listening)) { Write-Host 'FUTGG Price Bot is not running.'; exit 0 };" ^
  "try { $null = Invoke-WebRequest -Uri \"http://127.0.0.1:$port/api/app/shutdown\" -Method Post -UseBasicParsing -TimeoutSec 5 } catch {};" ^
  "$deadline = (Get-Date).AddSeconds(8); while ((Test-Listening) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 250 };" ^
  "if (-not (Test-Listening)) { Write-Host 'FUTGG Price Bot stopped.'; exit 0 };" ^
  "$stopped = 0; foreach ($owner in (Get-NetTCPConnection -LocalPort $port -State Listen).OwningProcess | Sort-Object -Unique) {" ^
  "  $process = Get-CimInstance Win32_Process -Filter \"ProcessId = $owner\";" ^
  "  if ($process.CommandLine -like '*src*server.mjs*') { Stop-Process -Id $owner -Force; $stopped++ } };" ^
  "if ($stopped) { Write-Host 'FUTGG Price Bot did not answer, so its process was ended.'; exit 0 };" ^
  "Write-Host \"Port $port is used by another program, not FUTGG Price Bot. Nothing was stopped.\"; exit 1"

set "RESULT=%ERRORLEVEL%"
rem Leaves the message on screen for a moment when double-clicked.
timeout /t 3 >nul 2>nul
exit /b %RESULT%
