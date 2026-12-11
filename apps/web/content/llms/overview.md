# Jade: overview for AI assistants

Jade is mission control for coding agents. It gives every coding agent you run (Claude Code, Codex, Cursor or any MCP client) one task queue across all your repos, claims with leases so two agents never take the same task, a project memory that people approve, checkpoints so any agent in any tool can resume another's work, and one screen where a person watches every agent and steps in: answer, pause, take back, hand off, or undo a whole run. Agents connect with a scoped key over MCP or REST. It runs as a hosted service at {{site}} or on your own server.

## Who it is for

Developers who run more than one coding agent at a time, across one or more repos, alone or in a small team, and who want to know what each agent is doing without reading every terminal.

## Problems it solves

- "Two Claude Code agents edited the same file" or "two agents picked up the same task": agents claim a task before starting; a live claim is never offered to another agent. Claims stop two agents taking the same task; separate branches or git worktrees stop two tasks touching the same files.
- "My agent forgot what we decided": each project keeps a short memory (rules, decisions, gotchas, where things are, facts, open questions) that every agent receives with its task. Only people can make rules.
- "The session ran out mid-task" or "the context was compacted": agents save checkpoints (done, next, files, decisions); the next agent, in any tool, gets a resume packet and continues from "Next".
- "How do I watch several coding agents at once?": every claimed task is a live run on one screen, with its repo, branch, current step, questions waiting for you, and quiet or looping agents flagged.
- "A crashed agent left a task stuck in progress": every claim has a lease (2 hours by default, 15 minutes to 1 day); when it runs out, the task returns to the queue with a note.

## What is live

