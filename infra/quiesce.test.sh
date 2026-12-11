#!/usr/bin/env bash
# Tests for the quiesced-migration step of the deploy (Ruling 60): pending_quiesce_migrations and run_migrations in
# infra/lib.sh. Runs on the Mac with a fake JADE_DIR and a fake `dc` (no server, no Docker):
#   bash infra/quiesce.test.sh
# Each case runs in its own bash process under `set -euo pipefail`, as server-deploy.sh does.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
PASS=0
FAIL=0
ok() {
  PASS=$((PASS + 1))
  printf '  ok   %s\n' "$1"
}
bad() {
  FAIL=$((FAIL + 1))
  printf '  FAIL %s\n' "$1"
}

# run_case NAME SCRIPT: runs SCRIPT (bash source) in a fresh `bash` with lib.sh sourced under set -euo pipefail.
# Sets OUT (stdout+stderr) and STATUS.
run_case() {
  local script="$WORK/case.sh"
  {
    echo 'set -euo pipefail'
    printf 'export JADE_DIR=%q\n' "$JADE_DIR"
    printf 'source %q\n' "$HERE/lib.sh"
    # The fake docker compose: logs every call; answers psql from FAKE_* variables; `run` (the migration) fails
    # when FAKE_MIGRATE_FAIL is set.
    cat <<'FAKE'
dc() {
  echo "dc $*" >>"$JADE_DIR/calls"
  case "$*" in
    "up "*) echo "up on ${IMAGE_TAG:-} $*" >>"$JADE_DIR/calls" ;;
  esac
  case "$*" in
    *"to_regclass"*) [ -z "${FAKE_PSQL_FAIL:-}" ] || return 1; echo "${FAKE_HAS_TABLE:-t}" ;;
    *"max(created_at)"*) echo "${FAKE_LAST:-0}" ;;
    "run "*)
      # A slow step: notes that it started (one line per start), then waits in short sleeps, so a signal is
      # handled between them.
      if [ -n "${FAKE_MIGRATE_SLEEP:-}" ]; then
        echo started >>"$JADE_DIR/slow"
        for _ in $(seq 1 "$FAKE_MIGRATE_SLEEP"); do sleep 0.1; done
      fi
      [ -z "${FAKE_MIGRATE_FAIL:-}" ]
      ;;
    *) return 0 ;;
  esac
}
FAKE
    cat
  } >"$script"
  set +e
  OUT="$(bash "$script" 2>&1)"
  STATUS=$?
  set -e
}

calls() { cat "$JADE_DIR/calls" 2>/dev/null || true; }
fresh() {
  JADE_DIR="$WORK/jade-$1"
  mkdir -p "$JADE_DIR/src/infra" "$JADE_DIR/src/apps/api/drizzle/meta"
  : >"$JADE_DIR/calls"
  # The backup script: logs, fails when FAKE_BACKUP_FAIL is set.
  cat >"$JADE_DIR/src/infra/backup.sh" <<'BACKUP'
echo "backup" >>"$JADE_DIR/calls"
[ -z "${FAKE_BACKUP_FAIL:-}" ]
BACKUP
}
# journal TAG:WHEN:MARKED ...: writes a drizzle-style journal and the SQL files (MARKED=1 adds the marker line).
journal() {
  local d="$JADE_DIR/src/apps/api/drizzle" first=1 tag when marked
  {
    echo '{'
    echo '  "version": "7",'
    echo '  "dialect": "postgresql",'
    echo '  "entries": ['
    for spec in "$@"; do
      IFS=: read -r tag when marked <<<"$spec"
      [ "$first" = 1 ] || echo '    },'
      first=0
      echo '    {'
      echo '      "idx": 0,'
      echo '      "version": "7",'
      echo "      \"when\": $when,"
      echo "      \"tag\": \"$tag\","
      echo '      "breakpoints": true'
      if [ "$marked" = 1 ]; then printf -- '-- jade:quiesce\nselect 1;\n' >"$d/$tag.sql"; else printf -- '-- not marked: -- jade:quiesce appears only mid-line\nselect 1;\n' >"$d/$tag.sql"; fi
    done
    echo '    }'
    echo '  ]'
    echo '}'
  } >"$d/meta/_journal.json"
}

