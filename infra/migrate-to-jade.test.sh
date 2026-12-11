#!/usr/bin/env bash
# Tests for infra/migrate-to-jade.sh, run on the Mac with a fake root and fake docker/curl/systemd-run (no server, no
# Docker):
#   bash infra/migrate-to-jade.test.sh
# Each case builds a server as it is before the rename (/opt/steward, compose project steward, volumes steward_*),
# runs the server side of the migration, and checks the files, volumes, "containers", result and output afterwards.
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="$HERE/migrate-to-jade.sh"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
PASS=0
FAIL=0
ok() { PASS=$((PASS + 1)); printf '  ok   %s\n' "$1"; }
bad() { FAIL=$((FAIL + 1)); printf '  FAIL %s\n' "$1"; }
check() { if eval "$2"; then ok "$1"; else bad "$1"; fi; }

# --- fake tools -----------------------------------------------------------------------------------------------------
BIN="$WORK/bin"
mkdir -p "$BIN"
cat >"$BIN/docker" <<'DOCKER'
#!/bin/bash
S="$FAKE_DOCKER"
echo "docker $*" >>"$S/log"
running() { cat "$S/running" 2>/dev/null; }
has() { printf '%s\n' "$@" | grep -qx -- "$NEEDLE"; }
case "$1" in
  info) echo "$S" ;;
  volume)
    case "$2" in
      inspect) if [ "$3" = -f ]; then [ -d "$S/volumes/$5" ] && echo "$S/volumes/$5"; else [ -d "$S/volumes/$3" ]; fi ;;
      create) mkdir "$S/volumes/${!#}" ;;
      rm) rm -rf "$S/volumes/$3" ;;
    esac
    ;;
  ps)
    p="$(printf '%s\n' "$@" | sed -n 's/^label=com.docker.compose.project=//p')"
    svc="$(printf '%s\n' "$@" | sed -n 's/^label=com.docker.compose.service=//p')"
    running | awk -v p="$p" -v s="$svc" '$1 == p && (s == "" || $2 == s) { print $1 "-" $2 }'
    ;;
  inspect) echo true ;;
  exec)
    all="$*"
    case "$all" in
      *pg_dump*) echo "PGDMP fake dump" ;;
      *pg_restore*) cat >/dev/null; [ -z "${FAKE_BAD_DUMP:-}" ] ;;
      *pg_isready*) exit 0 ;;
      *"left(rolpassword"*) [ -n "${FAKE_MD5:-}" ] && echo md5abc || echo SCRAM-SHA-256 ;;
      *"sha256(rolpassword"*) if [ -n "${FAKE_HASH_CHANGES:-}" ] && [[ "$all" == *"rolname = 'jade'"* ]]; then echo hash-b; else echo hash-a; fi ;;
      *string_agg*) echo jade ;;
      *) exit 0 ;;
    esac
    ;;
  compose)
    [ "$2" = version ] && { echo 2.30.0; exit 0; }
    p="$(printf '%s\n' "$@" | awk 'prev == "-p" { print; exit } { prev = $0 }')"
    sub="$(printf '%s\n' "$@" | grep -m1 -xE 'up|down|stop|exec')"
    case "$sub" in
      down | stop) running | awk -v p="$p" '$1 != p' >"$S/running.new"; mv "$S/running.new" "$S/running" ;;
      exec) [ -z "${FAIL_INTERNAL:-}" ] ;;
      up)
        svcs="$(printf '%s\n' "$@" | grep -xE 'caddy|web|api|worker|postgres')"
        [ -n "$svcs" ] || svcs="caddy web api worker postgres"
        if [ "$p" = jade ]; then
          printf '%s\n' $svcs | grep -qx postgres && [ -n "${FAKE_UP_SLEEP:-}" ] && sleep "$FAKE_UP_SLEEP"
          printf '%s\n' $svcs | grep -qx postgres && [ -n "${FAIL_UP_JADE:-}" ] && exit 1
          printf '%s\n' $svcs | grep -qx caddy && [ -n "${FAIL_CADDY_JADE:-}" ] && { echo "jade caddy" >>"$S/running"; exit 1; }
        else
          [ -n "${FAKE_ROLLBACK_SLEEP:-}" ] && sleep "$FAKE_ROLLBACK_SLEEP"
        fi
        for s in $svcs; do echo "$p $s" >>"$S/running"; done
        ;;
    esac
    ;;
  run)
    if printf '%s\n' "$@" | grep -qx -- -d; then echo tmp; exit 0; fi
    from="" to="" d=""
    for a in "$@"; do
      case "$a" in *:/from:ro) from="${a%%:*}" ;; *:/to) to="${a%%:*}" ;; *:/d:ro) d="${a%%:*}" ;; esac
    done
    if [ -n "$from" ]; then
      cp -a "$S/volumes/$from/." "$S/volumes/$to/"
      [ -n "${FAKE_COPY_DIFF:-}" ] && echo extra >>"$S/volumes/$to/sub/file"
    fi
    if [ -n "$d" ]; then
      cd "$S/volumes/$d" || exit 1
      n="$(find . -type f | wc -l | tr -d ' ')"
      h="$(find . -type f | sed 's|^\./||' | while read -r f; do echo "$f $(stat -f %z "$f")"; done | LC_ALL=C sort | shasum -a 256 | cut -d' ' -f1)"
      echo "$n $h"
    fi
    ;;
  rm)
    shift
    for c in "$@"; do [ "$c" = -f ] && continue; running | awk -v c="$c" '$1 "-" $2 != c' >"$S/running.new"; mv "$S/running.new" "$S/running"; done
    ;;
  image) [ "$2" = ls ] && printf 'aaa111\nbbb222\n'; exit 0 ;;
  *) exit 0 ;;
