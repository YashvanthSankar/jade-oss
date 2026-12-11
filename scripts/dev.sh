#!/usr/bin/env bash
# `npm run dev`: local Postgres 17 (left running; `npm run dev:stop` stops it), the API, the worker (Trash purge and
# webhook deliveries) and Next together.
# The browser's WebSocket goes straight to the API (ws://localhost:$API_PORT/ws; cookies are shared across
# localhost ports). Ctrl-C stops all three. Overrides (used by the e2e run): WEB_PORT, API_PORT, DB_NAME,
# FRESH_DB=1 (drop and recreate the database), NEXT_DIST_DIR.
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/dev-pg.sh

WEB_PORT="${WEB_PORT:-3000}"
API_PORT="${API_PORT:-3001}"
DB_NAME="${DB_NAME:-jade}"

pg_up
pg_db "$DB_NAME" "$([ "${FRESH_DB:-}" = "1" ] && echo fresh || true)"
# Dev-only pepper for agent keys: random, made once, kept in .dev/ (gitignored). Never printed.
if [ -z "${AGENT_KEY_PEPPER:-}" ]; then
  if [ ! -s .dev/agent-key-pepper ]; then
    mkdir -p .dev && (umask 077 && openssl rand -hex 32 > .dev/agent-key-pepper)
  fi
  AGENT_KEY_PEPPER="$(cat .dev/agent-key-pepper)"
fi
export AGENT_KEY_PEPPER
# Dev-only master key (base64 of 32 bytes) that encrypts stored AI provider keys; same rules as the pepper.
# Deleting .dev/master-key makes any AI key saved in dev unreadable (paste it again in Settings).
if [ -z "${JADE_MASTER_KEY:-}" ]; then
  if [ ! -s .dev/master-key ]; then
    mkdir -p .dev && (umask 077 && openssl rand -base64 32 > .dev/master-key)
  fi
  JADE_MASTER_KEY="$(cat .dev/master-key)"
fi
export JADE_MASTER_KEY
echo "dev: database $DB_NAME · api :$API_PORT · web http://localhost:$WEB_PORT"

pids=()
stop() {
  trap - INT TERM EXIT
  for p in ${pids[@]+"${pids[@]}"}; do kill "$p" 2>/dev/null || true; done
  wait 2>/dev/null || true
}
trap stop INT TERM EXIT

(cd apps/api && PORT="$API_PORT" NODE_ENV=development WEB_ORIGIN="http://localhost:$WEB_PORT" \
  exec ../../node_modules/.bin/tsx watch --clear-screen=false src/server.ts) &
pids+=($!)
(cd apps/api && NODE_ENV=development DATABASE_URL="$DATABASE_URL" WEBHOOK_POLL_MS=500 \
  exec ../../node_modules/.bin/tsx watch --clear-screen=false src/worker.ts) &
pids+=($!)
(cd apps/web && API_ORIGIN="http://localhost:$API_PORT" NEXT_PUBLIC_WS_URL="ws://localhost:$API_PORT/ws" exec ../../node_modules/.bin/next dev -p "$WEB_PORT") &
pids+=($!)

# Stop everything when any process exits (bash 3.2 on macOS has no `wait -n`).
while kill -0 "${pids[0]}" 2>/dev/null && kill -0 "${pids[1]}" 2>/dev/null && kill -0 "${pids[2]}" 2>/dev/null; do sleep 1; done
