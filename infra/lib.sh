# Shared helpers for the scripts that run ON THE SERVER (server-deploy.sh, rollback.sh, backup.sh).
# Sourced, not run. Never prints a secret: values from .env are read one key at a time and only compared.

JADE_DIR="${JADE_DIR:-/opt/jade}"
ENV_FILE="$JADE_DIR/.env"
COMPOSE_FILE="$JADE_DIR/src/infra/docker-compose.yml"
CURRENT_TAG_FILE="$JADE_DIR/.current-tag"
PREVIOUS_TAG_FILE="$JADE_DIR/.previous-tag"

# An install from before the rename to Jade (Ruling 51) still holds the live data under the old names. Deploying the
# new names over it would start a NEW, EMPTY database, so stop until infra/migrate-to-jade.sh has moved it. After the
# move the old folder is a plain file saying where it went, and the old volume is kept for rollback next to
# jade_pgdata; both are fine. A migration that stopped half-way (after the new stack went public) blocks deploys too.
OLD_NAME=steward # rebrand:keep
old_install_waiting() {
  [ -e /opt/jade/.migration-partial ] ||
    { [ -d "/opt/$OLD_NAME" ] && [ ! -L "/opt/$OLD_NAME" ] && [ -e "/opt/$OLD_NAME/.env" ]; } ||
    { docker volume inspect "${OLD_NAME}_pgdata" >/dev/null 2>&1 && ! docker volume inspect jade_pgdata >/dev/null 2>&1; }
}
OLD_INSTALL_MSG="this server still has the install from before the rename (/opt/$OLD_NAME, volume ${OLD_NAME}_pgdata), or a migration stopped half-way (/opt/jade/.migration-partial). Run infra/migrate-to-jade.sh first (from the Mac), or follow the recovery steps in its log; a deploy now could start a new, empty database."

say() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
info() { printf '    %s\n' "$*"; }
die() {
  printf '\n\033[1;31mSTOP: %s\033[0m\n' "$*" >&2
  exit 1
}

# docker compose with Jade's project name, env file and compose file. IMAGE_TAG must be in the environment.
dc() { docker compose -p jade --env-file "$ENV_FILE" -f "$COMPOSE_FILE" "$@"; }

# The value of one key in .env (last one wins). For comparisons only; never echo it.
env_get() { sed -n "s/^$1=//p" "$ENV_FILE" 2>/dev/null | tail -1; }

read_tag() { [ -s "$1" ] && tr -d '[:space:]' <"$1" || true; }

images_exist() {
  docker image inspect "jade-api:$1" >/dev/null 2>&1 && docker image inspect "jade-web:$1" >/dev/null 2>&1
}

# Healthy = Caddy answers https://<host>/api/healthz with a valid certificate (resolved to this machine, so DNS and
# hairpin NAT don't matter) AND the api answers /healthz from inside its container.
health_ok() {
  local host
  host="$(env_get JADE_HOST)"
  curl -fsS --max-time 5 --resolve "$host:443:127.0.0.1" "https://$host/api/healthz" >/dev/null 2>&1 &&
    dc exec -T api node -e "fetch('http://127.0.0.1:3001/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" >/dev/null 2>&1
}

# health_wait SECONDS: polls health_ok every 2 s.
health_wait() {
  local deadline=$((SECONDS + ${1:-60}))
  until health_ok; do
    if [ "$SECONDS" -ge "$deadline" ]; then return 1; fi
    sleep 2
  done
}

# One deploy or rollback at a time on this server. Holds an flock on fd 9 until the script exits.
take_deploy_lock() {
  exec 9>"$JADE_DIR/.deploy.lock"
  flock -n 9 || die "another deploy or rollback is running on this server (lock $JADE_DIR/.deploy.lock). Wait for it to finish."
}

# Makes the running Caddy load the Caddyfile on disk (the directory mount sees rsync's new file; Caddy doesn't
# re-read it by itself). Fails if the file doesn't parse; Caddy then keeps serving its previous config.
caddy_reload() { dc exec -T caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile; }

# switch_to TAG: runs the whole stack on images TAG (exports IMAGE_TAG=TAG) and waits until healthy. Non-zero on failure.
switch_to() {
  local tag="$1"
  images_exist "$tag" || {
    info "images jade-api:$tag / jade-web:$tag are not on this machine"
    return 1
  }
  export IMAGE_TAG="$tag"
  dc up -d --wait --wait-timeout 180 --remove-orphans || return 1
  # Image tags only: the Caddyfile on disk stays the latest one. If it doesn't load, Caddy keeps its old config.
  caddy_reload >/dev/null 2>&1 || info "caddy reload failed; Caddy keeps the config it had"
  health_wait "${HEALTH_TIMEOUT:-60}"
}

show_logs() { (
  export IMAGE_TAG="${1:-none}"
  dc logs --tail 60 --no-color api web worker caddy 2>&1 || true
); }

