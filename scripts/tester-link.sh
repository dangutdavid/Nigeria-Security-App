#!/usr/bin/env bash
# A temporary public address for testers. It points at the app and the API
# running on this computer (sample data, demo accounts), and works only while
# this computer is on and this script's processes are running.
#
#   scripts/tester-link.sh start   # build, serve, open the tunnel, print the address
#   scripts/tester-link.sh publish # the same, then publish to Cloudflare Workers: an
#                                  # address that stays the same between restarts.
#                                  # Needs a Cloudflare account: npx wrangler login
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
# Waits for the process to exit, so it cannot keep writing to a log the
# next one uses.
stop_one() {
  if running "$1"; then
    kill "$(cat "$STATE/$1.pid")" 2>/dev/null || true
    for _ in 1 2 3 4 5 6 7 8 9 10; do running "$1" || break; sleep 0.5; done
  fi
  rm -f "$STATE/$1.pid"
}
PROJECT=${TESTER_PROJECT:-field-ops-test}
address() { grep -o 'https://[a-z0-9.-]*\.trycloudflare\.com' "$STATE/tester-tunnel.log" 2>/dev/null | head -1; }

build_web() {
  export NVM_DIR="$HOME/.nvm"; [ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh" && nvm use 22 >/dev/null
  echo "Building the app for testers..."
  (cd "$ROOT/artifacts/mobile" && EXPO_PUBLIC_USE_API=true EXPO_PUBLIC_API_BASE_URL=/api EXPO_PUBLIC_ALLOW_DEMO_USERS=true CI=1 \
    pnpm exec expo export --clear --platform web --output-dir "$STATE/tester-web" >"$STATE/tester-build.log" 2>&1)
}

case "${1:-}" in
  start)
    command -v cloudflared >/dev/null || { echo "cloudflared was not found. See the note at the top of this script."; exit 1; }
    curl -sf "http://127.0.0.1:8082/api/healthz" >/dev/null || { echo "Start the dev stack first: scripts/dev-stack.sh start"; exit 1; }
    stop_one tester-tunnel; stop_one tester-server
    build_web
    openssl rand -hex 24 >"$STATE/tester-proxy.key"
    TESTER_PROXY_KEY="$(cat "$STATE/tester-proxy.key")" nohup node "$ROOT/scripts/tester-server.mjs" "$STATE/tester-web" "$PORT" >"$STATE/tester-server.log" 2>&1 </dev/null &
    echo $! >"$STATE/tester-server.pid"
    # A quick tunnel is sometimes handed an address that never becomes
    # reachable. Check it really answers, and ask for one more if it does not
    # (Cloudflare limits how often new ones may be requested). The check asks a
    # public name server, because a home router can take minutes to learn a
    # brand-new name.
    for attempt in 1 2; do
      stop_one tester-tunnel
      rm -f "$STATE/tester-tunnel.log"   # a new file: nothing else can still be writing to it
      nohup cloudflared tunnel --no-autoupdate --url "http://127.0.0.1:$PORT" >"$STATE/tester-tunnel.log" 2>&1 </dev/null &
      echo $! >"$STATE/tester-tunnel.pid"
      for _ in $(seq 1 30); do [ -n "$(address)" ] && break; sleep 1; done
      if [ -z "$(address)" ]; then
        grep -q "status 429" "$STATE/tester-tunnel.log" && { echo "Cloudflare is limiting new tunnels. Wait about ten minutes and try again."; exit 1; }
        continue
      fi
      host="$(address)"; host="${host#https://}"
      for _ in $(seq 1 30); do
        ip="$(dig +short @1.1.1.1 "$host" 2>/dev/null | grep -E '^[0-9.]+$' | head -1 || true)"
        if [ -n "$ip" ] && curl -sf --max-time 10 --resolve "$host:443:$ip" "https://$host/api/healthz" >/dev/null 2>&1; then
          echo "Tester address: $(address)"; exit 0
        fi
        sleep 3
      done
      echo "Tunnel $attempt did not become reachable; trying another."
    done
    echo "The tunnel did not start. See .dev-stack/tester-tunnel.log"; exit 1
    ;;
  publish)
    # A tunnel that is already up is kept: new ones are rationed by Cloudflare
    # and can take minutes to become reachable. TESTER_NEW_TUNNEL=1 forces one.
    if [ "${TESTER_NEW_TUNNEL:-}" != "1" ] && running tester-tunnel && running tester-server; then build_web; else "$0" start || exit 1; fi
    # Published as a Cloudflare Worker: it serves the app's files and passes
    # /api to this computer through the tunnel.
    W="$STATE/tester-worker"; mkdir -p "$W"
    cat >"$W/worker.js" <<WORKER
const API = "$(address)";
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
      const passed = new Request(API + url.pathname + url.search, request);
      passed.headers.set("x-tester-ip", request.headers.get("cf-connecting-ip") || "");
      passed.headers.set("x-tester-key", "$(cat "$STATE/tester-proxy.key")");
      return fetch(passed);
    }
    return env.ASSETS.fetch(request);
  },
};
WORKER
    # The page may run only its own scripts and talk only to its own address,
    # so injected content cannot load code or send a session elsewhere.
    cat >"$STATE/tester-web/_headers" <<'HEADERS'
/*
  Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data:; media-src 'self' data: blob:; worker-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: no-referrer
HEADERS
    cat >"$W/wrangler.jsonc" <<CONFIG
{
  "name": "$PROJECT",
  "main": "worker.js",
  "compatibility_date": "2026-12-01",
  "workers_dev": true,
  "assets": { "directory": "../tester-web", "binding": "ASSETS", "not_found_handling": "single-page-application", "run_worker_first": ["/api", "/api/*"] }
}
CONFIG
    export NVM_DIR="$HOME/.nvm"; [ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh" && nvm use 22 >/dev/null
    (cd "$W" && WRANGLER_HIDE_BANNER=true npx --yes wrangler@latest deploy >"$STATE/tester-publish.log" 2>&1) || { echo "Publishing failed. See .dev-stack/tester-publish.log"; exit 1; }
    echo "Published: $(grep -o 'https://[a-z0-9.-]*workers\.dev' "$STATE/tester-publish.log" | head -1)"
    ;;
  stop) stop_one tester-tunnel; stop_one tester-server; echo "Tester link stopped." ;;
  status) if running tester-tunnel && running tester-server; then echo "Running: $(address)"; else echo "Not running."; fi ;;
  *) echo "Usage: scripts/tester-link.sh start|publish|stop|status"; exit 1 ;;
esac