echo "pending_quiesce_migrations"
fresh detect
journal 0009_a:1000:0 0010_b:2000:0 0011_c:3000:1 0012_d:4000:0
D="$JADE_DIR/src/apps/api/drizzle"
run_case <<EOF
pending_quiesce_migrations "$D/meta/_journal.json" "$D" 0
EOF
[ "$STATUS" = 0 ] && [ "$OUT" = "0011_c" ] && ok "a new database: the marked migration is pending" || bad "new database (status $STATUS, out: $OUT)"
run_case <<EOF
pending_quiesce_migrations "$D/meta/_journal.json" "$D" 2000
EOF
[ "$STATUS" = 0 ] && [ "$OUT" = "0011_c" ] && ok "applied up to 0010: 0011 is pending and marked" || bad "up to 0010 (status $STATUS, out: $OUT)"
run_case <<EOF
pending_quiesce_migrations "$D/meta/_journal.json" "$D" 3000
EOF
[ "$STATUS" = 0 ] && [ -z "$OUT" ] && ok "0011 applied already: nothing (0012 isn't marked; a mid-line marker doesn't count)" || bad "after 0011 (status $STATUS, out: $OUT)"
run_case <<EOF
pending_quiesce_migrations "$D/meta/_journal.json" "$D" 9000
EOF
[ "$STATUS" = 0 ] && [ -z "$OUT" ] && ok "everything applied: nothing" || bad "all applied (status $STATUS, out: $OUT)"
run_case <<EOF
pending_quiesce_migrations "$D/meta/_journal.json" "$D" "not a number"
EOF
[ "$STATUS" != 0 ] && ok "a bad last-applied value is an error, not a guess" || bad "bad value (status $STATUS)"
run_case <<EOF
pending_quiesce_migrations "$D/meta/missing.json" "$D" 0
EOF
[ "$STATUS" != 0 ] && ok "a missing journal is an error" || bad "missing journal (status $STATUS)"
rm "$D/0012_d.sql"
run_case <<EOF
pending_quiesce_migrations "$D/meta/_journal.json" "$D" 3000
EOF
[ "$STATUS" != 0 ] && [[ "$OUT" == *"0012_d.sql is missing"* ]] && ok "a pending migration file that is missing is an error" || bad "missing sql (status $STATUS, out: $OUT)"

echo "the repo's own migrations"
RD="$REPO/apps/api/drizzle"
w() { sed -nE "/\"tag\": \"$1\"/{x;p;};h" "$RD/meta/_journal.json" | sed -nE 's/.*"when": ([0-9]+).*/\1/p'; }
W10="$(w 0010_memory_and_notes)"
W11="$(w 0011_move_notes_to_timeline)"
[[ "$W10" =~ ^[0-9]+$ && "$W11" =~ ^[0-9]+$ ]] && ok "found the journal times of 0010 and 0011" || bad "journal times ($W10 / $W11)"
run_case <<EOF
pending_quiesce_migrations "$RD/meta/_journal.json" "$RD" "$W10"
EOF
[ "$STATUS" = 0 ] && [ "$OUT" = "0011_move_notes_to_timeline" ] && ok "production at 0010: 0011 quiesces the deploy" || bad "repo at 0010 (status $STATUS, out: $OUT)"
run_case <<EOF
pending_quiesce_migrations "$RD/meta/_journal.json" "$RD" "$W11"
EOF
[ "$STATUS" = 0 ] && [ -z "$OUT" ] && ok "after 0011: later deploys don't stop the app" || bad "repo after 0011 (status $STATUS, out: $OUT)"

echo "run_migrations"
fresh quiet
journal 0010_b:2000:0 0011_c:3000:1
run_case <<'EOF'
export FAKE_LAST=3000 PREV=old IMAGE_TAG=new
run_migrations
echo "QUIESCED=${QUIESCED:-}"
EOF
[ "$STATUS" = 0 ] && ! calls | grep -q backup && ! calls | grep -q "stop api worker" && calls | grep -q "^dc run --rm --no-deps -T api node dist/migrate-cli.js$" && [[ "$OUT" == *"QUIESCED="* && "$OUT" != *"QUIESCED=1"* ]] &&
  ok "nothing marked pending: migrate with the app running, no backup, no stop" || bad "unmarked (status $STATUS, out: $OUT, calls: $(calls))"

