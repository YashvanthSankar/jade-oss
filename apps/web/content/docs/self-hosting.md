# Self-hosting

Jade runs on one Linux server with Docker. One script deploys it from your computer, gets a TLS certificate, checks it is healthy, and rolls back by itself if it isn't.

## What runs

| Service | What it does |
| --- | --- |
| `caddy` | The only thing on the internet (ports 80 and 443). Gets and renews the TLS certificate. Sends `/api/*`, `/mcp` and `/ws` to the API and everything else to the web app. |
| `web` | The web app (Next.js). |
| `api` | The API and the MCP server. Not reachable from outside except through Caddy. |
| `worker` | Empties the Trash every hour and sends webhooks. |
| `postgres` | Postgres 17. Your data lives in its volume. |

Everything is under one address, for example `https://jade.example.com`.

## Requirements

**The server**

- Linux with Docker Engine, the Compose plugin and Buildx. Also `curl`, `openssl`, `rsync`, `ss` and `flock` (most distributions have them).
- Ports **80** and **443** (TCP, and 443/UDP) free. Nothing else, such as nginx or Apache, may be listening there.
- A DNS name pointing at the server: an `A` record for `jade.example.com`.
- 2 vCPUs, 4 GB of memory and 20 GB of disk is comfortable.
- SSH access as root (the deploy writes to `/opt/jade` and installs a cron line).

**Your computer**

- `git`, `bash`, `ssh` and `rsync`.
- A copy of the Jade source.

## First deploy

From the repository on your computer, with everything committed (the image tag is the git commit):

```bash
export JADE_SSH=root@203.0.113.10        # or an alias from ~/.ssh/config
export JADE_HOST=jade.example.com      # the DNS name

infra/deploy.sh --dry-run          # print the plan, touch nothing
infra/deploy.sh --preflight-only   # read-only checks on the server
infra/deploy.sh                    # deploy
```

The preflight stops, changing nothing, if ports 80 or 443 are taken, nginx is running or enabled, a firewall (ufw) is active without rules for 80 and 443, the Docker network range overlaps another, or the disk is low. **The scripts never change your firewall.** Open the ports yourself (`ufw allow 80/tcp; ufw allow 443/tcp; ufw allow 443/udp`), or rerun with `--accept-firewall` if Docker's published ports already get through.

Then the deploy:

1. copies the source to `/opt/jade/src`;
2. creates `/opt/jade/.env` with new random secrets (first deploy only);
3. builds the `jade-api` and `jade-web` images, tagged with the commit;
4. starts Postgres and runs the database migrations;
5. starts everything and reloads Caddy;
6. waits for `https://jade.example.com/api/healthz` to answer (up to 180 seconds on the first deploy, while the certificate is issued; 60 after that; set `HEALTH_TIMEOUT` to change it);
7. on success, installs the nightly backup and removes old images (it keeps the current, the previous and the three newest);
8. on failure, switches back to the previous version and exits with an error.

Only one deploy or rollback runs at a time.

### The setup code

On the first deploy, the last thing the script prints is a one-time link:

```text
https://jade.example.com/setup?token=…
```

Open it to create the owner account. Until an owner exists, nobody can claim your Jade without this code. It is shown once and never logged. If you lost it before setting up, it is the `SETUP_TOKEN` line in `/opt/jade/.env` on the server. Once the owner exists, the code no longer matters.

## The settings file

`/opt/jade/.env` holds the secrets. It is created on the server, readable by root only, and never printed.

