#!/bin/bash
# Double-click in Finder to start FUT.GG Price Bot on a Mac and open the dashboard.
# It also runs on Linux from a terminal.
#   "./Start FUTGG Price Bot.command" demo    invented data, nothing is sent to FUT.GG
#   "./Start FUTGG Price Bot.command" api30   scan every 30 seconds
# Any other arguments go to the bot unchanged, for example --poll-seconds 45.
# Set FUTGG_NO_BROWSER=1 to skip opening the browser.

DASHBOARD_URL="http://127.0.0.1:4321/"
STATE_URL="http://127.0.0.1:4321/api/state"

# Keeps an error on screen when the script was double-clicked.
fail() {
  echo
  echo "$1"
  if [ -t 0 ]; then
    read -r -p "Press Enter to close this window. "
  fi
  exit 1
}

cd "$(dirname "$0")" || fail "Could not open the FUTGG Price Bot folder."
[ -f src/server.mjs ] || fail "Could not find the FUTGG Price Bot project folder."

# Finder does not always pass on the PATH of an interactive shell, so look in the
# places the Node.js installer, Homebrew and nvm use.
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v node >/dev/null 2>&1 && [ -s "$HOME/.nvm/nvm.sh" ]; then
  # shellcheck source=/dev/null
  . "$HOME/.nvm/nvm.sh"
fi

command -v node >/dev/null 2>&1 ||
  fail "Node.js 20 or newer is required, and it was not found. Install the LTS version from https://nodejs.org, then run this again."

NODE_MAJOR="$(node -p "parseInt(process.versions.node)")"
[ "$NODE_MAJOR" -ge 20 ] 2>/dev/null ||
  fail "This computer has Node.js $NODE_MAJOR. The bot needs Node.js 20 or newer. Install the LTS version from https://nodejs.org, then run this again."

open_dashboard() {
  [ "$FUTGG_NO_BROWSER" = "1" ] && return
  if command -v open >/dev/null 2>&1; then
    open "$DASHBOARD_URL"
  elif command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$DASHBOARD_URL" >/dev/null 2>&1
  fi
}

if curl -fsS --max-time 2 "$STATE_URL" >/dev/null 2>&1; then
  echo "FUTGG Price Bot is already running. Opening the dashboard..."
  open_dashboard
  exit 0
fi

# Opens the dashboard as soon as the server answers, for up to 45 seconds.
(
  for _ in $(seq 1 45); do
    if curl -fsS --max-time 2 "$STATE_URL" >/dev/null 2>&1; then
      open_dashboard
      exit 0
    fi
    sleep 1
  done
) &

# Nothing to install: the bot has no dependencies beyond Node.js itself.
echo "Starting FUTGG Price Bot. Keep this window open while you use it."
case "$1" in
  demo) node src/server.mjs --demo true ;;
  api30) node src/server.mjs --poll-seconds 30 ;;
  *) node src/server.mjs "$@" ;;
esac
status=$?

# 130 and 143 mean Ctrl+C or a normal stop request.
if [ "$status" -ne 0 ] && [ "$status" -ne 130 ] && [ "$status" -ne 143 ]; then
  fail "The bot stopped with an error. Read the message above."
fi
exit 0
