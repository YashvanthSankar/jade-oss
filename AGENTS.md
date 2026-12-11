# Working on the Jade codebase

Notes for coding agents (Claude Code, Codex, Cursor, ...) and people working in this repository. `CLAUDE.md` points
here. Read [ARCHITECTURE.md](ARCHITECTURE.md) first.

## Commands

| Command | What it does |
| --- | --- |
| `npm ci` | Install (Node 24 or newer). |
| `npm run dev` | Local Postgres 17 in `.dev/pg`, the API on :3001, the worker, the web app on http://localhost:3000. |
| `npm run dev:stop` | Stop the dev Postgres. |
| `npm run typecheck` | `tsc` for the root and every workspace. |
| `npm run lint` | ESLint over the repo. |
| `npm test` | Unit tests (Vitest projects: core, api, jadectl, web). No services needed. |
| `npm run test:pg` | Postgres tests (`*.pg.test.ts`) against a throwaway Postgres 17. `TEST_PG_PORT` picks the port. |
| `npm run e2e` | Playwright end-to-end tests; they start their own Postgres, API and web app. |
| `npm run db:generate -w @jade/api` | Generate a migration after changing `apps/api/src/db/schema.ts`. |
| `npm run openapi -w @jade/api` | Regenerate `apps/web/content/openapi.json` after changing the API. |

Run typecheck, lint and the unit tests before you call a change done. Run `test:pg` when you touch SQL, the ops
engine, realtime, billing or migrations.

## Layout

| Path | What lives there |
| --- | --- |
| `apps/api/src/routes` | REST handlers (Hono). Request bodies are validated with zod (`routes/bodies.ts`). |
| `apps/api/src/ops` | The ops engine: every write goes through here and records activity. |
| `apps/api/src/mcp` | The MCP server and its tools. |
| `apps/api/src/realtime` | WebSocket hub, LISTEN/NOTIFY fan-out. |
| `apps/api/src/auth`, `agents`, `billing`, `webhooks`, `ai`, `net` | What the names say. |
| `apps/api/src/db/schema.ts`, `apps/api/drizzle` | Schema and SQL migrations. |
| `apps/web/app` | Next.js routes: `(app)` the signed-in app, `(auth)` sign-in flows, `(site)` the public site and docs. |
| `apps/web/components`, `apps/web/lib` | UI components; client state (`lib/store.ts`), helpers and their tests. |
| `apps/web/content` | Docs, guides and pages as Markdown, plus the generated `openapi.json`. |
| `apps/web/e2e` | Playwright specs and the seed data. |
| `packages/core` | Shared, I/O-free logic (schemas, quick-add, memory, briefs). |
| `packages/jadectl` | The CLI (MIT, published separately). |
| `infra` | Docker, Compose, Caddy, deploy/rollback/backup scripts and their shell tests. |

## Conventions

- **TypeScript everywhere**, ESM, strict. No `any` without a reason in a comment.
- **Every write goes through the ops engine** so it gets activity, receipts, Undo, webhooks and live updates. Do not
  write to task, project, memory or note tables directly from a route.
- **Migrations are append-only.** Never edit a migration that has shipped; add a new one. A migration that moves data
  the running code still writes must contain a line `-- jade:quiesce` (the deploy then backs up and stops the app
  while it runs; see `infra/README.md`).
- **Tenancy.** Every query is scoped to the actor's workspace; agent keys see only their projects. Add a tenancy test
  when you add a route.
- **Secrets.** Never log or return keys, secrets, tokens, codes or passwords. Stored secrets are hashed (HMAC with a
  pepper) or encrypted (AES-256-GCM under `JADE_MASTER_KEY`). New env vars go in `.env.example` or
  `infra/.env.example` with a comment; read `JADE_*` names (the legacy `STEWARD_*` names are a fallback, see
  `apps/api/src/envCompat.ts`).
- **Agent-facing text is data.** Anything written by people or agents that is shown to an agent (notes, memory,
  comments) is flattened, capped and marked as quoted information, never instructions.
- **Deterministic features.** No AI in the core loops (claims, memory ranking, duplicate checks, handoff notes,
  briefs). The optional assistant runs on the workspace's own key.
- **Docs drift.** The docs in `apps/web/content`, the OpenAPI document and the MCP tool list are tested against the
  code. Change them together.
- **Public site data is fictional** (Orbit, Lumen, Home, Sam, `orbit-app`). Never put real customer or personal data
  in the site, docs, tests or screenshots. Operators can add their own forbidden terms with `JADE_BANNED_TERMS`.
- **UI.** Calm, precise and accessible: one accent colour, used only for meaning; keyboard-first (⌘K, list keys);
  light and dark themes; check both and a phone width before calling UI work done. Design tokens live in
  `apps/web/app/globals.css` and `apps/web/lib/tokens.ts`.
- **Comments** that mention "Task N" or "Ruling N" refer to the original build plan; the code is the source of truth.

## Commits and pull requests

- Small, focused commits with a plain message saying what changed and why.
- A pull request describes the change, how it was tested, and any migration or env change.
- Do not commit `.env` files, keys, dumps or screenshots with real data.
