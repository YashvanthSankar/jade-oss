#!/usr/bin/env bash
# Nightly database backup, ON THE SERVER. pg_dump in custom format to /opt/jade/backups, 14 days kept.
#   bash /opt/jade/src/infra/backup.sh                 # take a backup now
#   bash /opt/jade/src/infra/backup.sh --install-cron  # (re)write /etc/cron.d/jade-backup (03:17 UTC daily)
# Restore (into the running stack; replaces the data):
#   docker compose -p jade ... exec -T postgres pg_restore -U jade -d jade --clean --if-exists < FILE
#
# OFF-SERVER COPY (recommended): set BACKUP_REMOTE in
# /opt/jade/.env (or the environment) to an rsync destination; unset = skipped. See push_offsite below.
# .env itself is NOT backed up here (it holds the secrets): keep your own copy of it.
set -euo pipefail
# shellcheck source=infra/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

BACKUP_DIR="$JADE_DIR/backups"
KEEP_DAYS=14
CRON_FILE=/etc/cron.d/jade-backup

if [ "${1:-}" = "--install-cron" ]; then
  mkdir -p "$BACKUP_DIR" && chmod 700 "$BACKUP_DIR"
  cat >"$CRON_FILE.new" <<CRON
# Jade: nightly Postgres backup (infra/backup.sh). Installed by infra/server-deploy.sh.
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
17 3 * * * root bash $JADE_DIR/src/infra/backup.sh >> $BACKUP_DIR/backup.log 2>&1
CRON
  chmod 644 "$CRON_FILE.new"
  mv "$CRON_FILE.new" "$CRON_FILE"
  info "cron: $CRON_FILE (03:17 UTC daily, log $BACKUP_DIR/backup.log)"
  exit 0
fi

# Off-server copy. Unset BACKUP_REMOTE = skip. Replace the rsync line once the destination is decided
# (another host over ssh, a storage box, an S3 bucket via rclone, ...).
push_offsite() {
  local file="$1" remote="${BACKUP_REMOTE:-$(env_get BACKUP_REMOTE)}"
  if [ -z "$remote" ]; then
    echo "$(date -u +%FT%TZ) off-server copy skipped (BACKUP_REMOTE not set)"
    return 0
  fi
  rsync -a "$file" "$remote/"
  echo "$(date -u +%FT%TZ) copied to $remote"
}

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"
IMAGE_TAG="$(read_tag "$CURRENT_TAG_FILE")"
export IMAGE_TAG="${IMAGE_TAG:-none}"
file="$BACKUP_DIR/jade-$(date -u +%Y%m%dT%H%M%SZ).dump"
(
  umask 077
  dc exec -T postgres pg_dump -U jade -d jade --format=custom --compress=6 >"$file.partial"
)
# A dump that pg_restore can't list is not a backup.
dc exec -T postgres pg_restore --list <"$file.partial" >/dev/null
mv "$file.partial" "$file"
echo "$(date -u +%FT%TZ) backup ok: $file ($(du -h "$file" | cut -f1))"
find "$BACKUP_DIR" -maxdepth 1 -name 'jade-*.dump' -mtime +$((KEEP_DAYS - 1)) -print -delete | sed 's/^/removed old backup: /'
find "$BACKUP_DIR" -maxdepth 1 -name 'jade-*.dump.partial' -mmin +60 -delete
# Nightly backups from before the rename keep their old prefix; they age out the same way.
find "$BACKUP_DIR" -maxdepth 1 -name "$OLD_NAME-*.dump" -mtime +$((KEEP_DAYS - 1)) -print -delete | sed 's/^/removed old backup: /'
push_offsite "$file"
