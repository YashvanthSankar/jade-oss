# Running Jade on the server

Everything runs on one Linux server (Ubuntu with Docker and the compose plugin) with Docker Compose. Caddy is the only thing listening on the internet (80, 443 and 443/udp). Behind it are `web` (Next.js), `api`, `worker` and `postgres` (17). Caddy gets the TLS certificate by itself.

| Thing | Where |
| --- | --- |
| App | `https://jade.example.com` (from `JADE_HOST`) |
| Code on the server | `/opt/jade/src` (copied by rsync, not a git checkout) |
| Secrets | `/opt/jade/.env` (root only, mode 600, made on the server the first time) |
| Running / previous image tag | `/opt/jade/.current-tag`, `/opt/jade/.previous-tag` |
| Backups | `/opt/jade/backups` (log: `backup.log`) |

Other services on the server are left alone (only ports 80 and 443 are used). No script changes the firewall.

## Deploy

From a checkout of this repo on your machine, with everything committed (the image tag is the git sha). Set where to deploy first:

```bash
export JADE_SSH=root@203.0.113.7    # your server's ssh target (or an alias from ~/.ssh/config)
export JADE_HOST=jade.example.com   # the public hostname; its DNS A record points at the server
infra/deploy.sh --dry-run          # print the plan, touch nothing
infra/deploy.sh --preflight-only   # read-only server checks: ports 80/443, nginx, ufw, subnet, disk
infra/deploy.sh                    # deploy
```

What `deploy.sh` does: preflight, which stops if 80/443 are taken or ufw blocks them. Then rsync to `/opt/jade/src`. Then `infra/server-deploy.sh` runs on the server and does these steps:

1. Makes `.env` if it is missing.
2. Builds `jade-api:<sha>` and `jade-web:<sha>`.
3. Starts Postgres and runs migrations. These take an advisory lock. If a pending migration is marked `-- jade:quiesce`, it first takes a backup and stops the api and worker (see below).
4. Runs `up -d --wait`.
5. Runs `caddy reload`, so an edited Caddyfile takes effect. Caddy's config is mounted as the `infra/caddy/` directory, because a single-file mount would keep the old file after rsync.
6. Waits for `https://<host>/api/healthz` (through Caddy) and the api's own `/healthz`. The wait is 180 s on the first deploy (while the TLS certificate is issued) and 60 s after that. Override it with `HEALTH_TIMEOUT=<seconds> infra/deploy.sh`.

If that check fails, or the Caddyfile doesn't load, it switches back to the previous tag and exits non-zero. If it passes, it installs the backup cron line and removes images older than the last three. Only one deploy or rollback runs at a time (a lock on `/opt/jade/.deploy.lock`).

**Migrations that stop the app (Ruling 60).** A migration that moves data the running code still writes must not run while the old api and worker serve. Mark it with a line of its own, `-- jade:quiesce`, anywhere in its SQL file. When a deploy finds such a migration among the pending ones (newer than the newest row in `drizzle.__drizzle_migrations`), step 3 becomes:

1. `infra/backup.sh`: a `pg_dump`, checked with `pg_restore --list` before it counts. If it fails, the deploy stops and nothing is stopped or migrated.
2. `docker compose stop api worker`. Caddy and Postgres stay up, so the site answers with a gateway error (502) for those seconds.
3. The migrations, in one transaction. If they fail, nothing changed: the previous tag's api and worker start again and the deploy stops.
4. The usual `up -d --wait` starts the new api and worker, then the health check; a failed check still rolls back to the previous tag.

From the stop until step 4 begins, a trap (on exit, HUP, INT, TERM and PIPE) starts the previous tag's api and worker again if the deploy dies for any reason: killed, Ctrl-C, or the ssh session dropped. It ignores SIGPIPE and writes only to stderr, so a closed session can't stop it half-way. Once step 4 begins, the health check's rollback owns recovery.