# This host's own addresses, one per line, as /32 or /128: every global-scope address on a real interface (Docker's
# bridges and veths left out), read with `ip` from the host's own network config, so it works offline and needs no
# outside service. A host behind NAT doesn't hold its public address on an interface, so when JADE_HOST is an
# sslip.io / nip.io name (jade.203-0-113-7.sslip.io) the address written in it is added too (text, no DNS), but only
# when it is a real IPv4 address (each part 0-255, no leading zeros).
# Safe under `set -euo pipefail` (server-deploy.sh): no step fails when it finds nothing or `ip` is missing.
own_addresses() {
  local host="${1:-}" dashed octet
  { ip -o addr show scope global 2>/dev/null || :; } | awk '
    $2 ~ /^(docker|br-|veth|lo)/ { next }
    $3 == "inet" || $3 == "inet6" { split($4, a, "/"); print a[1] (($3 == "inet") ? "/32" : "/128") }
  '
  dashed="$(printf '%s\n' "$host" | sed -nE 's/^(.*\.)?([0-9]{1,3}-[0-9]{1,3}-[0-9]{1,3}-[0-9]{1,3})\.(sslip|nip)\.io$/\2/p')"
  [ -n "$dashed" ] || return 0
  for octet in ${dashed//-/ }; do
    [[ "$octet" =~ ^(0|[1-9][0-9]{0,2})$ ]] && [ "$octet" -le 255 ] || return 0
  done
  printf '%s/32\n' "${dashed//-/.}"
}

# ensure_outbound_blocklist: adds OUTBOUND_BLOCKED_CIDRS=<this host's addresses> to .env when the line is missing,
# so Custom AI and webhook URLs can't point back at this server. Never changes an existing line (edit it by hand if
# the server's address changes; an empty one gets a warning). Idempotent. Prints only the count, and refuses
# anything that isn't an address. Safe under `set -euo pipefail`: finding nothing is not an error.
ensure_outbound_blocklist() {
  if grep -q '^OUTBOUND_BLOCKED_CIDRS=' "$ENV_FILE" 2>/dev/null; then
    if [ -z "$(env_get OUTBOUND_BLOCKED_CIDRS | tr -d '[:space:]')" ]; then
      info "WARNING: OUTBOUND_BLOCKED_CIDRS is empty in $ENV_FILE, so URLs may point back at this server. Put this server's address there, or delete the line and the next deploy writes it."
    else
      info "OUTBOUND_BLOCKED_CIDRS: present; kept as is"
    fi
    return 0
  fi
  local list
  list="$(own_addresses "$(env_get JADE_HOST)" | { grep -E '^([0-9]{1,3}\.){3}[0-9]{1,3}/32$|^[0-9a-fA-F:]+/128$' || :; } | awk '!seen[$0]++' | paste -sd, -)"
  if [ -z "$list" ]; then
    info "OUTBOUND_BLOCKED_CIDRS: no address of this host found; not written (the next deploy tries again)"
    return 0
  fi
  # A file whose last line has no newline would glue our line onto it.
  if [ -s "$ENV_FILE" ] && [ -n "$(tail -c1 "$ENV_FILE")" ]; then printf '\n' >>"$ENV_FILE"; fi
  printf '# This server'"'"'s own addresses: Custom AI and webhook URLs may never point back here. Written once by the deploy.\nOUTBOUND_BLOCKED_CIDRS=%s\n' "$list" >>"$ENV_FILE"
  info "OUTBOUND_BLOCKED_CIDRS: added ($(printf '%s\n' "$list" | awk -F, '{print NF}') address(es) of this host)"
}

# --- Quiesced migrations (Ruling 60) ---------------------------------------------------------------------------------
# A migration that must not run while the old api and worker serve (it moves data the old code still writes) carries
# the line `-- jade:quiesce`. Before such a migration the deploy takes a backup and stops api and worker (Caddy stays
# up and answers with a gateway error for that short while); the new images start as usual afterwards.

QUIESCE_MARKER='-- jade:quiesce'

# pending_quiesce_migrations JOURNAL DIR LAST_MILLIS: the tag of every migration drizzle will apply (journal `when`
# newer than LAST_MILLIS, the newest created_at in drizzle.__drizzle_migrations; 0 for a new database) whose SQL file
# in DIR has the marker line, one per line. Prints nothing when none has it. Non-zero (and a message) for a bad
# argument, a missing journal or a missing migration file. Safe under `set -euo pipefail`.
pending_quiesce_migrations() {
  local journal="$1" dir="$2" last="${3:-}" when tag pairs
  [[ "$last" =~ ^[0-9]+$ ]] || {
    echo "pending_quiesce_migrations: the last applied migration time must be a number" >&2
    return 2
  }
  [ -f "$journal" ] || {
    echo "pending_quiesce_migrations: no migration journal at $journal" >&2
    return 2
  }
  # drizzle-kit writes one key per line: "when": <millis>, then "tag": "<name>".
  pairs="$(sed -nE -e 's/^[[:space:]]*"when":[[:space:]]*([0-9]+),?[[:space:]]*$/W \1/p' \
    -e 's/^[[:space:]]*"tag":[[:space:]]*"([^"]+)",?[[:space:]]*$/T \1/p' "$journal" |
    awk '$1 == "W" { w = $2 } $1 == "T" { print w, $2 }')"
  [ -n "$pairs" ] || return 0
  while read -r when tag; do
    [ -n "$tag" ] || continue
    [ "$when" -gt "$last" ] || continue
    [ -f "$dir/$tag.sql" ] || {
      echo "pending_quiesce_migrations: $dir/$tag.sql is missing" >&2
      return 2
    }
    if grep -qxF -- "$QUIESCE_MARKER" "$dir/$tag.sql"; then printf '%s\n' "$tag"; fi
  done <<<"$pairs"
}

# applied_migration_millis: the newest migration the database has applied (drizzle's created_at), or 0 when it has
# none yet. Non-zero when psql fails or the answer isn't a number: the database can't be read, so stop rather than
# guess (a failed read must never look like "nothing applied").
applied_migration_millis() {
  local exists out
  exists="$(dc exec -T postgres psql -U jade -d jade -tAqc "select to_regclass('drizzle.__drizzle_migrations') is not null")" || return 1
  exists="$(printf '%s' "$exists" | tr -d '[:space:]')"
  case "$exists" in
    f) echo 0 && return 0 ;;
    t) ;;
    *) return 1 ;;
  esac
  out="$(dc exec -T postgres psql -U jade -d jade -tAqc "select coalesce(max(created_at), 0) from drizzle.__drizzle_migrations")" || return 1
  out="$(printf '%s' "$out" | tr -d '[:space:]')"
  [[ "$out" =~ ^[0-9]+$ ]] || return 1
  echo "$out"
}