fresh quiesce
journal 0010_b:2000:0 0011_c:3000:1
run_case <<'EOF'
export FAKE_LAST=2000 PREV=old IMAGE_TAG=new
run_migrations
echo "QUIESCED=${QUIESCED:-}"
quiesce_handover # step 6 starts the new images
EOF
order="$(calls | grep -E '^(backup|dc stop|dc run)' | cut -c1-12 | tr '\n' '|')"
[ "$STATUS" = 0 ] && [ "$order" = "backup|dc stop api |dc run --rm |" ] && [[ "$OUT" == *"QUIESCED=1"* ]] && [[ "$OUT" == *"0011_c"* ]] &&
  ok "a marked migration pending: backup, then stop api and worker, then migrate" || bad "quiesce order (status $STATUS, order: $order, out: $OUT)"
calls | grep -qx "dc stop api worker" && ok "stops exactly api and worker (Caddy and Postgres stay up)" || bad "stop command ($(calls))"
! calls | grep -q "^up on" && ok "once step 6 has begun, the trap is gone: nothing restarts the old tag" || bad "handover (calls: $(calls))"

fresh newdb
journal 0010_b:2000:0 0011_c:3000:1
run_case <<'EOF'
export FAKE_HAS_TABLE=f PREV= IMAGE_TAG=new
run_migrations
EOF
[ "$STATUS" = 0 ] && calls | grep -q backup && ok "a database with no migrations table counts as new (0): it quiesces too" || bad "new db (status $STATUS, calls: $(calls))"

fresh backupfails
journal 0010_b:2000:0 0011_c:3000:1
run_case <<'EOF'
export FAKE_LAST=2000 FAKE_BACKUP_FAIL=1 PREV=old IMAGE_TAG=new
run_migrations
EOF
[ "$STATUS" != 0 ] && ! calls | grep -q "stop api" && ! calls | grep -q "^dc run" && [[ "$OUT" == *"the backup failed; nothing was stopped or migrated"* ]] &&
  ok "a failed backup stops the deploy before anything is stopped or migrated" || bad "backup fails (status $STATUS, calls: $(calls))"

fresh badread
journal 0010_b:2000:0 0011_c:3000:1
run_case <<'EOF'
export FAKE_LAST="ERROR: relation" PREV=old IMAGE_TAG=new
run_migrations
EOF
[ "$STATUS" != 0 ] && ! calls | grep -qE "backup|stop api|^dc run" && ok "an unreadable migrations table stops the deploy without touching anything" || bad "bad read (status $STATUS, calls: $(calls))"

fresh migratefails
journal 0010_b:2000:0 0011_c:3000:1
run_case <<'EOF'
export FAKE_LAST=2000 FAKE_MIGRATE_FAIL=1 PREV=old IMAGE_TAG=new
run_migrations
EOF
[ "$STATUS" != 0 ] && calls | grep -qx "up on old up -d api worker" && [[ "$OUT" == *"starting old's api and worker again"* ]] && [[ "$OUT" == *"migrations failed"* ]] &&
  ok "a failed quiesced migration starts the previous api and worker again, then stops the deploy" || bad "migrate fails (status $STATUS, out: $OUT, calls: $(calls))"

fresh migratefails-unquiesced
journal 0010_b:2000:0 0011_c:3000:1
run_case <<'EOF'
export FAKE_LAST=3000 FAKE_MIGRATE_FAIL=1 PREV=old IMAGE_TAG=new
run_migrations
EOF
[ "$STATUS" != 0 ] && ! calls | grep -q "dc up" && ok "a failed migration with the app still running starts nothing" || bad "migrate fails, not quiesced (status $STATUS, calls: $(calls))"

fresh psqlfails
journal 0010_b:2000:0 0011_c:3000:1
run_case <<'EOF'
export FAKE_PSQL_FAIL=1 PREV=old IMAGE_TAG=new
run_migrations
EOF
[ "$STATUS" != 0 ] && ! calls | grep -qE "backup|stop api|^dc run" && [[ "$OUT" == *"could not read which migrations"* ]] &&
  ok "psql failing is an error, never \"nothing applied\"" || bad "psql fails (status $STATUS, out: $OUT, calls: $(calls))"