Deploys with no marked migration pending don't stop anything. `0011_move_notes_to_timeline` is the first marked one: it also locks `tasks` while it runs and keeps every description it changes in `task_descriptions_pre_0011` (drop that table by hand once you've checked the move). A rollback after it runs the older code on the moved data: agent notes it writes go back into descriptions until you deploy again. Tests (fake `dc`, under `set -euo pipefail`, including deploys killed mid-migration): `bash infra/quiesce.test.sh`.

**First deploy: the setup link.** The first deploy makes a one-time setup code (`SETUP_TOKEN` in `.env`). At the very end it prints `https://<host>/setup?token=…` once. Open that link to create the owner account. Without the code, nobody can claim the workspace. The code isn't printed again and isn't logged. It stops mattering once the owner exists. If you lost it before setting up, it is the `SETUP_TOKEN` line in `/opt/jade/.env`.

The smoke test against production (after the owner account exists):

```bash
SMOKE_URL=https://jade.example.com SMOKE_EMAIL='you@…' SMOKE_PASSWORD='…' npm run smoke
```

To let it create the owner itself, add `SMOKE_ALLOW_SETUP=1 SMOKE_SETUP_TOKEN=<the code> SMOKE_NAME=…`.

## Roll back

```bash
ssh "$JADE_SSH" 'bash /opt/jade/src/infra/rollback.sh'
```

This switches to the previous tag. Run it again to switch forward.

**A rollback swaps image tags only.** The compose file, Caddyfile and scripts in `/opt/jade/src` stay at the last rsynced version. To roll back an infrastructure change, revert it in a new commit and run `infra/deploy.sh`. **Never deploy a commit from before the Jade rename** on a migrated server: its scripts expect `/opt/steward` and the project `steward` (the migration leaves a plain file at `/opt/steward` so an old `deploy.sh` stops before copying anything). Image tags from before the rename still work with `rollback.sh`: the migration gave them their `jade-` names, and compose passes the master key under its old name too. Database migrations are not undone. They only add things, so the older code still runs. <!-- rebrand:keep -->

## Backups

- `infra/backup.sh` runs every night at 03:17 UTC from `/etc/cron.d/jade-backup`.
- It writes a `pg_dump` (custom format) to `/opt/jade/backups` and checks that `pg_restore --list` can read it. It keeps 14 days.
- To take one now: `ssh "$JADE_SSH" 'bash /opt/jade/src/infra/backup.sh'`.
- Restore. It replaces the data, so stop the api and the worker first (nothing may write while it runs), then start them again:

  ```bash
  ssh "$JADE_SSH"
  cd /opt/jade && export IMAGE_TAG=$(cat .current-tag)
  dc() { docker compose -p jade --env-file /opt/jade/.env -f /opt/jade/src/infra/docker-compose.yml "$@"; }
  dc stop api worker
  dc exec -T postgres pg_restore -U jade -d jade --clean --if-exists < backups/jade-<date>.dump
  dc start api worker
  ```

- **Off-server copy (recommended).** Set `BACKUP_REMOTE=user@host:/path` in `/opt/jade/.env` and every backup is also rsynced there. Unset means skipped. The hook is `push_offsite` in `backup.sh`.
- `.env` is not in the backups. Keep your own copy (a password manager). If you lose it:
  - the stored AI key is unreadable (paste it again);
  - every agent key stops working;
  - the database password is gone.

## Logs and status

```bash
ssh "$JADE_SSH"
cd /opt/jade && export IMAGE_TAG=$(cat .current-tag)
alias dc='docker compose -p jade --env-file /opt/jade/.env -f /opt/jade/src/infra/docker-compose.yml'
dc ps
dc logs -f --tail 100 api        # or web, worker, caddy, postgres
```

Logs rotate at 10 MB × 5 per container.

## Change the domain later

1. Point DNS for the new name (for example `jade.example.com`) at the server's address.
2. On the server, edit `/opt/jade/.env` and set both lines:
   - `JADE_HOST=jade.example.com`
   - `WEB_ORIGIN=https://jade.example.com`
