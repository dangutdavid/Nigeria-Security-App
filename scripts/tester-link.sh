#!/usr/bin/env bash
# A temporary public address for testers. It points at the app and the API
# running on this computer (sample data, demo accounts), and works only while
# this computer is on and this script's processes are running.
#
#   scripts/tester-link.sh start   # build, serve, open the tunnel, print the address
#   scripts/tester-link.sh stop
#   scripts/tester-link.sh status
#
# Needs the dev stack (scripts/dev-stack.sh start) and cloudflared: either on the
# PATH, or the program from github.com/cloudflare/cloudflared/releases saved as
# .dev-stack/bin/cloudflared.
# Anyone who has the address can open the app, so stop it when testing ends.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
STATE="$ROOT/.dev-stack"
PORT=${TESTER_PORT:-8090}
mkdir -p "$STATE"
PATH="$STATE/bin:$PATH"

running() { [ -f "$STATE/$1.pid" ] && kill -0 "$(cat "$STATE/$1.pid")" 2>/dev/null; }
stop_one() { if running "$1"; then kill "$(cat "$STATE/$1.pid")" 2>/dev/null || true; fi; rm -f "$STATE/$1.pid"; }
address() { grep -o 'https://[a-z0-9.-]*\.trycloudflare\.com' "$STATE/tester-tunnel.log" 2>/dev/null | head -1; }

case "${1:-}" in
  start)
    command -v cloudflared >/dev/null || { echo "cloudflared was not found. See the note at the top of this script."; exit 1; }
    curl -sf "http://127.0.0.1:8082/api/healthz" >/dev/null || { echo "Start the dev stack first: scripts/dev-stack.sh start"; exit 1; }
    stop_one tester-tunnel; stop_one tester-server
    export NVM_DIR="$HOME/.nvm"; [ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh" && nvm use 22 >/dev/null
    echo "Building the app for testers..."
    (cd "$ROOT/artifacts/mobile" && EXPO_PUBLIC_USE_API=true EXPO_PUBLIC_API_BASE_URL=/api EXPO_PUBLIC_ALLOW_DEMO_USERS=true CI=1 \
      pnpm exec expo export --clear --platform web --output-dir "$STATE/tester-web" >"$STATE/tester-build.log" 2>&1)
    nohup node "$ROOT/scripts/tester-server.mjs" "$STATE/tester-web" "$PORT" >"$STATE/tester-server.log" 2>&1 </dev/null &
    echo $! >"$STATE/tester-server.pid"
    : >"$STATE/tester-tunnel.log"
    nohup cloudflared tunnel --no-autoupdate --url "http://127.0.0.1:$PORT" >"$STATE/tester-tunnel.log" 2>&1 </dev/null &
    echo $! >"$STATE/tester-tunnel.pid"
    for _ in $(seq 1 30); do [ -n "$(address)" ] && break; sleep 1; done
    [ -n "$(address)" ] && echo "Tester address: $(address)" || { echo "The tunnel did not start. See .dev-stack/tester-tunnel.log"; exit 1; }
    ;;
  stop) stop_one tester-tunnel; stop_one tester-server; echo "Tester link stopped." ;;
  status) if running tester-tunnel && running tester-server; then echo "Running: $(address)"; else echo "Not running."; fi ;;
  *) echo "Usage: scripts/tester-link.sh start|stop|status"; exit 1 ;;
esac
