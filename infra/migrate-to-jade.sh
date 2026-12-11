#!/usr/bin/env bash
# One-time move of a server installed before the rename (Steward → Jade) to the Jade names. Run it ONCE from the repo
# on your machine, from a clean tree, BEFORE the first deploy of this version:
#   infra/migrate-to-jade.sh --dry-run   # print the plan; touches nothing (no ssh)
#   infra/migrate-to-jade.sh --check     # only report the server's state (read only)
#   infra/migrate-to-jade.sh             # migrate
# Then deploy as usual: infra/deploy.sh.
#
# Env: JADE_SSH (required: the ssh target of your server).
#
# The server half runs DETACHED (a transient systemd unit, or setsid+nohup without systemd), writing to a root-only log
# in /var/log. The Mac only follows that log, so a dropped ssh or Ctrl-C on the Mac never interrupts the server: the
# migration (or its rollback) runs to the end. The output shows how to reattach (the log, systemctl status, the result).
#
# What it does on the server (root), in order:
#   a  a fresh pg_dump of the live database to /opt/steward/backups/pre-jade-migration-<time>.dump, checked by reading
#      it back in full (pg_restore -f /dev/null)
#   b  stops the old stack (compose project "steward": caddy, web, api, worker, postgres). Volumes are never removed.
#   c  copies each old volume into a new one (steward_pgdata → jade_pgdata, steward_caddy_data → jade_caddy_data so
#      the TLS certificates survive, steward_caddy_config → jade_caddy_config) and compares the files (names, sizes,
#      count). The old volumes stay untouched.
#   d  renames the database and its role (steward → jade) INSIDE THE COPY, with a temporary Postgres container (no
#      network). The password is a SCRAM hash, which a role rename keeps: the script checks the hash is SCRAM before and
#      byte-identical after (it compares a sha256 of it, never the hash itself).
#   e  moves /opt/steward → /opt/jade and leaves a plain FILE at /opt/steward saying where it went (so a deploy from a
#      commit before the rename fails before it copies anything), puts the new source in place, renames the .env keys
#      STEWARD_* → JADE_* and the DATABASE_URL user and database (the old file stays as .env.pre-migration, mode 600),
#      swaps the backup cron file, and gives the current images their new names.
#   f  starts postgres, api and web as compose project "jade" on the SAME image tag that was running and checks them
#      from inside (the api's /healthz says the database is ok; the web answers 200). Only then Caddy and the worker:
#      from that moment the public can write to the new database. Then https://<host>/api/healthz and https://<host>/.
#   g  a failure BEFORE Caddy starts puts everything back (old path, old .env, old cron file, the copies removed, the old
#      project on the old volumes), checks it is healthy, and says so loudly.
#      A failure AFTER Caddy started never removes jade_pgdata (it may hold real writes): the jade stack is stopped, the
#      state is marked partial (/opt/jade/.migration-partial, which also stops deploys), recovery steps are printed, and
#      the old stack is NOT started on the old volume (that would split the data).
# Idempotent: on an already migrated server it says so and exits 0. It touches only containers and volumes whose
# names start with steward or jade, never filebrowser (:8080) or anything else. It never prints a secret.
set -euo pipefail

# MIGRATE_TEST_ROOT and MIGRATE_HEALTH_WAIT exist only for infra/migrate-to-jade.test.sh (a fake root and fake docker).
ROOT="${MIGRATE_TEST_ROOT:-}"
# The names to move from and to. For a later rename, copy this file and change these two defaults (or set them).
OLD_P="${MIGRATE_FROM:-steward}" # rebrand:keep
NEW_P="${MIGRATE_TO:-jade}"
for n in "$OLD_P" "$NEW_P"; do
  [[ "$n" =~ ^[a-z][a-z0-9]*$ ]] || { echo "MIGRATE_FROM/MIGRATE_TO must be one lower-case word: $n" >&2; exit 2; }
done
[ "$OLD_P" != "$NEW_P" ] || { echo "MIGRATE_FROM and MIGRATE_TO are the same" >&2; exit 2; }
OLD_U="$(printf '%s' "$OLD_P" | tr '[:lower:]' '[:upper:]')"
NEW_U="$(printf '%s' "$NEW_P" | tr '[:lower:]' '[:upper:]')"
OLD_DIR="$ROOT/opt/$OLD_P"
NEW_DIR="$ROOT/opt/$NEW_P"
CRON_DIR="$ROOT/etc/cron.d"
LOG_DIR="$ROOT/var/log"
PARTIAL="$NEW_DIR/.migration-partial"
HEALTH_WAIT="${MIGRATE_HEALTH_WAIT:-120}"
VOLUMES=(pgdata caddy_data caddy_config)
TMP_PG="$NEW_P-migrate-pg"
PG_IMAGE=postgres:17-bookworm # already on the server; also used to copy the volumes (no image pull)

say() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
info() { printf '    %s\n' "$*"; }
loud() { printf '\n\033[1;31m!!! %s\033[0m\n' "$*"; }
die() {
  printf '\n\033[1;31mSTOP: %s\033[0m\n' "$*" >&2
  exit 1
}