echo "killed while api and worker are down"
starts() { { cat "$JADE_DIR/slow" 2>/dev/null || true; } | grep -c started || true; }
# kill_case NAME SIGNAL [after]: a quiesced deploy whose migration is slow gets SIGNAL mid-migration (or, with
# "after", during a slow step 6 that began after quiesce_handover); waits for it to end.
kill_case() {
  fresh "kill-$1"
  journal 0010_b:2000:0 0011_c:3000:1
  local script="$WORK/kill-$1.sh" pid want=1 reader=""
  {
    echo 'set -euo pipefail'
    printf 'export JADE_DIR=%q\n' "$JADE_DIR"
    printf 'source %q\n' "$HERE/lib.sh"
    sed -n '/^dc() {$/,/^}$/p' "$WORK/case.sh"
    echo 'export FAKE_LAST=2000 PREV=old IMAGE_TAG=new'
    if [ "${3:-}" = after ]; then
      echo 'run_migrations; quiesce_handover; FAKE_MIGRATE_SLEEP=100 dc run slow-step-6'
    else
      echo 'FAKE_MIGRATE_SLEEP=100 run_migrations'
    fi
  } >"$script"
  # Job control on, so the background deploy doesn't start with SIGINT ignored (as a non-interactive shell's
  # background jobs do); off again right after.
  set -m
  if [ "${3:-}" = closed ]; then
    # The ssh session is gone: the deploy's output goes to a pipe whose reader quits once the migration starts.
    mkfifo "$WORK/fifo-$1"
    bash "$script" >"$WORK/fifo-$1" 2>&1 &
    pid=$!
    { until [ "$(starts)" -ge 1 ]; do sleep 0.1; done; } <"$WORK/fifo-$1" &
    reader=$!
  else
    bash "$script" >"$WORK/kill-$1.out" 2>&1 &
    pid=$!
  fi
  set +m
  for _ in $(seq 1 50); do
    [ "$(starts)" -ge "$want" ] && break
    sleep 0.1
  done
  [ "$(starts)" -ge "$want" ] || bad "$1: the slow step never started"
  if [ -n "$reader" ]; then wait "$reader" || true; fi
  kill "-$2" "$pid"
  set +e
  { wait "$pid"; } 2>/dev/null
  STATUS=$?
  set -e
  OUT="$(cat "$WORK/kill-$1.out" 2>/dev/null || true)"
}
for sig in HUP TERM INT; do
  kill_case "$sig" "$sig"
  [ "$STATUS" != 0 ] && calls | grep -qx "up on old up -d api worker" && [ "$(calls | grep -c '^up on')" = 1 ] && [[ "$OUT" == *"starting old's api and worker again"* ]] &&
    ok "SIG$sig mid-migration: api and worker start again on the previous tag, once" || bad "SIG$sig (status $STATUS, out: $OUT, calls: $(calls))"
done
kill_case closed HUP closed
[ "$STATUS" != 0 ] && calls | grep -qx "up on old up -d api worker" && ok "the session's output already gone (SIGPIPE on write): the trap still restarts the previous tag" ||
  bad "closed output (status $STATUS, calls: $(calls))"
kill_case after-handover TERM after
[ "$STATUS" != 0 ] && [ "$(starts)" = 1 ] && ! calls | grep -q "^up on old" && ok "killed after step 6 began: the trap is gone (the health check's rollback owns recovery)" ||
  bad "after handover (status $STATUS, calls: $(calls))"

echo "server-deploy.sh"
grep -q '^run_migrations$' "$HERE/server-deploy.sh" && ! grep -q '^dc run --rm --no-deps -T api node dist/migrate-cli.js' "$HERE/server-deploy.sh" &&
  ok "step 5 migrates through run_migrations" || bad "server-deploy.sh does not call run_migrations"
step6="$(grep -n -A3 'say "6/8' "$HERE/server-deploy.sh")"
[[ "$step6" == *"quiesce_handover"*"dc up -d --wait"* ]] && ok "step 6 ends the restart trap right before it starts the new images" || bad "server-deploy.sh step 6 has no quiesce_handover before dc up"

echo
echo "$PASS passed, $FAIL failed"
[ "$FAIL" = 0 ]
