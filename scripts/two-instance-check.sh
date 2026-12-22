#!/usr/bin/env bash
# Proves the API behaves as one service when two copies run side by side
# (roadmap Phase 4 exit criteria), using the local dev database and Redis:
#
#   1. a session signed out on instance A is refused by instance B
#   2. a rate limit is counted across both instances, not per instance
#   3. instance B keeps serving after instance A is killed
#
#   scripts/dev-stack.sh start        # once, for Postgres, Redis and the build
#   scripts/two-instance-check.sh
#
# Uses ports 8091/8092 and Redis database 1, which it empties when it ends.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DB_URL=${DATABASE_URL:-postgres://nsa_app:${NSA_APP_DEV_PASSWORD:-nsa_app_local_dev}@localhost:5432/${DEV_DB_NAME:-nigeria_security}}
REDIS=redis://localhost:6379/1
A=http://127.0.0.1:8091/api
B=http://127.0.0.1:8092/api
LOGS=$(mktemp -d)
PIDS=""
FAILED=0

cleanup() {
  for pid in $PIDS; do kill "$pid" 2>/dev/null || true; done
  redis-cli -n 1 flushdb >/dev/null 2>&1 || true
  rm -rf "$LOGS"
}
trap cleanup EXIT

if [ "$(redis-cli -n 1 dbsize 2>/dev/null)" != "0" ]; then
  echo "Redis database 1 is not empty; refusing to use it." >&2
  trap - EXIT
  exit 2
fi

start() { # port
  cd "$ROOT/artifacts/api-server"
  NODE_ENV=development PORT="$1" DATABASE_URL="$DB_URL" REDIS_URL="$REDIS" PRIVACY_RATE_MAX=6 \
    node ./dist/index.mjs >"$LOGS/$1.log" 2>&1 &
  echo $! >"$LOGS/$1.pid"
  disown $!
  PIDS="$PIDS $!"
}
status() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
expect() { # label got want
  if [ "$2" = "$3" ]; then echo "  ok    $1 ($2)"; else echo "  FAIL  $1: got $2, want $3"; FAILED=1; fi
}

start 8091
start 8092
for url in "$A" "$B"; do
  tries=0
  until [ "$(status "$url/healthz")" = "200" ]; do
    tries=$((tries + 1))
    if [ "$tries" -gt 40 ]; then echo "Instance at $url did not start; see $LOGS" >&2; trap - EXIT; exit 2; fi
    sleep 0.5
  done
done
sleep 1 # let both connect to Redis

echo "1. Sign-out on A is honoured by B"
TOKEN=$(curl -s -X POST "$A/auth/login" -H 'content-type: application/json' \
  -d '{"badgeNumber":"FO-001","pin":"1234","agency":"frsc"}' | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')
if [ -z "$TOKEN" ]; then echo "  FAIL  could not sign in on A"; exit 1; fi
expect "token from A accepted by B" "$(status "$B/auth/me" -H "authorization: Bearer $TOKEN")" 200
expect "sign out on A" "$(status -X POST "$A/auth/logout" -H "authorization: Bearer $TOKEN")" 200
expect "token refused by B after sign-out" "$(status "$B/auth/me" -H "authorization: Bearer $TOKEN")" 401

echo "2. Rate limit is shared (limit 6 across both)"
BODY='{"reference":"CIR-NONE-0000","clientId":"two-instance-check"}'
n=0
while [ "$n" -lt 6 ]; do
  if [ $((n % 2)) -eq 0 ]; then url=$A; else url=$B; fi
  expect "request $((n + 1)) allowed" "$(status -X POST "$url/privacy/citizen-reports/export" -H 'content-type: application/json' -d "$BODY")" 404
  n=$((n + 1))
done
expect "request 7 limited on A" "$(status -X POST "$A/privacy/citizen-reports/export" -H 'content-type: application/json' -d "$BODY")" 429
expect "request 8 limited on B" "$(status -X POST "$B/privacy/citizen-reports/export" -H 'content-type: application/json' -d "$BODY")" 429

echo "3. B keeps serving after A is killed"
kill -9 "$(cat "$LOGS/8091.pid")"
sleep 1
expect "A is down" "$(status "$A/healthz" || true)" 000
expect "B health" "$(status "$B/healthz")" 200
expect "B serves data" "$(status "$B/agencies")" 200

if [ "$FAILED" = "0" ]; then echo "All checks passed."; else echo "Some checks failed."; exit 1; fi