# ------------------------------------------------------------------------------------------------------------------
# Server side.
# ------------------------------------------------------------------------------------------------------------------

# fresh | legacy | migrated | partial:<why>
server_state() {
  local old_real=0 new_env=0 old_vol=0 new_vol=0
  if [ -e "$PARTIAL" ]; then echo "partial:$PARTIAL exists (a migration stopped after the new stack went public)"; return; fi
  if [ -d "$OLD_DIR" ] && [ ! -L "$OLD_DIR" ] && [ -e "$OLD_DIR/.env" ]; then old_real=1; fi
  [ -e "$NEW_DIR/.env" ] && new_env=1
  docker volume inspect "${OLD_P}_pgdata" >/dev/null 2>&1 && old_vol=1
  docker volume inspect "${NEW_P}_pgdata" >/dev/null 2>&1 && new_vol=1
  if [ "$old_real" = 0 ] && [ "$new_env" = 1 ] && [ "$new_vol" = 1 ]; then echo migrated; return; fi
  if [ "$old_real" = 0 ] && [ "$new_env" = 0 ] && [ "$old_vol" = 0 ] && [ "$new_vol" = 0 ]; then echo fresh; return; fi
  if [ "$old_real" = 1 ] && [ "$new_env" = 0 ] && [ "$old_vol" = 1 ] && [ "$new_vol" = 0 ] && [ ! -e "$NEW_DIR" ]; then echo legacy; return; fi
  echo "partial:$OLD_DIR real=$old_real, $NEW_DIR/.env=$new_env, ${OLD_P}_pgdata=$old_vol, ${NEW_P}_pgdata=$new_vol, $NEW_DIR exists=$([ -e "$NEW_DIR" ] && echo 1 || echo 0)"
}

server_check() {
  local s
  s="$(server_state)"
  echo "STATE $s"
  case "$s" in
    legacy)
      info "running ${OLD_P} containers: $(docker ps --filter "label=com.docker.compose.project=$OLD_P" --format '{{.Names}}' | tr '\n' ' ')"
      info "current tag: $(tr -d '[:space:]' <"$OLD_DIR/.current-tag" 2>/dev/null || echo none)"
      info "database volume: $(du -sh "$(docker volume inspect -f '{{.Mountpoint}}' "${OLD_P}_pgdata")" 2>/dev/null | cut -f1)"
      info "free for Docker: $(df -Ph "$(docker info -f '{{.DockerRootDir}}')" 2>/dev/null | awk 'NR==2{print $4}')"
      ;;
  esac
}

# Starts --server-migrate detached from this ssh session and prints where to follow it. Returns at once.
server_start() {
  [ -n "$ROOT" ] || [ "$(id -u)" = 0 ] || die "run as root"
  local ts unit log result self
  ts="$(date -u +%Y%m%dT%H%M%SZ)"
  unit="$NEW_P-migrate-$ts"
  log="$LOG_DIR/$unit.log"
  result="$LOG_DIR/$unit.result"
  mkdir -p "$LOG_DIR"
  (umask 077 && : >"$log")
  chmod 600 "$log"
  self="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")"
  if command -v systemd-run >/dev/null 2>&1; then
    systemd-run --unit="$unit" --collect --quiet \
      --setenv=MIGRATE_LOG="$log" --setenv=MIGRATE_RESULT="$result" \
      --setenv=MIGRATE_FROM="$OLD_P" --setenv=MIGRATE_TO="$NEW_P" \
      ${ROOT:+--setenv=MIGRATE_TEST_ROOT="$ROOT"} ${MIGRATE_HEALTH_WAIT:+--setenv=MIGRATE_HEALTH_WAIT="$MIGRATE_HEALTH_WAIT"} \
      /bin/bash "$self" --server-migrate
    echo "HOW systemctl status $unit"
  else
    MIGRATE_LOG="$log" MIGRATE_RESULT="$result" setsid nohup bash "$self" --server-migrate </dev/null >>"$log" 2>&1 &
    echo "HOW ps -o pid,cmd -p $! (no systemd: setsid+nohup)"
  fi
  echo "UNIT $unit"
  echo "LOG $log"
  echo "RESULT $result"
}

# key=value lines of .env are never printed; this only reads one value for a comparison.
env_get() { sed -n "s/^$1=//p" "$2" 2>/dev/null | tail -1; }

# Containers of one compose project (by label), optionally one service.
project_ids() { docker ps -aq --filter "label=com.docker.compose.project=$1" ${2:+--filter "label=com.docker.compose.service=$2"}; }

# dc_at DIR PROJECT ARGS…: docker compose for a project whose files live under DIR (IMAGE_TAG must be exported).
dc_at() {
  local dir="$1" project="$2"
  shift 2
  docker compose -p "$project" --env-file "$dir/.env" -f "$dir/src/infra/docker-compose.yml" "$@"
}

