#!/usr/bin/env bash
# Local Postgres 17 for development, kept in .dev/pg (gitignored) on 127.0.0.1:${PG_PORT:-54320}.
# Sourced by dev.sh and e2e; `bash scripts/dev-pg.sh stop` stops the cluster.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PG_PORT="${PG_PORT:-54320}"
PG_DIR="$ROOT/.dev/pg"

BREW_BIN=/opt/homebrew/opt/postgresql@17/bin
if [ -x "$BREW_BIN/pg_ctl" ]; then
  PGBIN="$BREW_BIN"
elif command -v pg_ctl >/dev/null 2>&1; then
  PGBIN="$(dirname "$(command -v pg_ctl)")"
else
  echo "dev: pg_ctl not found. Install PostgreSQL 17 (brew install postgresql@17)." >&2
  exit 1
fi

pg_up() {
  if ! "$PGBIN/pg_ctl" --version | grep -q ' 17\.'; then
    echo "dev: need PostgreSQL 17, found: $("$PGBIN/pg_ctl" --version)" >&2
    exit 1
  fi
  mkdir -p "$PG_DIR"
  if [ ! -f "$PG_DIR/data/PG_VERSION" ]; then
    echo "dev: creating a Postgres 17 cluster in .dev/pg"
    "$PGBIN/initdb" -D "$PG_DIR/data" -U postgres --auth=trust >"$PG_DIR/initdb.log" 2>&1 \
      || { cat "$PG_DIR/initdb.log" >&2; exit 1; }
  fi
  if ! "$PGBIN/pg_ctl" -D "$PG_DIR/data" status >/dev/null 2>&1; then
    # Two stacks may start at once (the e2e run starts a self-hosted and a hosted one): if the other one won the
    # race, the cluster is running and that is fine.
    if "$PGBIN/pg_ctl" -D "$PG_DIR/data" -l "$PG_DIR/postgres.log" -w \
      -o "-p $PG_PORT -k $PG_DIR -c listen_addresses=127.0.0.1" start >/dev/null 2>&1; then
      echo "dev: postgres started on 127.0.0.1:$PG_PORT"
    else
      sleep 2
      "$PGBIN/pg_ctl" -D "$PG_DIR/data" status >/dev/null 2>&1 \
        || { tail -20 "$PG_DIR/postgres.log" >&2; echo "dev: postgres failed to start (is port $PG_PORT busy?)" >&2; exit 1; }
    fi
  fi
}

# pg_db NAME [fresh]  ensures the database exists; "fresh" drops it first.
pg_db() {
  local name="$1" fresh="${2:-}"
  local psql=("$PGBIN/psql" -h 127.0.0.1 -p "$PG_PORT" -U postgres -d postgres -qtA)
  if [ "$fresh" = "fresh" ]; then
    "$PGBIN/dropdb" -h 127.0.0.1 -p "$PG_PORT" -U postgres --if-exists --force "$name"
  fi
  if [ "$("${psql[@]}" -c "select 1 from pg_database where datname = '$name'")" != "1" ]; then
    "$PGBIN/createdb" -h 127.0.0.1 -p "$PG_PORT" -U postgres "$name"
  fi
  export DATABASE_URL="postgres://postgres@127.0.0.1:$PG_PORT/$name"
}

pg_down() {
  if [ -f "$PG_DIR/data/PG_VERSION" ] && "$PGBIN/pg_ctl" -D "$PG_DIR/data" status >/dev/null 2>&1; then
    "$PGBIN/pg_ctl" -D "$PG_DIR/data" -m fast stop >/dev/null
    echo "dev: postgres stopped"
  else
    echo "dev: postgres is not running"
  fi
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  case "${1:-}" in
    stop) pg_down ;;
    start) pg_up ;;
    *) echo "usage: dev-pg.sh start|stop" >&2; exit 2 ;;
  esac
fi