esac
DOCKER
cat >"$BIN/curl" <<'CURL'
#!/bin/bash
S="$FAKE_DOCKER"
grep -q ' postgres$' "$S/running" 2>/dev/null && grep -q ' caddy$' "$S/running" 2>/dev/null || exit 7
if grep -q '^jade caddy$' "$S/running" && [ -n "${FAIL_HEALTH_JADE:-}" ]; then exit 22; fi
case "$*" in *http_code*) printf 200 ;; *) printf '{"db":"ok","version":"0.0.0"}' ;; esac
CURL
printf '#!/bin/bash\nexit 0\n' >"$BIN/flock"
# GNU sed -i on the server; BSD sed here.
printf '#!/bin/bash\nif [ "$1" = -i ]; then shift; exec /usr/bin/sed -i "" "$@"; fi\nexec /usr/bin/sed "$@"\n' >"$BIN/sed"
# systemd-run: records its arguments, then runs the command detached with the --setenv variables.
cat >"$BIN/systemd-run" <<'SDRUN'
#!/bin/bash
echo "systemd-run $*" >>"$FAKE_DOCKER/log"
envs=()
while [ $# -gt 0 ]; do
  case "$1" in --setenv=*) envs+=("${1#--setenv=}") ;; --*) ;; *) break ;; esac
  shift
