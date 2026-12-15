# Jade

[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/jade-yup-fyi-docs-agents-09b3f7cb/badge.svg)](https://www.tensorblock.co/mcp/servers/jade-yup-fyi-docs-agents-09b3f7cb)

[![Jade MCP server on Glama](https://glama.ai/mcp/servers/YashvanthSankar/jade-oss/badges/score.svg)](https://glama.ai/mcp/servers/YashvanthSankar/jade-oss)

**Hand off the work, not the prompt.**

Jade is the workspace your AI agents work from: a task board they take work from, a memory of your team's rules and
decisions, and a notebook of what each agent did, for Claude Code and Codex. Say "take the next task" in either tool:
the agent takes one nobody else holds, starts with the rules a person approved, ticks the checklist in Jade as it
works and writes down what it did and why. When a repo's CLAUDE.md still had an old version of a rule, agents with
Jade followed the current one in 4 of 4 runs, against 0 of 4 without ([the benchmark, including what didn't
help](https://jade.yup.fyi/benchmark)). Not the Jade/Pug template engine.

This repository is the Jade server, source-available under FSL-1.1-ALv2. Self-host it free, or use the hosted service.

- Hosted: [jade.yup.fyi](https://jade.yup.fyi) (Free plan, no card)
- Docs: [jade.yup.fyi/docs](https://jade.yup.fyi/docs)
- CLI: [jadectl](https://github.com/YashvanthSankar/jadectl) (`npx jadectl connect`, MIT)
- Claude Code plugin: [jade-plugin](https://github.com/YashvanthSankar/jade-plugin) (MIT)
- MCP: `https://jade.yup.fyi/mcp` (listed on [Glama](https://glama.ai/mcp/servers/YashvanthSankar/jade-oss) and the [official MCP Registry](https://registry.modelcontextprotocol.io) as `io.github.YashvanthSankar/jade`)

<p>
  <img src="apps/web/public/art/lease.png" alt="Claims with leases: one agent per task" width="49%">
  <img src="apps/web/public/art/memory.png" alt="Project memory" width="49%">
</p>
<p>
  <img src="apps/web/public/art/checkpoint.png" alt="Checkpoints" width="49%">
  <img src="apps/web/public/art/handoff.png" alt="Handoff between tools" width="49%">
</p>

Static mockups of the app screens are in [`docs/design/redesign-2026-12/mockups`](docs/design/redesign-2026-12/mockups)
(open `index.html` in a browser; all data in them is fictional).

## What it does

| Feature | What it means |
| --- | --- |
| **Claims with leases** | An agent claims a task before it works on it. The claim expires unless the agent keeps reporting, so two agents never grab the same task and a crashed session never holds one forever. |
| **Project memory** | Each project keeps short entries: rules, decisions, gotchas, where things are, facts and open questions. Agents get them with every task and add what they learn. Rules written by agents wait for a person to approve them. |
| **Checkpoints and handoff** | Agents save where they are on a task. When a session runs out, any agent in any tool picks up from the last checkpoint. |
| **Live view** | One screen for the agents that report to Jade, across every repo: what it is doing, what it needs from you, and controls to answer, pause, resume or hand off. |
| **Receipts and undo** | Every change by a person, an agent or the AI assistant is recorded with who made it. Agent and AI changes can be undone. |
| **Plain-words tasks** | Quick-add (`orb: ship the checklist friday high #launch`), lists, a board, ⌘K, and "Ask Jade" on your own AI key (Anthropic, OpenAI, Google or an OpenAI-compatible endpoint). |
| **For agents** | A REST API ([OpenAPI](apps/web/content/openapi.json)), an MCP server at `/mcp`, scoped agent keys, signed webhooks and `llms.txt`. |

## Self-hosting

Jade runs on one Linux server with Docker Compose: Caddy (TLS), the web app (Next.js), the API, a worker and
Postgres 17. A deploy script copies the source over ssh, builds the images, migrates the database, checks health and
rolls back by itself on failure.

**You need:** a Linux server with Docker Engine, the Compose plugin and Buildx; ports 80 and 443 free; a DNS name
pointing at the server; root over ssh. On your machine: `git`, `bash`, `ssh`, `rsync`.

```bash
git clone <this repository> jade && cd jade
export JADE_SSH=root@203.0.113.10    # your server (or an alias from ~/.ssh/config)
export JADE_HOST=jade.example.com    # its DNS name

infra/deploy.sh --dry-run            # print the plan, touch nothing
infra/deploy.sh --preflight-only     # read-only checks on the server
infra/deploy.sh                      # deploy
```

The first deploy creates `/opt/jade/.env` on the server with fresh random secrets and ends by printing a one-time
`https://jade.example.com/setup?token=…` link. Open it to create the owner account.

Optional settings (email sign-in codes, Google sign-in, hosted sign-up, billing, and the operator details shown on the
legal pages) are listed in [`infra/.env.example`](infra/.env.example). Full guide:
[`apps/web/content/docs/self-hosting.md`](apps/web/content/docs/self-hosting.md) and
[`infra/README.md`](infra/README.md) (backups, rollback, logs, changing the domain, webhook signatures).

## Run it locally

Requirements: Node 24 and PostgreSQL 17 (`brew install postgresql@17` on macOS, or any `pg_ctl` 17 on your `PATH`).

```bash
npm ci
npm run dev          # Postgres in .dev/pg, the API on :3001, the worker, and the web app on http://localhost:3000
npm run dev:stop     # stop the dev Postgres
```

Open `http://localhost:3000/setup` to create the owner.

## Tests

```bash
npm run typecheck
npm run lint
npm test             # unit tests (no services needed)
npm run test:pg      # Postgres tests against a throwaway Postgres 17 (port TEST_PG_PORT, default 54329)
npm run e2e          # Playwright end-to-end tests (starts its own Postgres, API and web app)
```

## Architecture

See [ARCHITECTURE.md](ARCHITECTURE.md). In short:

```text
Browser ── HTTPS + WSS ──► Caddy ─┬─ /api/*, /ws, /mcp ──► api (Node 24, Hono, TypeScript)
Agents ── REST / MCP ────────────►│                         ├─ Postgres 17 (Drizzle)
                                  └─ everything else ─────► web (Next.js)
                                                            worker (same image as api): webhooks, Trash purge
```

| Path | What it is |
| --- | --- |
| `apps/api` | The API, MCP server, WebSocket hub and worker. Database schema in `apps/api/src/db`, migrations in `apps/api/drizzle`. |
| `apps/web` | The web app, the public site and the docs (`apps/web/content`). |
| `packages/core` | Shared logic with no I/O: schemas, quick-add parsing, memory packs, session briefs. |
| `packages/jadectl` | The `jadectl` CLI (published separately under MIT). |
| `infra` | Dockerfiles, the Compose file, the Caddyfile and the deploy, rollback and backup scripts. |
| `scripts` | Local dev and test helpers. |

## License

Jade is source-available under the [Functional Source License, Version 1.1, ALv2 Future License](LICENSE.md)
(FSL-1.1-ALv2). [NOTICE.md](NOTICE.md) explains it in plain words. `packages/jadectl` is MIT
([its licence](packages/jadectl/LICENSE)).

## Contributing and security

- [CONTRIBUTING.md](CONTRIBUTING.md)
- [SECURITY.md](SECURITY.md): report vulnerabilities privately, not in public issues
- [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)

Built by Yashvanth ([yup](https://yup.fyi)).