# health HOST: through Caddy, the api answers /api/healthz with the database ok, and the site answers 200.
health() {
  local host="$1" body code
  body="$(curl -fsS --max-time 5 --resolve "$host:443:127.0.0.1" "https://$host/api/healthz" 2>/dev/null)" || return 1
  case "$body" in *'"db":"ok"'*) ;; *) return 1 ;; esac
  code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 10 --resolve "$host:443:127.0.0.1" "https://$host/" 2>/dev/null)" || return 1
  [ "$code" = 200 ]
}
# internal_health: the new api and web, from inside their containers (no Caddy, no public traffic yet).
internal_health() {
  IMAGE_TAG="$TAG" dc_at "$NEW_DIR" "$NEW_P" exec -T api node -e \
    "fetch('http://127.0.0.1:3001/healthz').then(r=>r.json()).then(j=>process.exit(j.db==='ok'?0:1),()=>process.exit(1))" >/dev/null 2>&1 &&
    IMAGE_TAG="$TAG" dc_at "$NEW_DIR" "$NEW_P" exec -T web node -e \
      "fetch('http://127.0.0.1:3000/',{redirect:'manual'}).then(r=>process.exit(r.status===200?0:1),()=>process.exit(1))" >/dev/null 2>&1
}
# wait_for SECONDS CMD…: retries CMD every 3 s until it succeeds or the time is up.
wait_for() {
  local deadline=$((SECONDS + $1))
  shift
  until "$@"; do
    [ "$SECONDS" -lt "$deadline" ] || return 1
    sleep 3
  done
}

# sha256 of a role's password hash (to compare before/after the rename without ever showing it).
pw_digest() { docker exec "$TMP_PG" psql -U "$2" -d postgres -tAc "select encode(sha256(rolpassword::bytea), 'hex') from pg_authid where rolname = '$1'"; }
# "<file count> <sha256 of every file's relative path and size>" for a volume.
volume_sum() {
  docker run --rm --network none --entrypoint sh -v "$1:/d:ro" "$PG_IMAGE" -c \
    'cd /d && n=$(find . -type f | wc -l) && h=$(find . -type f -printf "%P %s\n" | LC_ALL=C sort | sha256sum | cut -d" " -f1) && echo "$n $h"'
}

write_result() { if [ -n "${MIGRATE_RESULT:-}" ]; then printf '%s\n' "$1" >"$MIGRATE_RESULT"; fi; }

# Steps done so far, so a failure undoes exactly those (in reverse).
DONE=()
did() { DONE+=("$1"); }
done_step() { case " ${DONE[*]-} " in *" $1 "*) return 0 ;; esac; return 1; }

# The EXIT trap: success, nothing changed, a full rollback (before Caddy) or a stop-and-mark-partial (after Caddy).
# Nothing can interrupt it: signals and SIGPIPE are ignored from its first line, and its output goes to the log.
on_exit() {
  local code=$?
  trap '' INT TERM HUP PIPE
  trap - EXIT
  if [ -n "${MIGRATE_LOG:-}" ]; then exec >>"$MIGRATE_LOG" 2>&1; fi
  set +e
  if [ "$MIGRATED" = 1 ]; then write_result migrated; exit 0; fi
  if [ "${#DONE[@]}" -eq 0 ]; then
    write_result "${RESULT_NOTHING:-unchanged}"
    exit "$code"
  fi
  if [ "$PUBLIC" = 1 ]; then
    stop_partial "$code"
    write_result partial
    exit 1
  fi
  rollback "$code"
  exit 1
}