done
nohup env "${envs[@]}" "$@" </dev/null >/dev/null 2>&1 &
SDRUN
chmod +x "$BIN"/*

# --- a server as it is before the rename -----------------------------------------------------------------------------
ENV_BEFORE='# settings
STEWARD_HOST=steward.test.example
WEB_ORIGIN=https://steward.test.example
POSTGRES_PASSWORD=pw-secret
DATABASE_URL=postgres://steward:pw-secret@postgres:5432/steward
STEWARD_MASTER_KEY=master-secret
AGENT_KEY_PEPPER=pepper-secret
STEWARD_SUBNET=10.203.57.0/24
TRUSTED_PROXY_CIDRS=10.203.57.0/24'

setup() { # → $R (fake root), $D (fake docker state)
  local c="$WORK/$1"
  R="$c/root" D="$c/docker"
  mkdir -p "$R/opt/steward/src/infra" "$R/opt/steward/backups" "$R/opt/steward/src-jade/infra" "$R/etc/cron.d" "$D/volumes"
  printf '%s\n' "$ENV_BEFORE" >"$R/opt/steward/.env"
  chmod 600 "$R/opt/steward/.env"
  echo aaa111 >"$R/opt/steward/.current-tag"
  echo old >"$R/opt/steward/src/MARK"
  echo new >"$R/opt/steward/src-jade/MARK"
  cp "$SCRIPT" "$R/opt/steward/src-jade/infra/migrate-to-jade.sh"
  printf '#!/bin/bash\necho cron >"$MIGRATE_TEST_ROOT/etc/cron.d/jade-backup"\n' >"$R/opt/steward/src-jade/infra/backup.sh"
  echo "17 3 * * * root old" >"$R/etc/cron.d/steward-backup"
  for v in pgdata caddy_data caddy_config; do mkdir -p "$D/volumes/steward_$v/sub" && echo "$v" >"$D/volumes/steward_$v/sub/file"; done
  for s in caddy web api worker postgres; do echo "steward $s" >>"$D/running"; done
}
RES() { cat "$D/result" 2>/dev/null; }
migrate() { # extra env as args; → $OUT, $CODE (result file: $D/result)
  OUT="$(env PATH="$BIN:$PATH" MIGRATE_TEST_ROOT="$R" FAKE_DOCKER="$D" MIGRATE_HEALTH_WAIT=1 MIGRATE_RESULT="$D/result" "$@" bash "$SCRIPT" --server-migrate 2>&1)"
  CODE=$?
}
migrate_bg() { # runs in the background with a log; → $PID
  env PATH="$BIN:$PATH" MIGRATE_TEST_ROOT="$R" FAKE_DOCKER="$D" MIGRATE_HEALTH_WAIT=1 MIGRATE_RESULT="$D/result" MIGRATE_LOG="$D/migrate.log" "$@" bash "$SCRIPT" --server-migrate >/dev/null 2>&1 &
  PID=$!
}
wait_file() { local i=0; until grep -q "$2" "$1" 2>/dev/null; do i=$((i + 1)); [ "$i" -lt 100 ] || return 1; sleep 0.1; done; }
no_secrets() { ! printf '%s' "$OUT" | grep -Eq 'pw-secret|master-secret|pepper-secret' && ! grep -Eq 'pw-secret|master-secret' "$D/log"; }
untouched_old() { [ -f "$D/volumes/steward_pgdata/sub/file" ] && [ "$(cat "$D/volumes/steward_pgdata/sub/file")" = pgdata ]; }
rolled_back() {
  [ -d "$R/opt/steward" ] && [ ! -e "$R/opt/jade" ] &&
    [ "$(cat "$R/opt/steward/.env")" = "$ENV_BEFORE" ] && [ "$(cat "$R/opt/steward/src/MARK")" = old ] &&
    [ -e "$R/etc/cron.d/steward-backup" ] && [ ! -e "$R/etc/cron.d/jade-backup" ] &&
    [ ! -d "$D/volumes/jade_pgdata" ] && untouched_old &&
    grep -q '^steward postgres$' "$D/running" && grep -q '^steward caddy$' "$D/running" && ! grep -q '^jade ' "$D/running" &&
    [ "$(RES)" = rolled-back ]
}
partial() {
  [ "$(RES)" = partial ] && [ -d "$D/volumes/jade_pgdata" ] && [ -e "$R/opt/jade/.migration-partial" ] &&
    ! grep -q '^steward ' "$D/running" && ! grep -q '^jade ' "$D/running" && untouched_old &&
    ! grep -q "volume rm jade_pgdata" "$D/log"
}
only_ours() { # every container/volume removed or stopped is jade*/steward*; no steward volume removed; never down -v
  ! grep -q "volume rm steward_" "$D/log" && ! grep -Eq -- "compose .* down.* -v( |$)" "$D/log" &&
    ! grep -E "^docker (rm|stop)( |$)" "$D/log" | tr ' ' '\n' | grep -v -E "^(docker|rm|stop|-f|-t|30)?$" | grep -qv -E "^(jade|steward)"
}
line_of() { grep -n -- "$1" "$D/log" | head -1 | cut -d: -f1; }

echo "migrate-to-jade.sh"