# While api and worker are stopped for a quiesced migration, the site must never stay down because the deploy died
# (killed, Ctrl-C, the ssh session dropped). quiesce_recover is the trap for that window: it starts PREV's api and
# worker again. It writes only to stderr, ignores SIGPIPE first (a dropped session can't kill it half-way), and
# runs once. quiesce_handover ends the window when step 6 starts the new images; from then on the health check's
# rollback owns recovery.
quiesce_recover() {
  local status="${1:-$?}"
  trap '' PIPE
  trap - EXIT HUP INT TERM
  if [ -n "${QUIESCED:-}" ] && [ -z "${QUIESCE_DONE:-}" ]; then
    QUIESCE_DONE=1
    if [ -n "${PREV:-}" ]; then
      printf '    the deploy stopped while api and worker were down; starting %s'"'"'s api and worker again\n' "$PREV" >&2 2>/dev/null || true
      (
        export IMAGE_TAG="$PREV"
        dc up -d api worker
      ) 1>&2 2>/dev/null || printf '    WARNING: %s'"'"'s api and worker did not start; the site may be down\n' "$PREV" >&2 2>/dev/null || true
    fi
  fi
  exit "$status"
}

quiesce_handover() {
  [ -n "${QUIESCED:-}" ] || return 0
  QUIESCE_DONE=1
  trap - EXIT HUP INT TERM PIPE
}

# run_migrations: step 5 of the deploy, with Postgres up. Pending migrations marked `-- jade:quiesce` first get a
# verified backup (backup.sh: pg_dump, then pg_restore --list must read it) and a stop of api and worker; from the
# stop until step 6 (quiesce_handover) a trap restarts the previous tag's api and worker if the deploy dies or fails.
# The migrations run in a one-off api container, in one transaction, so a failure changes nothing.
# Reads PREV (the previous tag, may be empty) and IMAGE_TAG.
run_migrations() {
  local src="$JADE_DIR/src/apps/api/drizzle" last quiesce
  last="$(applied_migration_millis)" || die "could not read which migrations the database has applied; nothing was stopped or changed"
  quiesce="$(pending_quiesce_migrations "$src/meta/_journal.json" "$src" "$last")" || die "could not read the pending migrations; nothing was stopped or changed"
  QUIESCED=""
  QUIESCE_DONE=""
  if [ -n "$quiesce" ]; then
    info "migrations that need the app stopped while they run: $(printf '%s' "$quiesce" | tr '\n' ' ')"
    info "backup first"
    bash "$JADE_DIR/src/infra/backup.sh" || die "the backup failed; nothing was stopped or migrated"
    QUIESCED=1
    trap 'quiesce_recover' EXIT
    trap 'quiesce_recover 129' HUP
    trap 'quiesce_recover 130' INT
    trap 'quiesce_recover 143' TERM
    trap 'quiesce_recover 141' PIPE
    info "stopping api and worker (Caddy stays up and answers with a gateway error until the new api starts)"
    dc stop api worker
  fi
  dc run --rm --no-deps -T api node dist/migrate-cli.js || die "migrations failed (see above); the database is as it was before this deploy"
}
