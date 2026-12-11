#!/usr/bin/env bash
# Deploys Jade to your server over ssh. Run it from a checkout of this repo:
#   infra/deploy.sh --dry-run          # print the plan; touches nothing (no ssh)
#   infra/deploy.sh --preflight-only   # only the read-only server checks
#   infra/deploy.sh                    # the real deploy
# Options: --allow-dirty (deploy uncommitted changes, tag <sha>-dirty), --accept-firewall (go on past an active ufw
# without 80/443 rules; only when you have checked it yourself; the firewall is never changed).
# Env: JADE_SSH (required: the ssh target, e.g. root@203.0.113.7 or an alias), JADE_DIR (/opt/jade), JADE_HOST (required:
# the public hostname; on later deploys /opt/jade/.env decides), JADE_SUBNET (first deploy only),
# HEALTH_TIMEOUT (seconds; default 180 on the first deploy, 60 after). The names from before the rename
# (STEWARD_SSH, STEWARD_HOST, STEWARD_SUBNET) still work when the JADE_ one is unset (Ruling 51). # rebrand:keep
# A server installed before the rename must be moved once with infra/migrate-to-jade.sh; preflight stops until then.
# The first deploy ends by showing the one-time setup link (https://<host>/setup?token=...) ONCE.
#
# Steps: 1 preflight (read only) · 2 rsync the repo to $JADE_DIR/src · 3 secrets (.env made on the server if
# missing) · 4 docker compose build with IMAGE_TAG=<git sha> · 5 Postgres + migrations · 6 up -d + caddy reload ·
# 7 wait (180 s first deploy, else 60 s) for https://<host>/api/healthz and the api's /healthz · 8 on failure, back
# to the previous tag and exit non-zero.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

SSH_TARGET="${JADE_SSH:-}"
[ -n "$SSH_TARGET" ] || SSH_TARGET="${STEWARD_SSH:-}"
[ -n "$SSH_TARGET" ] || { echo "Set JADE_SSH to your server's ssh target (for example root@203.0.113.7)." >&2; exit 2; }
REMOTE="${JADE_DIR:-/opt/jade}"
HOST_DEFAULT="${JADE_HOST:-}"
[ -n "$HOST_DEFAULT" ] || HOST_DEFAULT="${STEWARD_HOST:-}"
[ -n "$HOST_DEFAULT" ] || { echo "Set JADE_HOST to the public hostname (for example jade.example.com)." >&2; exit 2; }
HEALTH_TIMEOUT="${HEALTH_TIMEOUT:-}"
SUBNET_DEFAULT="${JADE_SUBNET:-}"
[ -n "$SUBNET_DEFAULT" ] || SUBNET_DEFAULT="${STEWARD_SUBNET:-10.203.57.0/24}" # rebrand:keep
DRY=0 ALLOW_DIRTY=0 ACCEPT_FIREWALL=0 PREFLIGHT_ONLY=0

for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY=1 ;;
    --allow-dirty) ALLOW_DIRTY=1 ;;
    --accept-firewall) ACCEPT_FIREWALL=1 ;;
    --preflight-only) PREFLIGHT_ONLY=1 ;;
    -h | --help)
      sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "unknown option: $arg (see --help)" >&2
      exit 2
      ;;
  esac
done

say() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
die() {
  printf '\n\033[1;31mSTOP: %s\033[0m\n' "$*" >&2
  exit 1
}
# run CMD...: prints the command; runs it unless --dry-run.
run() {
  printf '    $ %s\n' "$*"
  [ "$DRY" = 1 ] || "$@"
}

[[ "$HOST_DEFAULT" =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$ ]] || die "JADE_HOST is not a hostname: $HOST_DEFAULT"
[[ "$SUBNET_DEFAULT" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+/[0-9]+$ ]] || die "JADE_SUBNET is not an IPv4 CIDR: $SUBNET_DEFAULT"
[[ "$REMOTE" =~ ^/[A-Za-z0-9/_.-]+$ ]] || die "JADE_DIR must be an absolute path"
[[ -z "$HEALTH_TIMEOUT" || "$HEALTH_TIMEOUT" =~ ^[0-9]+$ ]] || die "HEALTH_TIMEOUT must be a number of seconds"

TAG="$(git rev-parse --short=12 HEAD)"
if [ -n "$(git status --porcelain)" ]; then
  if [ "$ALLOW_DIRTY" = 1 ]; then
    TAG="$TAG-dirty"
  elif [ "$DRY" = 1 ]; then
    echo "note: uncommitted changes; a real deploy would stop here (commit first, or pass --allow-dirty)" >&2
  else
    die "uncommitted changes. Commit first (the image tag is the git sha), or pass --allow-dirty."
  fi
fi