setup ok
migrate
check "migrates: exit 0, result migrated" '[ "$CODE" = 0 ] && [ "$(RES)" = migrated ]'
check "moves /opt/steward to /opt/jade; the old path is a FILE saying where it went" '[ -f "$R/opt/steward" ] && grep -q "moved to $R/opt/jade; deploy from a commit after the Jade rename" "$R/opt/steward" && [ -e "$R/opt/jade/.env" ]'
check "an old deploy.sh stops on that file before copying (install -d fails)" '! install -d -m 755 "$R/opt/steward" "$R/opt/steward/src" 2>/dev/null'
check "the new source is in src, the old one in src-steward" '[ "$(cat "$R/opt/jade/src/MARK")" = new ] && [ "$(cat "$R/opt/jade/src-steward/MARK")" = old ]'
check ".env keys renamed and DATABASE_URL points at jade" 'grep -qx "JADE_HOST=steward.test.example" "$R/opt/jade/.env" && grep -qx "JADE_MASTER_KEY=master-secret" "$R/opt/jade/.env" && grep -qx "JADE_SUBNET=10.203.57.0/24" "$R/opt/jade/.env" && grep -qx "DATABASE_URL=postgres://jade:pw-secret@postgres:5432/jade" "$R/opt/jade/.env" && ! grep -q "^STEWARD_" "$R/opt/jade/.env"'
check "the old .env is kept, mode 600" '[ "$(cat "$R/opt/jade/.env.pre-migration")" = "$ENV_BEFORE" ] && [ "$(stat -f %Lp "$R/opt/jade/.env.pre-migration")" = 600 ] && [ "$(stat -f %Lp "$R/opt/jade/.env")" = 600 ]'
check "volumes copied (files compared), old ones untouched" 'for v in pgdata caddy_data caddy_config; do cmp -s "$D/volumes/jade_$v/sub/file" "$D/volumes/steward_$v/sub/file" || exit 1; done; untouched_old'
check "a dump was taken first and read back in full" 'ls "$R"/opt/jade/backups/pre-jade-migration-*.dump >/dev/null 2>&1 && grep -q "pg_restore -f /dev/null" "$D/log"'
check "the cron file is swapped" '[ -e "$R/etc/cron.d/jade-backup" ] && [ ! -e "$R/etc/cron.d/steward-backup" ] && [ -e "$R/opt/jade/.cron-steward-backup" ]'
check "runs as project jade; steward stopped" 'grep -q "^jade postgres$" "$D/running" && grep -q "^jade caddy$" "$D/running" && ! grep -q "^steward " "$D/running"'
check "renames db and role; the password hash is compared by sha256 before and after" 'grep -q "alter database steward rename to jade" "$D/log" && grep -q "alter role steward rename to jade" "$D/log" && [ "$(grep -c "sha256(rolpassword" "$D/log")" = 2 ]'
check "Caddy and the worker start only after the inside check of postgres/api/web" '[ "$(line_of "up -d .* postgres api web")" -lt "$(line_of "exec -T api")" ] && [ "$(line_of "exec -T web")" -lt "$(line_of "up -d .* caddy worker")" ]'
check "images get their new names" 'grep -q "docker tag steward-api:aaa111 jade-api:aaa111" "$D/log" && grep -q "docker tag steward-web:bbb222 jade-web:bbb222" "$D/log"'
check "never removes a steward volume or touches other containers" only_ours
check "never prints or passes a secret on a command line" no_secrets
migrate
check "a second run: already migrated, exit 0, nothing done" '[ "$CODE" = 0 ] && printf "%s" "$OUT" | grep -q "Already migrated" && [ "$(RES)" = already-migrated ]'

setup bad-dump
migrate FAKE_BAD_DUMP=1
check "a dump that doesn't read back: stops before changing anything" '[ "$CODE" = 1 ] && [ "$(RES)" = unchanged ] && [ -d "$R/opt/steward" ] && grep -q "^steward caddy$" "$D/running" && ! grep -q "compose .* down" "$D/log"'

setup up-fails
migrate FAIL_UP_JADE=1
check "new stack fails to start (before Caddy): loud full rollback, steward runs" '[ "$CODE" = 1 ] && printf "%s" "$OUT" | grep -q "ROLLED BACK" && rolled_back'
check "...and no secret printed" no_secrets

setup inside-fails
migrate FAIL_INTERNAL=1
check "inside health fails (before Caddy): full rollback, Caddy never started as jade" '[ "$CODE" = 1 ] && rolled_back && ! grep -q "up -d .* caddy worker" "$D/log"'

setup copy-differs
migrate FAKE_COPY_DIFF=1
check "a copied volume that differs: rolled back" '[ "$CODE" = 1 ] && printf "%s" "$OUT" | grep -q "differs from steward_" && rolled_back'

setup hash-changes
migrate FAKE_HASH_CHANGES=1
check "the password hash changes in the rename: rolled back" '[ "$CODE" = 1 ] && printf "%s" "$OUT" | grep -q "password hash changed" && rolled_back'

setup md5
migrate FAKE_MD5=1
check "an MD5 password stops before the rename: rolled back" '[ "$CODE" = 1 ] && printf "%s" "$OUT" | grep -q "SCRAM" && rolled_back && ! grep -q "rename to jade" "$D/log"'

