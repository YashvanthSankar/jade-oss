#!/usr/bin/env bash
# Runs ON THE SERVER (deploy.sh calls it over ssh after rsyncing the repo to /opt/jade/src):
#   IMAGE_TAG=<git sha> JADE_HOST_DEFAULT=<host> bash /opt/jade/src/infra/server-deploy.sh
# Steps 3–8 of the deploy: secrets, build, migrate, start, health, and on failure back to the previous tag.
# Idempotent: rerunning with the same tag rebuilds (cached) and restarts nothing that hasn't changed.
# HEALTH_TIMEOUT (seconds): default 180 on the first deploy (the TLS certificate is issued then), 60 after.
# Only one deploy/rollback runs at a time (flock on /opt/jade/.deploy.lock).
set -euo pipefail
# shellcheck source=infra/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

: "${IMAGE_TAG:?IMAGE_TAG (the git sha) must be set}"
export IMAGE_TAG
old_install_waiting && die "$OLD_INSTALL_MSG"
take_deploy_lock
PREV="$(read_tag "$CURRENT_TAG_FILE")"
if [ -n "$PREV" ]; then HEALTH_TIMEOUT="${HEALTH_TIMEOUT:-60}"; else HEALTH_TIMEOUT="${HEALTH_TIMEOUT:-180}"; fi
[[ "$HEALTH_TIMEOUT" =~ ^[0-9]+$ ]] || die "HEALTH_TIMEOUT must be a number of seconds"
export HEALTH_TIMEOUT
SETUP_MARKER="$JADE_DIR/.setup-token-once"

# --- 3. Secrets: /opt/jade/.env, made here once with openssl, root-only. Values are never printed.
say "3/8  Secrets ($ENV_FILE)"
if [ -s "$ENV_FILE" ]; then
  info "exists; kept as is"
else
  if docker volume inspect jade_pgdata >/dev/null 2>&1; then
    die "the database volume jade_pgdata exists but $ENV_FILE is missing. Restore .env from your copy: new secrets would lock the app out of its own database (and make the stored AI key unreadable)."
  fi
  host="${JADE_HOST_DEFAULT:?JADE_HOST_DEFAULT must be set for the first deploy}"
  [[ "$host" =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$ ]] || die "JADE_HOST_DEFAULT is not a hostname"
  subnet="${JADE_SUBNET_DEFAULT:-10.203.57.0/24}"
  pg_pw="$(openssl rand -hex 24)"
  master="$(openssl rand -base64 32)"
  pepper="$(openssl rand -hex 32)"
  setup_token="$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=\n')" # 32 bytes, base64url
  (
    umask 077
    cat >"$ENV_FILE.new" <<ENV
# Jade production settings. Root only (600). Made by infra/server-deploy.sh on $(date -u +%Y-%m-%d).
# Keep a copy somewhere safe (a password manager). Never commit it. Never regenerate it on a live database.
# Public hostname. To move to a real domain: change both lines, point DNS at this server, redeploy.
JADE_HOST=$host
WEB_ORIGIN=https://$host
# Internal URL of the api for the web container (unused by the production build; Caddy routes /api).
API_ORIGIN=http://api:3001
NODE_ENV=production
# Postgres. The password only takes effect when the volume is first created.
POSTGRES_PASSWORD=$pg_pw
DATABASE_URL=postgres://jade:$pg_pw@postgres:5432/jade
# Encrypts stored AI provider keys (base64 of 32 bytes). Losing it means pasting the AI key again.
JADE_MASTER_KEY=$master
# Hashes agent keys. Changing it revokes every agent key.
AGENT_KEY_PEPPER=$pepper
# One-time code for first-run setup (/setup?token=...). Ignored once the owner account exists.
SETUP_TOKEN=$setup_token
# The compose network; only Caddy (on it) is trusted for X-Forwarded-For.
JADE_SUBNET=$subnet
TRUSTED_PROXY_CIDRS=$subnet
# Off-server backup target for infra/backup.sh (an rsync destination such as user@host:/path). Unset = skipped.
# BACKUP_REMOTE=
ENV
  )
  mv "$ENV_FILE.new" "$ENV_FILE"
  # One-shot marker: deploy.sh reads it once after a successful deploy, shows the setup link, and deletes it.
  (
    umask 077
    printf '%s\n' "$setup_token" >"$SETUP_MARKER"
  )
  unset pg_pw master pepper setup_token
  info "created with new secrets (values not shown)"
