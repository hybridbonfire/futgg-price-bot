#!/bin/bash
# Double-click in Finder to stop FUT.GG Price Bot on a Mac. It also runs on Linux.
# Asks the bot to shut down. If it does not stop within 8 seconds, ends the
# process listening on port 4321, but only when that process is this bot.

PORT=4321
STATE_URL="http://127.0.0.1:$PORT/api/state"

is_running() {
  curl -fsS --max-time 2 "$STATE_URL" >/dev/null 2>&1
}

finish() {
  echo "$1"
  exit "$2"
}

echo "Stopping FUTGG Price Bot..."
is_running || finish "FUTGG Price Bot is not running." 0

curl -fsS --max-time 5 -X POST "http://127.0.0.1:$PORT/api/app/shutdown" >/dev/null 2>&1

for _ in $(seq 1 32); do
  is_running || finish "FUTGG Price Bot stopped." 0
  sleep 0.25
done

stopped=0
if command -v lsof >/dev/null 2>&1; then
  for pid in $(lsof -nP -iTCP:"$PORT" -sTCP:LISTEN -t 2>/dev/null | sort -u); do
    if ps -o command= -p "$pid" | grep -q "src/server.mjs"; then
      kill "$pid" && stopped=1
    fi
  done
fi

[ "$stopped" = 1 ] && finish "FUTGG Price Bot did not answer, so its process was ended." 0
finish "Port $PORT is used by another program, or the bot could not be stopped. Nothing was ended." 1
