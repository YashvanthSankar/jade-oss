#!/usr/bin/env bash
# READ-ONLY checks before a deploy, run on the server as root (deploy.sh pipes it over ssh). Changes nothing:
# never touches the firewall, nginx or any container. Exit 0 = go; exit 1 = stop, with the reason.
#   ssh "$JADE_SSH" 'bash -s' < infra/preflight.sh
# Env: ACCEPT_FIREWALL=1 proceeds past an active ufw without 80/443 rules (only when you have checked it yourself).
set -euo pipefail

JADE_DIR="${JADE_DIR:-/opt/jade}"
ACCEPT_FIREWALL="${ACCEPT_FIREWALL:-0}"
# Preflight runs before server-deploy.sh renames the .env keys (Ruling 51), so either name may be there.
SUBNET="$(sed -n 's/^JADE_SUBNET=//p' "$JADE_DIR/.env" 2>/dev/null | tail -1 || true)"
SUBNET="${SUBNET:-${JADE_SUBNET:-}}"
[ -n "$SUBNET" ] || SUBNET="${STEWARD_SUBNET:-10.203.57.0/24}" # rebrand:keep
stops=()
stop() { stops+=("$*"); }
say() { printf '\n\033[1m-- %s\033[0m\n' "$*"; }
info() { printf '   %s\n' "$*"; }

say "Host"
info "$(hostname) · $(. /etc/os-release && echo "$PRETTY_NAME") · user $(id -un)"
[ "$(id -u)" = 0 ] || stop "run as root (the install dir is $JADE_DIR)"

say "Tools"
for t in docker curl openssl rsync ss flock; do
  if command -v "$t" >/dev/null 2>&1; then info "$t: ok"; else stop "$t is not installed on the server"; fi
done
if docker compose version >/dev/null 2>&1; then info "$(docker compose version | head -1)"; else stop "the docker compose plugin is missing"; fi
# The Dockerfiles use BuildKit cache mounts (RUN --mount=type=cache), which compose builds through buildx.
if docker buildx version >/dev/null 2>&1; then info "$(docker buildx version | head -1)"; else stop "docker buildx is missing (the images need BuildKit). Install the docker-buildx-plugin package (needs root; check first)."; fi
docker info >/dev/null 2>&1 || stop "the Docker daemon is not reachable"

# A published port belongs to us only if the container doing it is in compose project "jade".
port_owner_ok() { # PORT
  local others
  others="$(docker ps --filter "publish=$1" --format '{{.Names}} {{.Label "com.docker.compose.project"}}' 2>/dev/null | awk '$2 != "jade"' || true)"
  [ -z "$others" ] || { info "container publishing :$1 that is not Jade's: $others"; return 1; }
}

say "Ports 80/tcp, 443/tcp, 443/udp"
tcp="$(ss -H -ltnp '( sport = :80 or sport = :443 )' 2>/dev/null || true)"
udp="$(ss -H -lunp '( sport = :443 )' 2>/dev/null || true)"
if [ -z "$tcp$udp" ]; then info "free"; else printf '%s\n%s\n' "$tcp" "$udp" | sed '/^$/d;s/^/   /'; fi
for port in 80 443; do
  lines="$(printf '%s\n%s\n' "$tcp" "$udp" | awk -v p=":$port" '$0 ~ p" " || $0 ~ p"\t"' || true)"
  # Anything other than Docker's port proxy on 80/443 (nginx, apache, ...) is not ours.
  if [ -n "$lines" ] && printf '%s\n' "$lines" | grep -v '"docker-proxy"' | grep -q .; then
    stop "port $port is taken by something that is not Docker: $(printf '%s' "$lines" | grep -o 'users:(("[^"]*"' | sort -u | tr '\n' ' ')"
  fi
  port_owner_ok "$port" || stop "port $port is published by another Docker container"
done

say "nginx (must stay disabled; not touched)"
en="$(systemctl is-enabled nginx 2>/dev/null || true)"
ac="$(systemctl is-active nginx 2>/dev/null || true)"
info "is-enabled: ${en:-not installed} · is-active: ${ac:-unknown}"
[ "$ac" = "active" ] && stop "nginx is running; it would fight Caddy for 80/443. Stop it yourself if it is not needed (this script never does)."
case "$en" in enabled | enabled-runtime | alias) stop "nginx is enabled at boot and would take :80 after a reboot. Disable it yourself if it is not needed (this script never does)." ;; esac

