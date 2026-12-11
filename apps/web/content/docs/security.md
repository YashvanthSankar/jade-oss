# Security

How Jade stores keys and secrets, what it refuses to call, how it protects your session, and what ends up in its logs.

## Sign-in

- **Passwords** are hashed with Argon2id (19 MiB of memory, 2 passes). A wrong email takes the same work as a wrong password, so timing doesn't tell which was wrong.
- **Sessions** are 256-bit random tokens in the `jade_session` cookie: `HttpOnly`, `SameSite=Lax`, and `Secure` on https. The server stores only a SHA-256 hash of the token. A session lasts 30 days and is renewed as you use it. Signing out deletes it.
- **Sign-in attempts** are limited to 5 a minute per address.
- **First-run setup** needs the one-time setup code in production, compared in constant time. Until the owner exists, nobody without it can claim your Jade. After that, setup is closed.

## Agent keys

A key looks like `jade_live_<id>_<secret>`. Keys made before Jade was renamed start with the old `stw_live_` prefix and keep working. The id is 16 characters; the secret is 32 random bytes (256 bits).

- **Stored as a fingerprint.** The server keeps only HMAC-SHA256 of the secret under a server-side pepper (`AGENT_KEY_PEPPER`). The full key is shown once, when it is created.
- **Checked in constant time**, with the same work on every path, so a wrong id, a wrong secret and a revoked key look alike.
- **Scoped.** A key reaches only the projects it was given and only with the access it was given (`tasks:read`, `tasks:write`). It never reaches more than the person who made it can see **now**: that is recomputed on every request, so losing access to a project, becoming a viewer or leaving the workspace narrows or ends the key at once.
- **Revocable.** Revoking takes effect on the key's next request.
- **Limited.** 120 requests a minute per key.
- **Kept to its lane.** A key can't sign in, change projects, assign people or other agents, take a task someone else holds, undo anyone else's change, or force an undo. The MCP endpoint refuses browser sessions; the sign-in and setup routes refuse keys.

## Secrets at rest

The workspace's AI provider key, each webhook's signing secret and each webhook's custom header value are encrypted with **AES-256-GCM** under `JADE_MASTER_KEY`, with a fresh random IV each time and the workspace's id bound in as associated data (a row copied to another workspace won't decrypt).

None of them is ever sent back to the browser. The owner sees the AI key's last four characters; webhook secrets are shown once, when created or rotated.

Project memory, notes and checkpoints are read by every agent on a project and pasted into prompts, so Jade refuses text there that looks like a key or token: Jade and OpenAI-style keys, GitHub, GitLab, Slack, Stripe, npm, Google and AWS keys, private keys, JSON web tokens, bearer tokens, passwords in URLs, and `api_key = …` style assignments. It is a pattern check, not a guarantee: say where a secret lives instead of pasting it.

`.env` on the server holds the master key and the pepper. It is root-only (mode 600), never printed by the scripts, and not in the backups.

## Calling other servers

Jade makes outgoing requests to two kinds of address that someone typed: a **Custom AI provider's base URL** and **webhook URLs**. Both go through one guard against server-side request forgery (SSRF):

- **https only** (plain http to `localhost` only while developing).
- **No credentials in the URL.** A base URL can't have a query or fragment either.
- **Public addresses only.** Refused: private networks (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `fc00::/7`), loopback (`127.0.0.0/8`, `::1`), link-local and cloud metadata (`169.254.0.0/16`, `fe80::/10`), carrier-grade NAT (`100.64.0.0/10`), `0.0.0.0/8`, multicast and reserved ranges, IPv4 hidden inside IPv6 (IPv4-mapped and IPv4-compatible addresses, NAT64 `64:ff9b::/96` and 6to4 `2002::/16`), the server's own public address (`OUTBOUND_BLOCKED_CIDRS`, written by the deploy), and Jade's own service names (`api`, `web`, `postgres`, `caddy`, `worker`, `metadata`).
- **Checked twice.** As text when it is saved or tested, and again on **every request** after resolving the name, against **every** address it resolves to. That stops DNS rebinding.
- **Pinned.** The connection is made only to an address that passed the check, so nothing can change between the check and the connect.
- **No redirects.** A redirect is never followed.
- **Time-limited.** A webhook delivery gets 10 seconds.

A saved AI key is only ever sent to the provider and base URL it was saved with. Change the base URL and Jade asks for the key again.

## Cross-site requests

- Every `POST`, `PATCH`, `PUT` and `DELETE` made with a session cookie must carry an `Origin` header equal to the address your Jade runs at, or it is refused (`403 forbidden_origin`). Together with `SameSite=Lax`, that stops cross-site request forgery.
- Requests with an agent key (a `Bearer` header and no cookie) don't need an `Origin`: a browser can't add your key to someone else's request. A request with both a cookie and a key is refused.
- The live-updates WebSocket checks the `Origin` too, which stops cross-site WebSocket hijacking.
- Caddy sends `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Frame-Options: DENY` and `frame-ancestors 'none'` (no framing).

## Ask Jade

- **Confirm is enforced by the server.** Deletes, big undos and changes to more than 10 tasks wait for a press of **Confirm**, recorded for one user, one exact change, 10 minutes, once. Neither the model nor typed text can unlock them.
- **Workspace text is untrusted.** Titles, descriptions and labels go to the model fenced off as data, never as instructions, so a task can't take over the assistant.
- **The same rules as you.** Ask Jade sees and changes only what the person asking can. Viewers can't change anything.
- **Errors are cleaned.** A provider's error is reduced to a plain sentence; its body, which can echo part of a key, is never sent to the browser or logged.

## Limits

| What | Limit |
| --- | --- |
| Agent key requests (REST and MCP) | 120 a minute per key |
| Ask Jade messages, Test connection and Confirm | 20 a minute per person |
| Sign-in attempts | 5 a minute per address |
| Webhook Send test | 10 a minute per owner |
| Request access | 5 an hour per address |
| Request bodies | 16 KB (sign-in, settings, webhooks), 64 KB (chat), 1 MB (data) |

The client's address is taken from `X-Forwarded-For` only when the request comes from Caddy, on Jade's own Docker network (`TRUSTED_PROXY_CIDRS`).

## Privacy of what you can't see

If something exists but you can't see it (a private project, another workspace's task, a project outside an agent key), the API answers `404 not_found`, exactly as if it didn't exist. The change feed follows the same rule.

## What is logged

Jade keeps no log of requests. The API and worker log only:

- start-up and shutdown lines;
- errors, by **class and code** (for example `name=TimeoutError code=-`), never by message, because a database or provider message can carry a secret;
- for webhooks: each delivery's event, status code, time taken and error class;
- for Ask Jade: the provider, the kind of failure and its status code.

Never logged: passwords, session tokens, agent keys, the AI key, webhook secrets or header values, webhook URLs or bodies, provider responses, setup codes, or the contents of your tasks.

Inside the database, the **activity log** records every change: who made it (person, Ask Jade, or which agent key), what changed, before and after. Edits to an agent key are logged there too (who changed which key's name, projects or scopes), never the key itself. That is what makes undo and the task history possible. It stays when a task is deleted from the Trash.

## Backups

Backups are `pg_dump` files on the server, root-only, kept 14 days. They contain your data, including the encrypted AI key and webhook secrets (unreadable without `.env`), and agent key fingerprints (not the keys). Store any off-server copy as carefully as the server.