| Setting | What it is |
| --- | --- |
| `JADE_HOST` | The public hostname. |
| `WEB_ORIGIN` | `https://` plus the hostname. Must match `JADE_HOST`. |
| `POSTGRES_PASSWORD`, `DATABASE_URL` | The database login. |
| `JADE_MASTER_KEY` | Encrypts the stored AI key and webhook secrets. |
| `AGENT_KEY_PEPPER` | Used to fingerprint agent keys. Changing it revokes every agent key. |
| `SETUP_TOKEN` | The one-time setup code. |
| `JADE_SUBNET`, `TRUSTED_PROXY_CIDRS` | The Docker network. Only Caddy, on it, is trusted for the client's address. |
| `OUTBOUND_BLOCKED_CIDRS` | Addresses that Custom AI and webhook URLs may never reach, on top of the private ranges. The deploy adds this server's own addresses once (read from the server's own network settings with `ip addr`, no outside service; for a host behind NAT on a wildcard-DNS name, the `203-0-113-10` address in the name too); it never changes the line after that, so check it again if the server's address changes (or delete the line and deploy to have it rewritten). Comma-separated addresses or CIDRs; a bad entry stops the API at start. |
| `BACKUP_REMOTE` | Optional: where to copy each backup (an rsync destination like `backup@203.0.113.20:/srv/jade`). |
| `RESEND_API_KEY`, `EMAIL_FROM` | Optional: email through [Resend](https://resend.com), for sign-in codes and invites. `EMAIL_FROM` is like `Jade <hello@example.com>`, on a domain verified in Resend. Without them, codes and invites answer "this server can't send email" and passwords still work. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Optional: Sign in with Google. A Google OAuth client (Web application) whose redirect URI is `https://<JADE_HOST>/api/v1/auth/google/callback`. The button shows only when both are set. |
| `JADE_HOSTED` | Leave unset on your own server: new people join by invite, and the home page and `/pricing` offer **Request access**. `true` turns on public sign-up (the hosted service): the home page and `/pricing` offer **Start free** instead. |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `RAZORPAY_PLAN_SOLO`, `RAZORPAY_PLAN_TEAM`, `RAZORPAY_PLAN_FOUNDER_SOLO`, `RAZORPAY_PLAN_FOUNDER_TEAM` | Hosted only, all seven or none: [billing](/docs/billing) with Razorpay Subscriptions. The webhook URL is `https://<JADE_HOST>/api/v1/billing/webhook`. Without them, Free's limits aren't applied and Settings → Billing says billing isn't set up. |
| `RAZORPAY_PLAN_LEGACY_IDS` | Optional: plan ids you sold before, as `plan_id:kind` pairs (`pro`, `team`, `founderPro`, `founderTeam`), comma-separated. Needed when you change a `RAZORPAY_PLAN_*` value after people subscribed. |
| `RAZORPAY_PLAN_TEST` | Optional, not one of the seven: a small monthly plan (₹10) only the server admin can buy, to test a real payment. The admin alone sees "Pay ₹10" on Settings → Billing; it works in the admin's own (exempt) workspaces too, shows as Pro marked "₹10 test", never takes a founder place, and ends at once when cancelled. |
| `BILLING_CONTACT` | Optional: an address that receives mail, shown in billing notices (for example a refund for a double charge). Unset, the notice says Jade will refund it and contact them by email, and the refund shows in Settings → Admin. |
| `JADE_LEGAL_NAME`, `JADE_LEGAL_EMAIL`, `JADE_LEGAL_CITY`, `JADE_LEGAL_COUNTRY`, `JADE_LEGAL_UPDATED` | Optional: who runs this server, shown on the terms, privacy, refunds and contact pages (the email appears only there). Read when the web image is built, so deploy again after changing them. Unset, those pages show placeholders: set them before you take payments or open sign-up. |

Add the optional ones by hand to `/opt/jade/.env`, then deploy. `infra/.env.example` lists every name. See [Accounts](/docs/accounts) for how sign-in and invites work.

> [!NOTE]

> [!WARNING]
> **Keep a copy of `.env`** somewhere safe, such as a password manager. It isn't in the backups. Without it: the stored AI key and webhook secrets can't be read (paste and rotate them again), every agent key stops working, and the database password is gone. **Never delete or regenerate it while the database exists**; the deploy refuses to make new secrets if it finds a database without a `.env`.

## Upgrades

Get the new version of the source, then deploy again:

```bash
git pull
infra/deploy.sh
```

Migrations run automatically, under a lock. They only ever add things, so the previous version keeps working on the new schema. If the new version isn't healthy, the deploy switches back by itself.

To deploy uncommitted changes, add `--allow-dirty` (the tag gets a `-dirty` suffix).

## Roll back

```bash
ssh root@203.0.113.10 'bash /opt/jade/src/infra/rollback.sh'
```

This switches to the previous version's images. Run it again to switch forward.

A rollback swaps **images only**. The compose file, Caddy's config and the scripts stay at the last deployed version, and migrations aren't undone (they are additive). To roll those back, check out the older commit and run `infra/deploy.sh`.

## Backups

- Every night at 03:17 UTC, `infra/backup.sh` writes a `pg_dump` to `/opt/jade/backups/jade-<date>.dump`, checks that it can be read back, and keeps 14 days. The log is `/opt/jade/backups/backup.log`.
- Take one now: `ssh root@203.0.113.10 'bash /opt/jade/src/infra/backup.sh'`.
- Off the server: set `BACKUP_REMOTE` in `.env` and each backup is also copied there with rsync.
- `.env` is **not** in the backups. Keep your own copy.

### Restore

Restoring replaces the data. Stop the API and the worker first, so nothing writes while the restore runs:

```bash
ssh root@203.0.113.10
cd /opt/jade && export IMAGE_TAG=$(cat .current-tag)
dc() { docker compose -p jade --env-file /opt/jade/.env -f /opt/jade/src/infra/docker-compose.yml "$@"; }

dc stop api worker
dc exec -T postgres pg_restore -U jade -d jade --clean --if-exists < backups/jade-20261209T031700Z.dump
dc start api worker
```

Then open the app and check your projects are there. Everyone may need to sign in again.

## Logs and status

The public page `/status` checks the API and its database from the visitor's browser and shows the deployed version (the git sha the images were built from).

```bash
ssh root@203.0.113.10
cd /opt/jade && export IMAGE_TAG=$(cat .current-tag)
dc() { docker compose -p jade --env-file /opt/jade/.env -f /opt/jade/src/infra/docker-compose.yml "$@"; }

dc ps                              # every service and its health
dc logs -f --tail 100 api          # or web, worker, caddy, postgres
curl -s https://jade.example.com/api/healthz
```

Logs rotate at 10 MB, five files per service. They never contain keys, secrets, passwords or webhook bodies; see [Security](/docs/security#what-is-logged).

## Change the domain

1. Point the new name's DNS at the server.
2. On the server, edit `/opt/jade/.env` and change both lines:

   ```bash
   JADE_HOST=tasks.example.org
   WEB_ORIGIN=https://tasks.example.org
   ```

3. Run `infra/deploy.sh` again. Caddy gets the new certificate.
4. Sign in again (sessions belong to the old address), and update each agent's MCP URL, for example `claude mcp add … https://tasks.example.org/mcp`. Agent keys keep working.

After the first deploy, `.env` decides the hostname; `JADE_HOST` on your computer only matters the first time.

## Good to know

- `/opt/jade/.current-tag` and `.previous-tag` hold the running and the previous version.
- Deleted tasks are removed for good 30 days after deletion, by the worker. Their history stays.
- Webhook deliveries are retried for up to 24 hours. `dc logs worker` shows each failure's class and status code, never a URL, secret or body.
- Existing services on the server are left alone. Nothing is installed outside Docker except the backup cron line in `/etc/cron.d/jade-backup`.

## License

License: to be decided by the founder.