fi
# Ruling 51: the settings were named STEWARD_* before the rename to Jade. Rename the keys once (key names only: # rebrand:keep
# values are never read or printed). A key whose JADE_ name is already set is commented out instead. The file as it
# was is kept next to it, root only, as .env.pre-jade. Idempotent: with no old names left this does nothing.
OLD_ENV=STEWARD # rebrand:keep
legacy_keys="$(sed -n -E "s/^${OLD_ENV}_([A-Za-z0-9_]+)=.*/\\1/p" "$ENV_FILE" | sort -u)"
if [ -n "$legacy_keys" ]; then
  if [ ! -e "$ENV_FILE.pre-jade" ]; then (umask 077 && cp -p "$ENV_FILE" "$ENV_FILE.pre-jade"); fi
  chmod 600 "$ENV_FILE.pre-jade"
  for k in $legacy_keys; do
    if grep -q "^JADE_$k=" "$ENV_FILE"; then
      sed -i -E "s/^${OLD_ENV}_$k=/# (renamed: JADE_$k is set) ${OLD_ENV}_$k=/" "$ENV_FILE"
    else
      sed -i -E "s/^${OLD_ENV}_$k=/JADE_$k=/" "$ENV_FILE"
    fi
  done
  info "renamed the old setting names to JADE_* ($(printf '%s' "$legacy_keys" | wc -w | tr -d ' ') keys; the old file is $ENV_FILE.pre-jade)"
fi
chown root:root "$ENV_FILE"
chmod 600 "$ENV_FILE"
for k in JADE_HOST WEB_ORIGIN POSTGRES_PASSWORD DATABASE_URL JADE_MASTER_KEY AGENT_KEY_PEPPER TRUSTED_PROXY_CIDRS JADE_SUBNET; do
  [ -n "$(env_get "$k")" ] || die "$ENV_FILE has no $k"
done
[ "$(env_get WEB_ORIGIN)" = "https://$(env_get JADE_HOST)" ] || die "WEB_ORIGIN in $ENV_FILE must be https://<JADE_HOST>"
info "host: $(env_get JADE_HOST) · all required keys present · mode 600"
ensure_outbound_blocklist
chmod 600 "$ENV_FILE"

# --- 4. Build both images, tagged with the git sha.
say "4/8  Build jade-api:$IMAGE_TAG and jade-web:$IMAGE_TAG"
dc build --pull api web

# --- 5. Database up, then migrations in a one-off api container (under the advisory lock). A pending migration
# marked `-- jade:quiesce` first gets a verified backup and a stop of api and worker (Ruling 60; see run_migrations).
say "5/8  Postgres and migrations"
dc up -d --wait --wait-timeout 120 postgres
run_migrations

rollback() {
  say "Deploy of $IMAGE_TAG failed. Last logs:"
  show_logs "$IMAGE_TAG"
  if [ -n "$PREV" ] && [ "$PREV" != "$IMAGE_TAG" ]; then
    say "Rolling back to $PREV"
    if switch_to "$PREV"; then
      info "back on $PREV and healthy. $CURRENT_TAG_FILE still says $PREV."
      exit 1
    fi
    show_logs "$PREV"
    die "rollback to $PREV did not turn healthy either; the site may be down. See the logs above."
  fi
  die "no previous tag to roll back to (first deploy). The stack is left as it is for debugging."
}

# --- 6. Start (or replace) everything on the new tag; --wait blocks until the healthchecks pass.
say "6/8  Start the stack on $IMAGE_TAG"
# A quiesced migration's restart trap ends here: from now on a failure goes through rollback() to the previous tag.
quiesce_handover
dc up -d --wait --wait-timeout 180 --remove-orphans || rollback
# Load the Caddyfile on disk (a running Caddy doesn't re-read it). A Caddyfile that doesn't parse fails the deploy.
caddy_reload || rollback

# --- 7. Health through Caddy (real TLS) and inside the api, for up to HEALTH_TIMEOUT (60) seconds.
say "7/8  Health: https://$(env_get JADE_HOST)/api/healthz and the api's /healthz (up to ${HEALTH_TIMEOUT} s)"
if health_wait "$HEALTH_TIMEOUT"; then
  info "healthy"
else
  rollback
fi
if [ -n "$PREV" ] && [ "$PREV" != "$IMAGE_TAG" ]; then echo "$PREV" >"$PREVIOUS_TAG_FILE"; fi
echo "$IMAGE_TAG" >"$CURRENT_TAG_FILE"

# --- 8. Housekeeping: the nightly backup cron line, and old images (keeps current, previous and the 3 newest).
say "8/8  Housekeeping"
bash "$JADE_DIR/src/infra/backup.sh" --install-cron
# The source from before the rename, kept by infra/migrate-to-jade.sh until a deploy of the new names succeeded.
OLD_SRC="$JADE_DIR/src-$OLD_NAME"
if [ -d "$OLD_SRC" ]; then rm -rf "$OLD_SRC" && info "removed $OLD_SRC (kept by the migration until now)"; fi
tags="$(docker image ls jade-api --format '{{.Tag}}')" # newest first
keep=" $IMAGE_TAG $(read_tag "$PREVIOUS_TAG_FILE") $(printf '%s\n' "$tags" | sed -n '1,3p' | tr '\n' ' ') "
for t in $tags; do
  case "$keep" in *" $t "*) ;; *)
    docker image rm "jade-api:$t" "jade-web:$t" >/dev/null 2>&1 && info "removed old images $t" || true
    ;;
  esac
done

say "Deployed $IMAGE_TAG (previous: ${PREV:-none})"
dc ps --format 'table {{.Service}}\t{{.Status}}'