# After Caddy started: keep every byte of the new database, stop the new stack, mark the state, explain.
stop_partial() {
  loud "MIGRATION FAILED (exit $1) AFTER THE NEW STACK WENT PUBLIC. NOTHING IS DELETED. THE SITE IS STOPPED."
  info "stopping project $NEW_P (containers only; ${NEW_P}_pgdata is kept: it may hold writes made in the last minutes)"
  IMAGE_TAG="$TAG" dc_at "$NEW_DIR" "$NEW_P" stop --timeout 30 >/dev/null 2>&1
  {
    echo "A migration to $NEW_P stopped after Caddy started (exit $1, $(date -u +%FT%TZ)). Deploys stay blocked while this file exists."
    echo "The new database (${NEW_P}_pgdata) may have writes the old one (${OLD_P}_pgdata) doesn't. Don't start the old stack on the old volume."
  } >"$PARTIAL"
  chmod 600 "$PARTIAL"
  cat <<HELP

!!! The old stack was NOT started again: its volume ${OLD_P}_pgdata is as of the dump below, and starting it would split the data.
!!! Recovery, on the server, as root:
      cd $NEW_DIR && export IMAGE_TAG=$TAG
      dc() { docker compose -p $NEW_P --env-file .env -f src/infra/docker-compose.yml "\$@"; }
      dc logs --tail 200 api web caddy worker      # find out what failed
      dc up -d --wait                              # after fixing it: the new stack, on the new database
      rm $PARTIAL                                  # then, once it is healthy (deploys are blocked until then)
!!! Going back to $OLD_P instead means carrying the new writes over first:
      dc up -d --wait postgres && dc exec -T postgres pg_dump -U $NEW_P -d $NEW_P -Fc > /root/$NEW_P-after-cutover.dump
      then restore that into the old database (renamed back) before starting the old stack. Ask before doing this.
!!! Backup taken before the migration: ${DUMP/#$OLD_DIR/$NEW_DIR}
HELP
}

# Before Caddy started: no public write reached the new database, so put everything back as it was.
rollback() {
  loud "MIGRATION FAILED (exit $1) after: ${DONE[*]-}"
  loud "PUTTING EVERYTHING BACK to compose project $OLD_P, $OLD_DIR and the old volumes."
  if done_step started; then
    info "removing project $NEW_P's containers and network"
    docker rm -f $(project_ids "$NEW_P") >/dev/null 2>&1
    docker network rm "${NEW_P}_${NEW_P}" >/dev/null 2>&1
  fi
  docker rm -f "$TMP_PG" >/dev/null 2>&1
  if done_step images; then
    for t in $RETAGGED; do docker image rm "$NEW_P-api:$t" "$NEW_P-web:$t" >/dev/null 2>&1; done
  fi
  if done_step cron; then
    rm -f "$CRON_DIR/$NEW_P-backup"
    [ -e "$NEW_DIR/.cron-$OLD_P-backup" ] && mv "$NEW_DIR/.cron-$OLD_P-backup" "$CRON_DIR/$OLD_P-backup"
  fi
  if done_step env; then
    cp -p "$NEW_DIR/.env.pre-migration" "$NEW_DIR/.env" && chmod 600 "$NEW_DIR/.env" && info ".env restored from .env.pre-migration"
  fi
  if done_step src && [ -d "$NEW_DIR/src-$OLD_P" ]; then
    rm -rf "$NEW_DIR/src" && mv "$NEW_DIR/src-$OLD_P" "$NEW_DIR/src" && info "old source back in src"
  fi
  if done_step moved && [ -d "$NEW_DIR" ]; then
    [ -d "$OLD_DIR" ] || rm -f "$OLD_DIR"
    [ -e "$OLD_DIR" ] || { mv "$NEW_DIR" "$OLD_DIR" && info "moved $NEW_DIR back to $OLD_DIR"; }
  fi
  if done_step volumes; then
    for v in "${VOLUMES[@]}"; do
      case " $CREATED_VOLUMES " in *" ${NEW_P}_$v "*) docker volume rm "${NEW_P}_$v" >/dev/null 2>&1 && info "removed the copy ${NEW_P}_$v" ;; esac
    done
  fi
  if done_step stopped; then
    info "starting project $OLD_P again on its own volumes (tag $TAG)"
    IMAGE_TAG="$TAG" dc_at "$OLD_DIR" "$OLD_P" up -d --wait --wait-timeout 180 --no-build >/dev/null 2>&1
    if wait_for "$HEALTH_WAIT" health "$HOST"; then
      loud "ROLLED BACK. The site runs as before (project $OLD_P, tag $TAG) and is healthy. Nothing was migrated."
      write_result rolled-back
    else
      loud "ROLLBACK DID NOT TURN HEALTHY. THE SITE MAY BE DOWN. The old volumes were never changed; the dump is $DUMP."
      write_result rollback-unhealthy
    fi
  else
    write_result rolled-back
  fi
}