3. Run `infra/deploy.sh` again. Caddy gets the new certificate.
4. Sign in again (cookies belong to the old host), and update agents' URLs (`claude mcp add … https://<new host>/api/mcp`).

## Moving a server from before the rename (Ruling 51)

Jade was called Steward before 2026-12-09. A server installed before that has its data under the old names: `/opt/steward`, the compose project and volumes `steward_*`, the database and role `steward`, the images `steward-api`/`steward-web` and the cron file `steward-backup`. Move it **once**, from your machine, before the first deploy of the renamed code: <!-- rebrand:keep -->

```bash
infra/migrate-to-jade.sh --dry-run   # the plan, step by step; touches nothing
infra/migrate-to-jade.sh --check     # the server's state (read only)
infra/migrate-to-jade.sh             # migrate (a few minutes of downtime)
infra/deploy.sh                      # then deploy as usual
```

It runs on the server **detached** (a transient systemd unit), writing to a root-only log in `/var/log/jade-migrate-<time>.log`; your machine only follows the log, so a dropped connection or Ctrl-C there never interrupts it. The output shows how to reattach (`tail -F` the log, `systemctl status <unit>`, `cat` the `.result` file).

It takes a checked `pg_dump` first (read back in full), stops the old stack, copies each volume to its new name and compares the files (the TLS certificates come along), renames the database and role inside the copy (the password hash is checked byte-identical), moves the folder to `/opt/jade` (leaving a plain file at the old path that says where it went), renames the `.env` keys, swaps the cron file, gives the images their new names, and starts the same version as project `jade`: first postgres, api and web, checked from inside; then Caddy and the worker.

- **A failure before Caddy starts** (nothing public has touched the new database) puts everything back and starts the old stack again. <!-- rebrand:keep -->
- **A failure after Caddy started** never deletes the new database, which may hold real writes. The new stack is stopped, `/opt/jade/.migration-partial` blocks deploys, and the log prints the recovery steps. The old stack is not started on the old volume, which would split the data.

The old volumes, the old source (`src-steward`, removed by the next successful deploy), the old `.env` (`.env.pre-migration`) and the dump are kept until you remove them by hand. Running it again on a moved server does nothing. <!-- rebrand:keep -->

Until it has run, preflight and `server-deploy.sh` stop with "Run infra/migrate-to-jade.sh first", so a deploy can never start an empty database next to the real one. Tests (fake root, fake docker): `bash infra/migrate-to-jade.test.sh`.

Compatibility kept after the move:

- **Settings.** The code reads `JADE_*` and falls back to the old `STEWARD_*` names. Compose also passes the master key under its old name, so `rollback.sh` to an image from before the rename still starts.
- **Agent keys.** New keys start with `jade_live_`. Keys made before start with the old `stw_live_` and keep working.
- **Webhooks.** Every delivery carries `Jade-Signature`, `Jade-Event` and `Jade-Delivery`, and the same values under the old `Steward-` names for a grace period.
- **Sign-in.** The session cookie is now `jade_session`. The old `stw_session` cookie is cleared, so everyone signs in once more.

## Notes

- **Never delete or regenerate `.env` while the database volume exists.** The deploy refuses to make new secrets if `jade_pgdata` exists without an `.env`.
- `OUTBOUND_BLOCKED_CIDRS` in `.env`: addresses Custom AI and webhook URLs may never reach, on top of the built-in private ranges (so a URL can't point back at this server's public address). The deploy writes this server's own addresses there once, when the line is missing: every global address on a real interface (`ip -o addr show scope global`, Docker's bridges left out), plus the address in an `sslip.io` hostname for a host behind NAT. No outside service is asked. It never changes an existing line, and warns when that line is empty. **Re-check it whenever the server's address changes** (a new IP, a new or renumbered IPv6 prefix, a move behind NAT): edit it by hand, or delete the line so the next deploy writes it again, then redeploy. A bad entry stops the api and the worker at start.
- The compose network is `10.203.57.0/24` (`JADE_SUBNET`). `TRUSTED_PROXY_CIDRS` is the same subnet, so only Caddy's `X-Forwarded-For` is believed. The api reads it from the right. If preflight reports an overlap, change both values in `.env`.
- The worker empties the Trash every hour. It hard-deletes tasks deleted more than 30 days ago. Their activity history stays.
- The worker also sends webhooks (Settings → Webhooks, owner only). It needs `JADE_MASTER_KEY` (already in `.env`) to open the signing secrets. Failed deliveries are retried with backoff for up to 24 hours; `dc logs worker` shows each failure's class and status code, never a URL, secret or body.