setup public-health-fails
migrate FAIL_HEALTH_JADE=1
check "health through Caddy fails (after public): partial, jade_pgdata kept, old stack NOT started" '[ "$CODE" = 1 ] && partial && printf "%s" "$OUT" | grep -q "NOTHING IS DELETED" && printf "%s" "$OUT" | grep -q "Recovery"'
check "...the files stay migrated (nothing put back)" '[ -f "$R/opt/steward" ] && grep -q "^DATABASE_URL=postgres://jade:" "$R/opt/jade/.env"'
migrate
check "...a re-run sees the partial state and stops" '[ "$CODE" = 1 ] && printf "%s" "$OUT" | grep -q "half-way" && [ "$(RES)" = unchanged ]'

setup caddy-fails
migrate FAIL_CADDY_JADE=1
check "Caddy fails to start: partial too (it may have served a request), jade_pgdata kept" '[ "$CODE" = 1 ] && partial'

setup term-during-start
migrate_bg FAKE_UP_SLEEP=2
wait_file "$D/log" "postgres api web"
kill -TERM "$PID"
wait "$PID"
check "SIGTERM while the new stack starts (before Caddy): full rollback completes" 'rolled_back && grep -q "ROLLED BACK" "$D/migrate.log"'

setup term-during-rollback
migrate_bg FAIL_UP_JADE=1 FAKE_ROLLBACK_SLEEP=2
wait_file "$D/migrate.log" "PUTTING EVERYTHING BACK"
kill -TERM "$PID" 2>/dev/null
kill -HUP "$PID" 2>/dev/null
kill -INT "$PID" 2>/dev/null
wait "$PID"
check "SIGTERM/HUP/INT during the rollback are ignored: it finishes" 'rolled_back'

setup detached
OUT="$(env PATH="$BIN:$PATH" MIGRATE_TEST_ROOT="$R" FAKE_DOCKER="$D" MIGRATE_HEALTH_WAIT=1 bash "$R/opt/steward/src-jade/infra/migrate-to-jade.sh" --server-start 2>&1)"
LOG="$(printf '%s\n' "$OUT" | sed -n 's/^LOG //p')"
RESULT="$(printf '%s\n' "$OUT" | sed -n 's/^RESULT //p')"
check "--server-start returns at once with the unit, the log (600) and the result file" 'printf "%s" "$OUT" | grep -q "^UNIT jade-migrate-" && printf "%s" "$OUT" | grep -q "^HOW systemctl status jade-migrate-" && [ "$(stat -f %Lp "$LOG")" = 600 ] && grep -q "systemd-run --unit=jade-migrate-.* --collect" "$D/log"'
i=0
until [ -s "$RESULT" ] || [ "$i" -ge 100 ]; do i=$((i + 1)); sleep 0.1; done
check "...the detached run migrates and writes its result and log" '[ "$(cat "$RESULT")" = migrated ] && grep -q "Migrated. Project jade" "$LOG" && ! grep -Eq "pw-secret|master-secret" "$LOG"'

setup fresh
rm -rf "$R/opt/steward" "$D/volumes"/* "$D/running"
migrate
check "a fresh server: nothing to migrate, exit 0" '[ "$CODE" = 0 ] && printf "%s" "$OUT" | grep -q "Nothing to migrate" && [ "$(RES)" = fresh ]'

setup half-way
mkdir -p "$D/volumes/jade_pgdata"
migrate
check "half-way state: stops, changes nothing" '[ "$CODE" = 1 ] && printf "%s" "$OUT" | grep -q "half-way" && [ ! -e "$R/opt/jade" ] && grep -q "^steward postgres$" "$D/running" && ! grep -q "docker compose" "$D/log"'

setup unhealthy-before
: >"$D/running"
migrate
check "postgres down before the start: stops, changes nothing" '[ "$CODE" = 1 ] && printf "%s" "$OUT" | grep -q "postgres container is not running" && [ ! -e "$R/opt/jade" ]'

setup bad-name
migrate MIGRATE_TO='Jade;rm'
check "MIGRATE_FROM/MIGRATE_TO are validated" '[ "$CODE" = 2 ] && printf "%s" "$OUT" | grep -q "one lower-case word"'

DRY="$(bash "$SCRIPT" --dry-run 2>&1)"
check "--dry-run prints the plan and runs nothing" '[ $? = 0 ] && printf "%s" "$DRY" | grep -q "DRY RUN" && printf "%s" "$DRY" | grep -q "systemd-run" && printf "%s" "$DRY" | grep -q "KEEP jade_pgdata"'

printf '\n%s passed, %s failed\n' "$PASS" "$FAIL"
[ "$FAIL" = 0 ]