say "Firewall (read only; never changed)"
if command -v ufw >/dev/null 2>&1; then
  uf="$(ufw status verbose 2>/dev/null || true)"
  printf '%s\n' "$uf" | sed 's/^/   /'
  if printf '%s\n' "$uf" | grep -q '^Status: active'; then
    # The "To" column of every ALLOW rule, e.g. "80/tcp", "443", "80,443/tcp", "Nginx Full".
    allow_to="$(printf '%s\n' "$uf" | grep -E '[[:space:]]ALLOW' | sed -E 's/[[:space:]]+ALLOW.*$//; s/ \(v6\)$//' || true)"
    default_allow="$(printf '%s\n' "$uf" | grep -E '^Default:.*allow \(incoming\)' || true)"
    has() { printf '%s\n' "$allow_to" | grep -Eq "^([0-9]+,)*$1(,[0-9]+)*(/tcp)?$|^(Nginx Full|WWW Full|Apache Full|Caddy)$"; }
    if [ -z "$default_allow" ] && { ! has 80 || ! has 443; }; then
      if [ "$ACCEPT_FIREWALL" = 1 ]; then
        info "ufw is active with no clear 80/443 allow rule; going on because ACCEPT_FIREWALL=1 (Docker-published ports usually bypass ufw)"
      else
        stop "ufw is active and has no rule allowing 80/tcp and 443/tcp. Nothing was changed. Open them yourself (ufw allow 80/tcp; ufw allow 443/tcp; ufw allow 443/udp) or rerun with --accept-firewall."
      fi
    fi
  fi
else
  info "ufw not installed"
fi
info "(a provider-side firewall, if any, can't be seen from here)"

say "Docker network subnet $SUBNET"
nets="$(docker network ls -q 2>/dev/null | xargs -r docker network inspect --format '{{.Name}} {{range .IPAM.Config}}{{.Subnet}} {{end}}' 2>/dev/null || true)"
if command -v python3 >/dev/null 2>&1; then
  clash="$(SUBNET="$SUBNET" NETS="$nets" ROUTES="$(ip -4 route show 2>/dev/null | awk '{print $1}')" python3 - <<'PY'
import ipaddress, os
mine = ipaddress.ip_network(os.environ["SUBNET"], strict=False)
out = []
for line in os.environ["NETS"].splitlines():
    parts = line.split()
    if not parts or parts[0] == "jade_jade":
        continue
    for s in parts[1:]:
        try:
            n = ipaddress.ip_network(s, strict=False)
        except ValueError:
            continue
        if n.version == 4 and n.overlaps(mine):
            out.append(f"docker network {parts[0]} ({s})")
for r in os.environ["ROUTES"].splitlines():
    if r in ("default", "") or r == str(mine):
        continue
    try:
        n = ipaddress.ip_network(r, strict=False)
    except ValueError:
        continue
    if n.overlaps(mine) and n.prefixlen > 0:
        out.append(f"route {r}")
print("; ".join(out))
PY
)"
  if [ -n "$clash" ]; then stop "subnet $SUBNET overlaps $clash. Set JADE_SUBNET (and TRUSTED_PROXY_CIDRS) in $JADE_DIR/.env to a free /24."; else info "free"; fi
else
  info "python3 missing; overlap not checked. Existing subnets: $(printf '%s' "$nets" | tr '\n' ';')"
fi

say "Disk"
df -h / /var/lib/docker 2>/dev/null | sed 's/^/   /' || true
free_gb="$(df -Pk /var/lib/docker 2>/dev/null | awk 'NR==2{print int($4/1048576)}' || echo 99)"
[ "${free_gb:-99}" -ge 5 ] || stop "less than 5 GB free for Docker"

say "Rename to Jade (Ruling 51)"
# An install from before the rename to Jade (Ruling 51) still holds the live data under the old names. Deploying the
# new names over it would start a NEW, EMPTY database, so stop until infra/migrate-to-jade.sh has moved it. After the
# move the old folder is a plain file saying where it went, and the old volume is kept for rollback next to
# jade_pgdata; both are fine. A migration that stopped half-way (after the new stack went public) blocks deploys too.
OLD_NAME=steward # rebrand:keep
if [ -e /opt/jade/.migration-partial ]; then
  stop "a migration to Jade stopped half-way (/opt/jade/.migration-partial). Follow the recovery steps in its log (/var/log/jade-migrate-*.log) first."
elif { [ -d "/opt/$OLD_NAME" ] && [ ! -L "/opt/$OLD_NAME" ] && [ -e "/opt/$OLD_NAME/.env" ]; } ||
  { docker volume inspect "${OLD_NAME}_pgdata" >/dev/null 2>&1 && ! docker volume inspect jade_pgdata >/dev/null 2>&1; }; then
  stop "this server still has the install from before the rename (/opt/$OLD_NAME, volume ${OLD_NAME}_pgdata). Run infra/migrate-to-jade.sh first (from the Mac); a deploy now would start a new, empty database."
else
  info "nothing from before the rename waiting to be moved"
fi

say "Current install"
if [ -s "$JADE_DIR/.current-tag" ]; then info "running tag: $(cat "$JADE_DIR/.current-tag")"; else info "none yet (first deploy)"; fi
[ -s "$JADE_DIR/.previous-tag" ] && info "previous tag: $(cat "$JADE_DIR/.previous-tag")"
[ -e "$JADE_DIR/.env" ] && info ".env: present ($(stat -c '%a %U' "$JADE_DIR/.env"))" || info ".env: not yet (deploy creates it)"

if [ "${#stops[@]}" -gt 0 ]; then
  printf '\n\033[1;31mPREFLIGHT STOP\033[0m\n'
  for s in "${stops[@]}"; do printf '  - %s\n' "$s"; done
  exit 1
fi
printf '\n\033[1;32mPREFLIGHT OK\033[0m\n'
