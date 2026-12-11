#!/usr/bin/env bash
# Switches Jade back to the previous image tag, ON THE SERVER:
#   ssh "$JADE_SSH" 'bash /opt/jade/src/infra/rollback.sh'
# Running it again switches forward again (the two tags trade places). Only the IMAGE TAGS change: the compose file,
# Caddyfile and scripts in /opt/jade/src stay the latest rsynced ones (to roll those back, deploy the older
# commit). Database migrations are not undone: they are additive, so the older code keeps working on the newer schema.
set -euo pipefail
# shellcheck source=infra/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

take_deploy_lock
cur="$(read_tag "$CURRENT_TAG_FILE")"
prev="$(read_tag "$PREVIOUS_TAG_FILE")"
[ -n "$prev" ] || die "no previous tag in $PREVIOUS_TAG_FILE: nothing to roll back to"
say "Rolling back: ${cur:-none} -> $prev"
if switch_to "$prev"; then
  echo "$prev" >"$CURRENT_TAG_FILE"
  [ -n "$cur" ] && echo "$cur" >"$PREVIOUS_TAG_FILE"
  say "Now on $prev (previous: ${cur:-none})"
  dc ps --format 'table {{.Service}}\t{{.Status}}'
else
  show_logs "$prev"
  die "$prev did not turn healthy. Switch forward again with: bash $0  (or redeploy)"
fi