RSYNC_EXCLUDES=(
  --exclude=node_modules --exclude=.next --exclude='.next-*' --exclude=dist --exclude=.dev
  --exclude=.superpowers --exclude=.taste-skill --exclude=.git --exclude='.env*' --exclude=test-results
  --exclude=playwright-report --exclude=.DS_Store --exclude='*.tsbuildinfo'
)

say "Jade deploy · tag $TAG · server $SSH_TARGET:$REMOTE$([ "$DRY" = 1 ] && echo ' · DRY RUN: nothing will run')"

say "1/8  Preflight on $SSH_TARGET (pipes infra/preflight.sh; read only: ports 80/443, nginx, ufw, subnet, disk)"
run ssh -o BatchMode=yes "$SSH_TARGET" "JADE_DIR=$REMOTE JADE_SUBNET=$SUBNET_DEFAULT ACCEPT_FIREWALL=$ACCEPT_FIREWALL bash -s" <infra/preflight.sh
if [ "$PREFLIGHT_ONLY" = 1 ]; then
  say "Preflight only: stopping here."
  exit 0
fi

say "2/8  Copy the repo to $SSH_TARGET:$REMOTE/src"
run ssh -o BatchMode=yes "$SSH_TARGET" "install -d -m 755 $REMOTE $REMOTE/src && install -d -m 700 $REMOTE/backups"
run rsync -az --delete --no-owner --no-group "${RSYNC_EXCLUDES[@]}" ./ "$SSH_TARGET:$REMOTE/src/"

say "3–8  Build, migrate, start and health-check on the server (rolls back to the previous tag on failure)"
run ssh -o BatchMode=yes "$SSH_TARGET" "IMAGE_TAG=$TAG JADE_DIR=$REMOTE JADE_HOST_DEFAULT=$HOST_DEFAULT JADE_SUBNET_DEFAULT=$SUBNET_DEFAULT${HEALTH_TIMEOUT:+ HEALTH_TIMEOUT=$HEALTH_TIMEOUT} bash $REMOTE/src/infra/server-deploy.sh"

# First deploy only: the one-time setup code, read from the server's one-shot marker, shown once, then deleted.
MARKER="$REMOTE/.setup-token-once"
say "Setup link (first deploy only)"
if [ "$DRY" = 1 ]; then
  printf '    $ ssh %s "cat %s"   # if present: print https://<host>/setup?token=... once
' "$SSH_TARGET" "$MARKER"
  printf '    $ ssh %s "rm -f %s"
' "$SSH_TARGET" "$MARKER"
else
  SETUP_TOKEN_ONCE="$(ssh -o BatchMode=yes "$SSH_TARGET" "if [ -s $MARKER ]; then cat $MARKER; fi")"
  if [ -n "$SETUP_TOKEN_ONCE" ]; then
    LIVE_HOST="$(ssh -o BatchMode=yes "$SSH_TARGET" "sed -n 's/^JADE_HOST=//p' $REMOTE/.env | tail -1")"
    printf '
    Open this link to create the owner account. It is shown only now; keep it private:

'
    printf '      https://%s/setup?token=%s

' "${LIVE_HOST:-$HOST_DEFAULT}" "$SETUP_TOKEN_ONCE"
    printf '    (Setup code: %s)
' "$SETUP_TOKEN_ONCE"
    ssh -o BatchMode=yes "$SSH_TARGET" "rm -f $MARKER"
    unset SETUP_TOKEN_ONCE
  else
    printf '    none (the owner link is shown only after the first deploy)
'
  fi
fi

if [ "$DRY" = 1 ]; then
  say "Dry run done. On the server, step 3–8 would:"
  cat <<PLAN
    3  create $REMOTE/.env if missing (openssl-generated POSTGRES_PASSWORD, DATABASE_URL, JADE_MASTER_KEY,
       AGENT_KEY_PEPPER, SETUP_TOKEN + a one-shot marker; WEB_ORIGIN=https://$HOST_DEFAULT; TRUSTED_PROXY_CIDRS=$SUBNET_DEFAULT; mode 600, never printed)
    4  docker compose build --pull api web          (jade-api:$TAG, jade-web:$TAG)
    5  docker compose up -d --wait postgres; docker compose run --rm api node dist/migrate-cli.js
    6  docker compose up -d --wait --remove-orphans (caddy, web, api, worker, postgres); caddy reload
    7  wait up to 180 s on the first deploy, 60 s after (HEALTH_TIMEOUT): curl https://$HOST_DEFAULT/api/healthz (via Caddy on this host) + the api's /healthz
    8  on failure: switch back to the tag in $REMOTE/.current-tag and exit non-zero;
       on success: record the tags, install the nightly backup cron line, remove images older than the last 3
PLAN
  exit 0
fi
say "Done: https://$HOST_DEFAULT is on $TAG"