server_migrate() {
  if [ -n "${MIGRATE_LOG:-}" ]; then exec >>"$MIGRATE_LOG" 2>&1; fi
  TAG="" HOST="" DUMP="" CREATED_VOLUMES="" RETAGGED="" MIGRATED=0 PUBLIC=0 RESULT_NOTHING=""
  # From here on, any failure, exit or signal runs on_exit (which undoes only the steps in DONE).
  trap on_exit EXIT
  trap 'exit 1' INT TERM HUP
  trap '' PIPE
  say "Migrate $OLD_P → $NEW_P on $(hostname) · $(date -u +%FT%TZ)"
  [ -n "$ROOT" ] || [ "$(id -u)" = 0 ] || die "run as root"
  local s
  s="$(server_state)"
  case "$s" in
    migrated) RESULT_NOTHING=already-migrated && say "Already migrated: $NEW_DIR and ${NEW_P}_pgdata exist. Nothing to do." && exit 0 ;;
    fresh) RESULT_NOTHING=fresh && say "Nothing to migrate: no old install on this server. infra/deploy.sh makes a new one." && exit 0 ;;
    legacy) ;;
    *) die "the server is half-way ($s). Nothing was changed. Look at it by hand before going on." ;;
  esac
  [ -d "$OLD_DIR/src-$NEW_P" ] || die "the new source is missing ($OLD_DIR/src-$NEW_P). Run this from the Mac, not on the server."
  for t in docker curl flock; do command -v "$t" >/dev/null 2>&1 || die "$t is not installed"; done
  exec 9>"$OLD_DIR/.deploy.lock"
  flock -n 9 || die "a deploy or rollback is running (lock $OLD_DIR/.deploy.lock). Wait for it."

  TAG="$(tr -d '[:space:]' <"$OLD_DIR/.current-tag" 2>/dev/null || true)"
  [ -n "$TAG" ] || die "no $OLD_DIR/.current-tag: don't know which version is running"
  docker image inspect "$OLD_P-api:$TAG" "$OLD_P-web:$TAG" >/dev/null 2>&1 || die "images $OLD_P-api:$TAG / $OLD_P-web:$TAG are missing"
  docker image inspect "$PG_IMAGE" >/dev/null 2>&1 || die "$PG_IMAGE is not on this machine"
  HOST="$(env_get "${NEW_U}_HOST" "$OLD_DIR/.env")"
  [ -n "$HOST" ] || HOST="$(env_get "${OLD_U}_HOST" "$OLD_DIR/.env")"
  [ -n "$HOST" ] || die "no host in $OLD_DIR/.env"
  PG="$(project_ids "$OLD_P" postgres)"
  [ -n "$PG" ] && [ "$(docker inspect -f '{{.State.Running}}' "$PG")" = true ] || die "the $OLD_P postgres container is not running"
  grep -Eq "^DATABASE_URL=postgres://$OLD_P:[^@]+@postgres:5432/$OLD_P\$" "$OLD_DIR/.env" || die "DATABASE_URL in $OLD_DIR/.env is not the expected postgres://$OLD_P:…@postgres:5432/$OLD_P (value not shown)"
  local need have
  need=$(($(du -sk "$(docker volume inspect -f '{{.Mountpoint}}' "${OLD_P}_pgdata")" | cut -f1) * 2 + 1048576))
  have=$(df -Pk "$(docker info -f '{{.DockerRootDir}}')" | awk 'NR==2{print $4}')
  [ "$have" -gt "$need" ] || die "not enough disk: need about $((need / 1024)) MB free for Docker, have $((have / 1024)) MB"
  health "$HOST" || die "the site isn't healthy right now (https://$HOST/api/healthz). Fix that first; nothing was changed."
  info "host $HOST · tag $TAG · disk ok · healthy"

  DUMP="$OLD_DIR/backups/pre-$NEW_P-migration-$(date -u +%Y%m%dT%H%M%SZ).dump"
  say "a  Backup: $DUMP"
  mkdir -p "$OLD_DIR/backups" && chmod 700 "$OLD_DIR/backups"
  (umask 077 && docker exec "$PG" pg_dump -U "$OLD_P" -d "$OLD_P" --format=custom --compress=6 >"$DUMP.partial")
  [ -s "$DUMP.partial" ] || die "the dump is empty"
  # Reading the whole archive back (all table data, not only its table of contents) proves it is complete.
  docker exec -i "$PG" pg_restore -f /dev/null <"$DUMP.partial" || die "pg_restore can't read the dump back"
  mv "$DUMP.partial" "$DUMP"
  info "ok ($(du -h "$DUMP" | cut -f1); pg_restore read it back in full)"

  say "b  Stop the old stack (project $OLD_P; volumes kept)"
  did stopped
  IMAGE_TAG="$TAG" dc_at "$OLD_DIR" "$OLD_P" down --timeout 30
  [ -z "$(docker ps -q --filter "label=com.docker.compose.project=$OLD_P")" ] || { echo "old containers still running" >&2; false; }
  info "stopped (filebrowser and other containers untouched)"

  say "c  Copy the volumes (the old ones stay as they are)"
  did volumes
  local v cv a b
  cv="$(docker compose version --short 2>/dev/null || echo 2)"
  for v in "${VOLUMES[@]}"; do
    docker volume inspect "${OLD_P}_$v" >/dev/null 2>&1 || { info "${OLD_P}_$v: none, skipped"; continue; }
    docker volume inspect "${NEW_P}_$v" >/dev/null 2>&1 && { echo "${NEW_P}_$v exists already" >&2; false; }
    # Labelled like compose's own, so `docker compose -p <new>` adopts it instead of refusing it.
    docker volume create --label "com.docker.compose.project=$NEW_P" --label "com.docker.compose.volume=$v" \
      --label "com.docker.compose.version=$cv" "${NEW_P}_$v" >/dev/null
    CREATED_VOLUMES="$CREATED_VOLUMES ${NEW_P}_$v"
    docker run --rm --network none --entrypoint sh -v "${OLD_P}_$v:/from:ro" -v "${NEW_P}_$v:/to" "$PG_IMAGE" -c 'cp -a /from/. /to/'
    a="$(volume_sum "${OLD_P}_$v")"
    b="$(volume_sum "${NEW_P}_$v")"
    [ -n "$a" ] && [ "$a" = "$b" ] || { echo "${NEW_P}_$v differs from ${OLD_P}_$v (files, sum: $a vs $b)" >&2; false; }
    info "${OLD_P}_$v → ${NEW_P}_$v (${a%% *} files, same names and sizes)"
  done

  say "d  Rename the database and role in the copy ($OLD_P → $NEW_P)"
  docker run -d --name "$TMP_PG" --network none -v "${NEW_P}_pgdata:/var/lib/postgresql/data" "$PG_IMAGE" >/dev/null
  local i=0 before after
  until docker exec "$TMP_PG" pg_isready -U "$OLD_P" -d postgres -q 2>/dev/null; do
    i=$((i + 1))
    [ "$i" -lt 60 ] || { echo "the temporary postgres didn't start" >&2; false; }
    sleep 1
  done
  [ "$(docker exec "$TMP_PG" psql -U "$OLD_P" -d postgres -tAc "select left(rolpassword, 13) from pg_authid where rolname = '$OLD_P'")" = "SCRAM-SHA-256" ] ||
    { echo "the role's password isn't a SCRAM hash; a rename would clear it" >&2; false; }
  before="$(pw_digest "$OLD_P" "$OLD_P")"
  # A role can't rename itself, so a short-lived second superuser does it (local socket, trust; no network here).
  docker exec "$TMP_PG" psql -v ON_ERROR_STOP=1 -U "$OLD_P" -d postgres -qc "create role ${NEW_P}_migrator superuser login"
  docker exec "$TMP_PG" psql -v ON_ERROR_STOP=1 -U "${NEW_P}_migrator" -d postgres -qc "alter database $OLD_P rename to $NEW_P" -c "alter role $OLD_P rename to $NEW_P"
  docker exec "$TMP_PG" psql -v ON_ERROR_STOP=1 -U "$NEW_P" -d postgres -qc "drop role ${NEW_P}_migrator"
  after="$(pw_digest "$NEW_P" "$NEW_P")"
  [ -n "$before" ] && [ "$before" = "$after" ] || { echo "the role's password hash changed in the rename" >&2; false; }
  [ "$(docker exec "$TMP_PG" psql -U "$NEW_P" -d postgres -tAc "select string_agg(datname, ',' order by datname) from pg_database where datname in ('$NEW_P','$OLD_P')")" = "$NEW_P" ] ||
    { echo "the rename didn't take" >&2; false; }
  docker stop -t 30 "$TMP_PG" >/dev/null && docker rm "$TMP_PG" >/dev/null
  info "database $NEW_P, role $NEW_P; the password hash is byte-identical (compared by sha256)"

  say "e  Files: $OLD_DIR → $NEW_DIR, the new source, .env, cron, image names"
  did moved
  mv "$OLD_DIR" "$NEW_DIR"
  printf 'moved to %s; deploy from a commit after the Jade rename\n' "$NEW_DIR" >"$OLD_DIR"
  info "moved; $OLD_DIR is now a file that says so (an old deploy.sh stops on it before copying anything)"
  did src
  mv "$NEW_DIR/src" "$NEW_DIR/src-$OLD_P"
  mv "$NEW_DIR/src-$NEW_P" "$NEW_DIR/src"
  info "new source in $NEW_DIR/src (the old one is $NEW_DIR/src-$OLD_P until the next deploy)"
  (umask 077 && cp -p "$NEW_DIR/.env" "$NEW_DIR/.env.pre-migration")
  chmod 600 "$NEW_DIR/.env.pre-migration"
  cmp -s "$NEW_DIR/.env" "$NEW_DIR/.env.pre-migration" || { echo "the copy .env.pre-migration doesn't match .env" >&2; false; }
  did env
  local k keys
  keys="$(sed -n -E "s/^${OLD_U}_([A-Za-z0-9_]+)=.*/\\1/p" "$NEW_DIR/.env" | sort -u)"
  for k in $keys; do
    if grep -q "^${NEW_U}_$k=" "$NEW_DIR/.env"; then
      sed -i -E "s/^${OLD_U}_$k=/# (renamed: ${NEW_U}_$k is set) ${OLD_U}_$k=/" "$NEW_DIR/.env"
    else
      sed -i -E "s/^${OLD_U}_$k=/${NEW_U}_$k=/" "$NEW_DIR/.env"
    fi
  done
  sed -i -E "s#^DATABASE_URL=postgres://$OLD_P:([^@]+)@postgres:5432/$OLD_P\$#DATABASE_URL=postgres://$NEW_P:\\1@postgres:5432/$NEW_P#" "$NEW_DIR/.env"
  grep -Eq "^DATABASE_URL=postgres://$NEW_P:[^@]+@postgres:5432/$NEW_P\$" "$NEW_DIR/.env" || { echo "DATABASE_URL wasn't rewritten" >&2; false; }
  for k in "${NEW_U}_HOST" "${NEW_U}_MASTER_KEY" "${NEW_U}_SUBNET"; do [ -n "$(env_get "$k" "$NEW_DIR/.env")" ] || { echo ".env has no $k" >&2; false; }; done
  [ -n "$ROOT" ] || chown root:root "$NEW_DIR/.env"
  chmod 600 "$NEW_DIR/.env"
  info ".env: keys renamed, DATABASE_URL → $NEW_P (values not shown; the old file is .env.pre-migration)"
  did cron
  if [ -e "$CRON_DIR/$OLD_P-backup" ]; then mv "$CRON_DIR/$OLD_P-backup" "$NEW_DIR/.cron-$OLD_P-backup"; fi
  env "${NEW_U}_DIR=$NEW_DIR" bash "$NEW_DIR/src/infra/backup.sh" --install-cron
  did images
  local t
  for t in $(docker image ls "$OLD_P-api" --format '{{.Tag}}'); do
    docker image inspect "$OLD_P-web:$t" >/dev/null 2>&1 || continue
    docker tag "$OLD_P-api:$t" "$NEW_P-api:$t" && docker tag "$OLD_P-web:$t" "$NEW_P-web:$t"
    RETAGGED="$RETAGGED $t"
  done
  info "images named $NEW_P-api/$NEW_P-web for tags:$RETAGGED"

  say "f  Start postgres, api and web as project $NEW_P on tag $TAG (no Caddy yet: nothing public)"
  did started
  IMAGE_TAG="$TAG" dc_at "$NEW_DIR" "$NEW_P" up -d --wait --wait-timeout 180 --no-build --pull never postgres api web
  wait_for "$HEALTH_WAIT" internal_health || { echo "the new api/web aren't healthy from inside within $HEALTH_WAIT s" >&2; false; }
  info "inside: the api's /healthz says db ok, the web answers 200"
  say "f  Caddy and the worker (from now on the public can write to ${NEW_P}_pgdata)"
  PUBLIC=1
  IMAGE_TAG="$TAG" dc_at "$NEW_DIR" "$NEW_P" up -d --wait --wait-timeout 180 --no-build --pull never caddy worker
  wait_for "$HEALTH_WAIT" health "$HOST" || { echo "not healthy through Caddy within $HEALTH_WAIT s" >&2; false; }
  info "https://$HOST/api/healthz: db ok · https://$HOST/: 200"

  MIGRATED=1
  say "Migrated. Project $NEW_P, $NEW_DIR, database $NEW_P, volumes ${NEW_P}_*."
  info "Kept for rollback: the volumes ${OLD_P}_*, $NEW_DIR/src-$OLD_P (removed by the next deploy), $NEW_DIR/.env.pre-migration, the images $OLD_P-api/web, and the dump (now under $NEW_DIR/backups)."
  info "Next: infra/deploy.sh (from the Mac)."
}