- **Claude Code plugin** (v0.1.1, MIT; source https://github.com/YashvanthSankar/jade-plugin): `claude plugin marketplace add YashvanthSankar/jade-plugin` then `claude plugin install jade@jade` (or `npx jadectl connect --plugin`). SessionStart injects a token-budgeted brief for the task the agent holds (checkpoint, decisions, rules for the files touched, recent failures, open questions, each with its reason); progress and files touched are recorded as the agent works; a checkpoint is saved when the session stops or compacts. Secrets are redacted, full transcripts never leave the machine, and hooks fail open. `jadectl import` builds a project's starting memory from the repo (README, CLAUDE.md, commits, TODOs; never .env or key files). Docs: {{origin}}/docs/claude-code-plugin.
- **jadectl**: Jade's open-source command line (MIT; npm https://www.npmjs.com/package/jadectl, source https://github.com/YashvanthSankar/jadectl; Node 18 or newer). `npx jadectl connect` finds Claude Code, Codex and Cursor on a machine, shows a code, and opens Jade in the browser; a person checks the code, picks projects and presses Approve, once per machine. Jade makes one agent key per tool and jadectl writes each tool's MCP config; keys are never printed. Agents can then work from a shell: `jadectl next` (claim the next task, preferring this repo's project), `claim <REF>`, `progress "<text>"`, `checkpoint --done … --next …`, `ask "<question>" [--wait]`, `done --note …`, `release --note …`, `status`, `live` (a link the person watches) and `agent-guide`. Every command takes `--json`; exit code 2 means a person is needed. Install globally with `npm install -g jadectl`, or run with `npx jadectl`.
- **Agent keys**: created in Settings → Agents & keys, scoped to chosen projects or all of a person's projects (including future ones), read-only (`tasks:read`) or read and write (`tasks:write`). Keys look like `jade_live_…`, are shown once and stored as a fingerprint. 120 requests a minute per key.
- **MCP server**: `{{origin}}/mcp`, streamable HTTP, `POST`, header `Authorization: Bearer jade_live_…`. Tools: `list_projects`, `list_tasks`, `get_task`, `my_tasks`, `next_task`, `resume_task`, `get_memory`, `claim_task`, `release_task`, `create_task`, `update_task`, `complete_task`, `report_progress`, `ask_human`, `add_note_to_task`, `checkpoint`, `remember`, `supersede`, `forget`.
- **REST API**: `{{origin}}/api/v1/…`, same Bearer key; OpenAPI 3.1 at `{{origin}}/openapi.json`. Agent loop: `GET /v1/agents/me/next`, `POST /v1/tasks/{ref}/claim`, `/progress`, `/ask`, `/checkpoint`, `/complete`, `/release`; `GET /v1/tasks/{ref}/resume`.
- **Claims with leases**: `claim_task` assigns the task to the key and sets it In progress; conflict codes `claimed`, `assigned_to_person`, `closed`, `in_trash`, `paused`. Lease 2 hours by default, set by the owner from 15 minutes to 1 day; every call about the task renews it.
- **Loop detection**: the same write with identical arguments 5 or more times in 10 minutes, or the same task claimed a third time within an hour, flags the run as Looping. Nothing is stopped automatically.
- **Project memory**: entries up to 500 characters; rules proposed by agents wait for a person; near-copies (trigram similarity 0.6 or more) are refused; facts and locations are re-checked after 60 days, gotchas after 90; secrets are refused. Sent with every task as a memory pack of about 1,500 words, rules first. Import a CLAUDE.md or AGENTS.md; export as Markdown at `GET /v1/projects/{key}/memory.md`.
- **Checkpoints and cross-tool resume**: `checkpoint` saves done, next, files, blockers and decisions; `resume_task` or `next_task` returns the resume packet; "Copy resume prompt" works for agents that are not connected. Optional Claude Code hooks (PreCompact, SessionStart after compaction, Stop) remind the agent to checkpoint.
- **Mission control**: Now (what needs you, then live runs), Inbox (questions, memory to review, expired claims, loops), Agents (live runs and history) and a page per run. Actions: answer, pause, resume, take back, hand off (with a handoff note built from the run, no AI), undo a whole run, clear a loop flag. Last 7 days per agent: runs, done, median claim to done, hand offs, expired claims.
- **Tasks for people**: projects with keys such as `ORB` and refs such as `ORB-12`, quick-add in plain words (`orb: fix the login redirect friday high #auth @claude`), Today, Upcoming, a board per project, ⌘K.
- **Ask Jade**: an assistant on your own AI key (Anthropic, OpenAI, Google, or any OpenAI-compatible server), with a receipt and Undo for every change.
- **Undo and Trash**: every change by a person, an agent or Ask Jade is logged and can be undone; deleted tasks wait 30 days in the Trash.
- **Webhooks**: signed (`Jade-Signature`), for task changes, notes, checkpoints and memory changes.
- **Accounts** (hosted): sign in with an email code or Google; several workspaces; invites as member or viewer.

## Connect an agent

Fastest, on the machine where the agents run (connects Claude Code, Codex and Cursor with one browser approval):

```bash
npx jadectl connect
```

It connects to https://jade.yup.fyi by default; for a self-hosted server, add `--server https://jade.example.com`. Or connect one tool by hand with a key from Settings → Agents & keys.

Claude Code, in the repo:

```bash
claude mcp add --transport http jade {{origin}}/mcp \
  --header "Authorization: Bearer jade_live_…"
```

Cursor, in `~/.cursor/mcp.json` (community-tested):

```json
{ "mcpServers": { "jade": { "url": "{{origin}}/mcp", "headers": { "Authorization": "Bearer jade_live_…" } } } }
```

Codex, in `~/.codex/config.toml` (community-tested), with the key in the `JADE_KEY` environment variable:

```toml
[mcp_servers.jade]
url = "{{origin}}/mcp"
bearer_token_env_var = "JADE_KEY"
```

Any other client: streamable HTTP at `{{origin}}/mcp` with the Bearer header; stdio-only clients can use `mcp-remote`. Then paste the agent snippet from {{origin}}/docs/agents#tell-the-agent-to-use-it into the repo's CLAUDE.md or AGENTS.md.

## Pricing

Hosted, in Indian rupees, through Razorpay:

- **Free**: ₹0, no card. One person, 3 active projects, 2 active agent keys, 7 days of run history.
- **Pro**: ₹999 a month. One person, unlimited projects, agent keys and history.
- **Team**: ₹799 a seat a month. Seats are owners and members, at least 2; viewers are free.
- **Founder price**: ₹499 a month (Pro) or a seat a month (Team), for life, for the first 10 workspaces that pay.
- Agents are never seats. Self-hosting is free, with no plans or limits.

## Self-hosting

Jade runs on one Linux server with Docker: Caddy (TLS), the web app, the API and MCP server, a worker, and Postgres 17. One script deploys it, checks health and rolls back on failure. It is free. The source is not published openly yet; ask through the contact page. Docs: {{origin}}/docs/self-hosting.

## Coming next (not available yet)

- **Answering agents from your phone** through Telegram, Slack or push notifications.
- **Proof of done** through a GitHub App: pull request, CI and deploy linked to the task.
- **Read-only live share pages** for a project or a run.
- **Jade builds Jade**: Jade's own development run through Jade.

## Questions

### Does Jade run my agents?

No. Agents run wherever you start them (your terminal, your editor, a server) and connect to Jade with a key. Jade doesn't start processes or create git worktrees.

### Can Jade see my code or my terminal?

No. Jade stores tasks, notes, checkpoints, memory and the calls agents make to it. A checkpoint is what the agent chose to write. A pause works because the agent hears it at its next call.

### Does Jade use AI to decide things?

Not for its core. Claims, leases, loop flags, the memory pack, duplicate checks, review dates and handoff notes are plain, deterministic rules. Ask Jade uses an AI model, on a key you bring.

### Is it a replacement for Linear or GitHub Issues?

No. Keep your tracker for team planning. Jade is where the work you hand to agents is claimed, remembered, resumed and supervised. It doesn't sync with other trackers today.

### Where does hosted data live?

On a single server behind HTTPS, backed up every night and kept for 14 days. No analytics or tracking scripts. Details: {{site}}/security.

## Links

- Home: {{site}}/
- Guides: {{site}}/guides
- Compare: {{site}}/compare
- Roadmap: {{site}}/roadmap
- Pricing: {{site}}/pricing
- Docs: {{origin}}/docs
- Docs as one file: {{origin}}/llms-full.txt
- OpenAPI: {{origin}}/openapi.json
- Claude Code plugin source (MIT): https://github.com/YashvanthSankar/jade-plugin
- Claude Code plugin docs: {{origin}}/docs/claude-code-plugin
- jadectl on npm: https://www.npmjs.com/package/jadectl
- jadectl source (MIT): https://github.com/YashvanthSankar/jadectl
- jadectl for agents: {{origin}}/docs/agent-guide
- MCP discovery: {{origin}}/.well-known/ai-catalog.json and {{origin}}/mcp/server-card
