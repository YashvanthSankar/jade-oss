#!/usr/bin/env bash
# Runs the pg-tagged tests (*.pg.test.ts) against a throwaway local Postgres 17.
set -euo pipefail

BREW_BIN=/opt/homebrew/opt/postgresql@17/bin
if [ -x "$BREW_BIN/pg_ctl" ]; then
  PGBIN="$BREW_BIN"
elif command -v pg_ctl >/dev/null 2>&1; then
  PGBIN="$(dirname "$(command -v pg_ctl)")"
else
  echo "test-pg: pg_ctl not found. Install PostgreSQL 17 (brew install postgresql@17)." >&2
  exit 1
fi
if ! "$PGBIN/pg_ctl" --version | grep -q ' 17\.'; then
  echo "test-pg: need PostgreSQL 17, found: $("$PGBIN/pg_ctl" --version)" >&2
  exit 1
fi

PORT="${TEST_PG_PORT:-54329}"
DIR="$(mktemp -d)"
cleanup() {
  status=$?
  if [ "$status" -ne 0 ] && [ -f "$DIR/log" ]; then
    echo "--- postgres log ($DIR/log) ---" >&2
    cat "$DIR/log" >&2
  fi
  "$PGBIN/pg_ctl" -D "$DIR/data" -m immediate stop >/dev/null 2>&1 || true
  rm -rf "$DIR"
}
trap cleanup EXIT

"$PGBIN/initdb" -D "$DIR/data" -U postgres --auth=trust >"$DIR/initdb.out" 2>&1 \
  || { cat "$DIR/initdb.out" >&2; exit 1; }
"$PGBIN/pg_ctl" -D "$DIR/data" -l "$DIR/log" -w \
  -o "-p $PORT -k $DIR -c listen_addresses=127.0.0.1" start >"$DIR/start.out" 2>&1 \
  || { cat "$DIR/start.out" >&2; echo "test-pg: postgres failed to start (is port $PORT busy?)" >&2; exit 1; }

export TEST_DATABASE_URL="postgres://postgres@127.0.0.1:$PORT/postgres"
export TEST_PG=1
cd "$(dirname "$0")/.."
npx vitest run --passWithNoTests