## Verify webhook signatures

Every webhook is a `POST` with a JSON body and these headers:

| Header | Value |
|---|---|
| `Jade-Signature` | `t=<unix seconds>,v1=<hex>` |
| `Jade-Event` | `task.created`, `task.updated`, `task.completed`, `task.deleted`, `task.assigned_to_agent`, or `webhook.test` (Send test) |
| `Jade-Delivery` | the delivery id (a uuid). Retries keep it, so use it to drop duplicates. |
| `User-Agent` | `Jade-Webhooks/1` |

During a grace period after the rename, each delivery also carries the same three values under the old `Steward-` names (`Steward-Signature`, `Steward-Event`, `Steward-Delivery`). New receivers should read the `Jade-` ones. <!-- rebrand:keep -->

`v1` is HMAC-SHA256 of `` `${t}.${rawBody}` ``, keyed with the hook's whole secret (`whsec_…`, shown once when you create or rotate it). To verify:

1. Read the **raw** body. Don't parse and re-serialise the JSON first.
2. Refuse a `t` more than 5 minutes from now (stops replays).
3. Compute the HMAC and compare it to `v1` in constant time.
4. Answer any 2xx within 10 seconds. Anything else (a 3xx too: redirects aren't followed) is retried.

```js
// Node 18+, no dependencies. secret = "whsec_…" from Settings → Webhooks.
import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";

function verify(secret, header, rawBody, toleranceSec = 300) {
  const parts = Object.fromEntries((header ?? "").split(",").map((p) => p.trim().split("=", 2)));
  const t = /^\d+$/.test(parts.t ?? "") ? Number(parts.t) : NaN;
  if (!parts.v1 || !Number.isInteger(t) || Math.abs(Date.now() / 1000 - t) > toleranceSec) return false;
  // rawBody is a Buffer: hash the exact bytes received.
  const want = createHmac("sha256", secret).update(`${t}.`).update(rawBody).digest();
  if (!/^[0-9a-f]{64}$/.test(parts.v1)) return false;
  return timingSafeEqual(Buffer.from(parts.v1, "hex"), want);
}

createServer((req, res) => {
  // Collect Buffers and join once: decoding chunk by chunk would split a multi-byte character.
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const raw = Buffer.concat(chunks);
    if (!verify(process.env.JADE_WEBHOOK_SECRET, req.headers["jade-signature"], raw)) {
      res.writeHead(400).end();
      return;
    }
    res.writeHead(204).end(); // answer first, then work
    const event = JSON.parse(raw.toString("utf8")); // { id, event, createdAt, workspace, actor, task, changes? }
    console.log(event.event, event.task?.ref);
  });
}).listen(4000);
```

The body is `{ id, event, createdAt, workspace: { id, name }, actor: { type, id, name }, task, changes? }`. `task` is the task as it stood right after the change, with its `ref` and `project: { id, key, name }` (`null` in a test). `changes: { before, after }` lists only the fields that changed, and comes with every event from an update. One update can send several events: moving a task to done is `task.updated` and `task.completed`, and a hook gets each one it subscribed to. A restore from the Trash comes as `task.updated` (not `task.deleted`).

**Order is not guaranteed.** A retry can arrive after a newer event. Drop duplicates by `Jade-Delivery` (the delivery id) and compare `task.updatedAt` with what you stored, ignoring an older state.