# ------------------------------------------------------------------------------------------------------------------
# Mac side.
# ------------------------------------------------------------------------------------------------------------------

mac_main() {
  local dry=0 check=0 arg
  for arg in "$@"; do
    case "$arg" in
      --dry-run) dry=1 ;;
      --check) check=1 ;;
      -h | --help)
        sed -n '2,40p' "$0" | sed 's/^# \{0,1\}//'
        exit 0
        ;;
      *)
        echo "unknown option: $arg (see --help)" >&2
        exit 2
        ;;
    esac
  done
  cd "$(dirname "${BASH_SOURCE[0]}")/.."
  local ssh_target="${JADE_SSH:-${STEWARD_SSH:-}}"
  [ -n "$ssh_target" ] || die "set JADE_SSH to your server's ssh target"
  local name remote
  name="$(basename "${BASH_SOURCE[0]}")"
  remote="$OLD_DIR/src-$NEW_P/infra/$name"
  local excludes=(
    --exclude=node_modules --exclude=.next --exclude='.next-*' --exclude=dist --exclude=.dev
    --exclude=.superpowers --exclude=.taste-skill --exclude=.git --exclude='.env*' --exclude=test-results
    --exclude=playwright-report --exclude=.DS_Store --exclude='*.tsbuildinfo'
  )

  if [ "$dry" = 1 ]; then
    say "Migrate to Jade · server $ssh_target · DRY RUN: nothing will run"
    cat <<PLAN
    0  ssh $ssh_target 'bash -s -- --server-check' < infra/$name
         stops unless the state is "legacy" ($OLD_DIR/.env, volume ${OLD_P}_pgdata, no $NEW_DIR);
         "migrated" or "fresh" → nothing to do, exit 0
    1  rsync -az --delete <repo>/ $ssh_target:$OLD_DIR/src-$NEW_P/      (the new source; same excludes as deploy.sh)
    2  ssh $ssh_target 'bash $remote --server-start'
         starts the migration DETACHED: systemd-run --unit=$NEW_P-migrate-<UTC time> --collect … --server-migrate
         (setsid+nohup without systemd), log /var/log/$NEW_P-migrate-<UTC time>.log (600), result in .result
    3  follows the log over ssh until the result is written; a dropped ssh or Ctrl-C here doesn't stop the server side.
       Reattach: ssh $ssh_target 'tail -n +1 -F <log>' · 'systemctl status <unit>' · 'cat <result>'
    On the server (--server-migrate):
         checks: root, deploy lock, .current-tag + its images, $PG_IMAGE present, DATABASE_URL shape, 2× the
                 database's size free for Docker, the site healthy now
       a  docker exec <${OLD_P} postgres> pg_dump -Fc > $OLD_DIR/backups/pre-$NEW_P-migration-<UTC time>.dump
          (non-empty, and pg_restore -f /dev/null reads it back in full)
       b  docker compose -p $OLD_P … down --timeout 30          (containers + network only; volumes kept)
       c  for v in ${VOLUMES[*]}:
            docker volume create (compose labels: project $NEW_P) ${NEW_P}_\$v
            docker run --rm --network none -v ${OLD_P}_\$v:/from:ro -v ${NEW_P}_\$v:/to $PG_IMAGE cp -a /from/. /to/
            compare: file count + sha256 of every file's path and size
       d  temporary container $TMP_PG on ${NEW_P}_pgdata (no network):
            check the role's password is SCRAM; note sha256(rolpassword); create role ${NEW_P}_migrator;
            alter database $OLD_P rename to $NEW_P; alter role $OLD_P rename to $NEW_P; drop role ${NEW_P}_migrator;
            sha256(rolpassword) must be identical; remove the container
       e  mv $OLD_DIR $NEW_DIR; $OLD_DIR becomes a FILE: "moved to $NEW_DIR; deploy from a commit after the Jade rename"
          src → src-$OLD_P, src-$NEW_P → src
          .env → .env.pre-migration (600, compared); ${OLD_U}_* keys → ${NEW_U}_*; DATABASE_URL user/db → $NEW_P   (values never shown)
          /etc/cron.d/$OLD_P-backup → $NEW_DIR/.cron-$OLD_P-backup; backup.sh --install-cron → /etc/cron.d/$NEW_P-backup
          docker tag $OLD_P-api:<t> $NEW_P-api:<t> (and web) for every tag on the machine
       f  IMAGE_TAG=<current tag> docker compose -p $NEW_P … up -d --wait --no-build --pull never postgres api web
          inside: the api's /healthz has db ok, the web answers 200 (up to 120 s)
          then … up caddy worker (PUBLIC from here); https://<host>/api/healthz db ok, https://<host>/ 200
       g  a failure before Caddy: remove project $NEW_P's containers and network, restore cron, .env, src and
          $OLD_DIR, remove the new volumes made by this run, start project $OLD_P on its old volumes, health-check,
          print ROLLED BACK (or that the site may be down) in red
          a failure after Caddy: stop project $NEW_P, KEEP ${NEW_P}_pgdata, write $NEW_DIR/.migration-partial (blocks
          deploys), print recovery steps; the old stack is NOT started (it would split the data)
    4  next: infra/deploy.sh
PLAN
    exit 0
  fi

  [ -z "$(git status --porcelain)" ] || die "uncommitted changes. Commit first: the server gets exactly this commit's source."
  say "Migrate to Jade · server $ssh_target · commit $(git rev-parse --short=12 HEAD)"

  say "0  State of the server (read only)"
  local out state
  out="$(ssh -o BatchMode=yes "$ssh_target" 'bash -s -- --server-check' <"infra/$name")"
  printf '%s\n' "$out" | sed 's/^STATE /    state: /'
  state="$(printf '%s\n' "$out" | sed -n 's/^STATE //p')"
  case "$state" in
    migrated) say "Already migrated. Nothing to do." && exit 0 ;;
    fresh) say "Nothing to migrate (no old install). Use infra/deploy.sh." && exit 0 ;;
    legacy) ;;
    *) die "the server is half-way ($state). Nothing was changed; look at it by hand." ;;
  esac
  [ "$check" = 1 ] && exit 0

  say "1  Copy the new source to $ssh_target:$OLD_DIR/src-$NEW_P"
  rsync -az --delete --no-owner --no-group "${excludes[@]}" ./ "$ssh_target:$OLD_DIR/src-$NEW_P/"

  say "2  Start the migration on the server, detached (it rolls back by itself on a failure)"
  local started how unit log result
  started="$(ssh -o BatchMode=yes "$ssh_target" "bash '$remote' --server-start")"
  how="$(printf '%s\n' "$started" | sed -n 's/^HOW //p')"
  unit="$(printf '%s\n' "$started" | sed -n 's/^UNIT //p')"
  log="$(printf '%s\n' "$started" | sed -n 's/^LOG //p')"
  result="$(printf '%s\n' "$started" | sed -n 's/^RESULT //p')"
  [ -n "$log" ] && [ -n "$result" ] || die "the server didn't say where the migration logs: $started"
  info "unit $unit · log $log"
  info "If this connection drops, the migration goes on. Reattach with:"
  info "  ssh $ssh_target 'tail -n +1 -F $log'      # the log"
  info "  ssh $ssh_target '$how'"
  info "  ssh $ssh_target 'cat $result'             # migrated | rolled-back | rollback-unhealthy | partial | unchanged"

  say "3  Following the log (Ctrl-C only stops following)"
  local tmp res
  tmp="$(mktemp)"
  ssh -o BatchMode=yes -o ServerAliveInterval=15 "$ssh_target" \
    "tail -n +1 -F '$log' 2>/dev/null & tp=\$!; while [ ! -s '$result' ]; do sleep 2; done; sleep 2; kill \$tp 2>/dev/null; printf 'RESULT %s\n' \"\$(cat '$result')\"" |
    tee "$tmp" || true
  res="$(sed -n 's/^RESULT //p' "$tmp" | tail -1)"
  rm -f "$tmp"
  case "$res" in
    migrated) say "Migrated. Next: infra/deploy.sh" ;;
    already-migrated | fresh | unchanged) say "Result: $res (nothing was changed)" && exit 1 ;;
    "") die "lost the connection before the end. The migration goes on on the server; reattach with the commands above." ;;
    *) die "result: $res. Read the log above (or $log on the server)." ;;
  esac
}

case "${1:-}" in
  --server-check) server_check ;;
  --server-start) server_start ;;
  --server-migrate) server_migrate ;;
  *) mac_main "$@" ;;
esac
