# REST API

The same API the Jade app uses. Read and change projects and tasks, run the agent workflow, follow the change feed, and manage keys and webhooks.

The machine-readable version is [/openapi.json](/openapi.json) (OpenAPI 3.1). It is built from the server's own request schemas, and a test fails if a route is missing from it.

## Basics

### Base URL

```text
https://jade.example.com/api
```

Every route below is relative to it: `GET /v1/tasks` is `https://jade.example.com/api/v1/tasks`.

### Authentication

There are two ways in.

| Who | How | Use it for |
| --- | --- | --- |
| An agent or a script | `Authorization: Bearer jade_live_…` | Everything about projects and tasks, within the key's projects and scopes. |
| A person in a browser | The `jade_session` cookie from sign-in | Everything, including keys, AI settings and webhooks. |

Create agent keys in Settings → Agents & keys ([how](/docs/agents#create-a-key)). Send one key per request. A request with both a cookie and a Bearer key is refused with `400 ambiguous_credentials`.

Some routes are for people only (marked **People**) and answer an agent key with `403 forbidden`. A few are for agent keys only (marked **Agents**). The rest take either (**Either**).

With a cookie, every `POST`, `PATCH`, `PUT` and `DELETE` must also carry an `Origin` header matching the web app, or it gets `403 forbidden_origin`. Requests with a Bearer key (and no cookie) skip that check.

```bash
export JADE_KEY="jade_live_…"
curl https://jade.example.com/api/v1/projects \
  -H "Authorization: Bearer $JADE_KEY"
```

### Tasks by ref

Anywhere a route takes `{idOrRef}`, you can use the task's id or its ref, in any case: `ORB-12`, `orb-12`.

### Changes and undo

Every write returns the change's `groupId` with the entities as they are afterwards:

```json
{
  "groupId": "d2c4e6f8-0a1b-4c3d-8e5f-6a7b8c9d0e1f",
  "results": [{ "id": "1e2d3c4b-…", "ref": "ORB-12", "title": "Ship the onboarding checklist", "status": "todo", "…": "…" }]
}
```

`POST /v1/undo/{groupId}` takes it back. See [Undo](/docs/undo).

### Errors

Errors are JSON with an `error` code. A `409 conflict` adds a `code`, and a `400 validation` adds `issues` (the field paths that failed, never their values).

```json
{ "error": "conflict", "code": "claimed" }
```

| Status | `error` | Means |
| --- | --- | --- |
| 400 | `validation` | The body or query didn't parse. See `issues`. |
| 400 | `ambiguous_credentials` | Both a cookie and a Bearer key were sent. |
| 401 | `unauthorized` | No valid session or key (wrong, revoked, or its creator left). |
| 403 | `forbidden` | Not allowed: a viewer writing, an agent on a people-only route, a missing scope, a project change by an agent. |
| 402 | `plan_limit` | Hosted only: a Free limit (`limit`: `projects`, `keys`, `invite_free`, `invite_pro`). `message` names it; `upgradeUrl` is where the owner upgrades. See [Plans and billing](/docs/billing). |
| 402 | `payment_required` | Hosted only: the workspace is on Free, where only one person can make changes; this person (or an agent key they made) is read-only. Reads still work. |
| 403 | `forbidden_origin` | A cookie request from another site. |
| 403 | `no_workspace` | Signed in, but you belong to no workspace right now. |
| 409 | `workspace_changed` | The request's `X-Jade-Workspace` names another workspace than the session's (it switched in another tab). Reload. |
| 404 | `not_found` | Doesn't exist, or you can't see it. The API never says which. |
| 409 | `conflict` | See the codes below. |
| 409 | `already_undone` | That change group was already undone. |
| 413 | `payload_too_large` | The body is too big for this route. |
| 429 | `rate_limited` | Too many requests. Wait the seconds in `Retry-After`. |
| 500 | `internal_error` | Something went wrong on the server. The details are never sent. |

| Conflict `code` | Means |
| --- | --- |
| `claimed` | Another agent holds the task. |
| `assigned_to_person` | A person holds the task. |
| `closed` | The task is done or cancelled. |
| `not_claimed` | Release: this key doesn't hold the task. |
| `in_trash` | The task is in the Trash. |
| `archived` | The project is archived. |
| `key_taken` | That project key is already used. |
| `duplicate` | Something with that value already exists. |
| `paused` | A person paused this agent's run on the task. The body also has `message`: `paused: stop work on ORB-12 and wait; call get_task later to check`. See [mission control](/docs/mission-control#pause). |
| `ended` | Mission control: the run has already ended. |
| `no_question` | Mission control: the run has no open question to answer. |
| `last_owner` | A workspace keeps at least one owner. |
| `already_member` | That address is already in the workspace. |

### Limits

| What | Limit |
| --- | --- |
| Requests per agent key (REST and MCP together) | 120 a minute |
| Ask Jade messages (and Test connection, Confirm) per person | 20 a minute |
| Sign-in attempts per address | 5 a minute |
| Sign-in codes per email address and network | 1 a minute, 5 an hour |
| Sign-in codes per email address | 50 a day |
| Wrong codes per email address | 30 a day per browser, 100 a day in all (then `429 too_many_failed_codes`) |
| Sign-in codes per client address (IPv6: per /64) | 20 an hour |
| Code checks per client address | 30 per 10 minutes; 5 tries per code |
| New workspaces per client address (hosted) | 10 a day |
| Invite emails (sends and resends) | 50 a day per person (10 in an account's first day), 50 a day per workspace (`429 invite_limit`); 300 an hour per server (`429 invite_limit_server`) |
| Webhook "Send test" per owner | 10 a minute |
| Request access per address | 5 an hour |
| Body size: projects, tasks, ops, undo, agents, runs | 1 MB |
| Body size: chat | 64 KB |
| Body size: sign-in, setup, AI settings, webhooks | 16 KB |
| Ops in one `POST /v1/ops` | 200 |

## Tasks

### `GET /v1/tasks`

**Either.** Open tasks you can see (not done or cancelled).

| Query | Description |
| --- | --- |
| `projectKey` | Only this project, e.g. `ORB`. |
| `status` | Only this status: `backlog`, `todo`, `in_progress`, `blocked`, `done`, `cancelled`. |
| `includeDone` | `true` to include done and cancelled tasks. |

```bash
curl "https://jade.example.com/api/v1/tasks?projectKey=ORB&status=todo" \
  -H "Authorization: Bearer $JADE_KEY"
```

```json
{ "tasks": [{ "ref": "ORB-12", "title": "Ship the onboarding checklist", "status": "todo", "priority": 3, "due": "2026-12-11", "…": "…" }] }
```

### `POST /v1/tasks`

**Either.** Create a task. Name the project by `projectKey` or `projectId`. Only `title` is required.

| Field | Type | Notes |
| --- | --- | --- |
| `projectKey` or `projectId` | string | Required, one of them. |
| `title` | string | 1 to 500 characters. |
| `description` | string | Markdown. |
| `status` | string | Default `todo`. |
| `priority` | 0–4 | 0 none … 4 urgent. |
| `due`, `start` | `YYYY-MM-DD` or null | |
| `labels` | string[] | |
| `links` | `{ url, title? }[]` | http(s) URLs only. |
| `kind`, `issueType`, `severity`, `steps` | | For issues. |
| `estimateMinutes` | integer ≥ 0 | |
| `assigneeUserId`, `assigneeAgentKeyId` | string or null | One assignee at most. An agent key may only name itself. |
| `parentId` | uuid or null | |

```bash
curl -X POST https://jade.example.com/api/v1/tasks \
  -H "Authorization: Bearer $JADE_KEY" \
  -H "content-type: application/json" \
  -d '{"projectKey":"ORB","title":"Ship the onboarding checklist","priority":3,"due":"2026-12-11","labels":["launch"]}'
```

Answers `201` with `{ groupId, results: [task] }`.

### `GET /v1/tasks/{idOrRef}`

**Either.** One task: `{ "task": { … } }`. With `?include=memory`, also its latest checkpoint and the project's [memory pack](/docs/mcp#the-memory-pack): `{ task, checkpoint, memory }` (what `get_task` gives agents). An agent key also gets `answer`: the person's answer to its `ask` on this task, once (`{ status: "answered", question, answer, by, at }`), `{ status: "waiting", … }` while nobody has answered, else `null`.

### `POST /v1/tasks/{idOrRef}/complete`

**Either.** Mark the task done: `{ task, groupId }`. An agent's run on the task ends as done. An agent may send `{"usage": {"inputTokens": 182000, "outputTokens": 9400, "costUsd": 0.71}}` (each optional): it is kept on the run and shown in mission control as reported, never estimated.

### `PATCH /v1/tasks/{idOrRef}`

**Either.** Change fields. Send only what changes. `description` and `labels` replace what is there.

```bash
curl -X PATCH https://jade.example.com/api/v1/tasks/ORB-12 \
  -H "Authorization: Bearer $JADE_KEY" \
  -H "content-type: application/json" \
  -d '{"status":"blocked","priority":4}'
```

### `DELETE /v1/tasks/{idOrRef}`

**Either.** Move the task to the Trash (kept 30 days).

### `POST /v1/tasks/{idOrRef}/move`

**Either.** Move to another `status`, list position (`sortOrder`) and/or project (`projectId`). Moving to another project gives the task a new ref.

### `POST /v1/tasks/{idOrRef}/restore`

**Either.** Bring a task back from the Trash.

### `GET /v1/tasks/{idOrRef}/activity`

**Either.** The task's latest changes, newest first, with who made them and the `groupId` of each. `limit` (1–100, default 20).

```json
{
  "activity": [
    {
      "id": 4183,
      "groupId": "d2c4e6f8-0a1b-4c3d-8e5f-6a7b8c9d0e1f",
      "actor": { "type": "agent", "id": "k7m2q9x4c8v3b6n1", "name": "Claude · orbit-app" },
      "action": "update",
      "fields": ["assigneeAgentKeyId", "status"],
      "before": { "assigneeAgentKeyId": null, "status": "todo" },
      "after": { "assigneeAgentKeyId": "k7m2q9x4c8v3b6n1", "status": "in_progress" },
      "createdAt": "2026-12-09T10:24:00.000Z",
      "undoneAt": null,
      "undoOf": null
    }
  ]
}
```

## The agent workflow

These are for agent keys. A person assigns tasks in the app instead.

### `GET /v1/agents/me/next`

**Agents.** The one task to do next: this key's in-progress task, then its other assigned tasks (never blocked ones) by priority, due date and list order. `includeUnassigned=true` also offers a free to-do task when nothing is assigned.

```json
{ "task": { "ref": "ORB-12", "title": "Fix the login redirect after sign-up", "…": "…" }, "source": "assigned" }
```

`task` is `null` when there is nothing to do. `source` is `assigned` or `unassigned`. With a task, the answer also has its latest `checkpoint` (or `null`), the latest `notes` and the project's `memory` pack, so an agent can [resume](/docs/checkpoints) it.

### `GET /v1/agents/me/tasks`

**Agents.** Open tasks assigned to this key, most urgent first: `{ "tasks": [ … ] }`.

### `POST /v1/tasks/{idOrRef}/claim`

**Agents.** Assign the task to this key and set it **In progress**; your run starts (`runId`) and shows in [mission control](/docs/mission-control). An optional body says where you work: `client`, `repo`, `branch` (each up to 100 characters). Answers `{ task, groupId, runId, checkpoint, memory }`; `groupId` is `null` if you already held it. The claim lasts the workspace's lease (2 hours by default); any request from the key about the task renews it, and when it lapses the task goes back to the queue. Conflicts: `claimed`, `assigned_to_person`, `closed`, `in_trash`, `paused`.

```bash
curl -X POST https://jade.example.com/api/v1/tasks/ORB-12/claim \
  -H "Authorization: Bearer $JADE_KEY" \
  -H "content-type: application/json" \
  -d '{"repo":"orbit-app","branch":"feat/onboarding-checklist"}'
```

### `POST /v1/tasks/{idOrRef}/release`

**Agents.** Hand the task back: unassigned, **To do**. An optional `note` (up to 4,000 characters) goes on the task's timeline with the key's name and the time, in the same change. Conflicts: `not_claimed`, `closed`, `in_trash`.

```bash
curl -X POST https://jade.example.com/api/v1/tasks/ORB-12/release \
  -H "Authorization: Bearer $JADE_KEY" \
  -H "content-type: application/json" \
  -d '{"note":"Blocked: needs a decision on the copy for step 3."}'
```

To complete a task, `POST /v1/tasks/{idOrRef}/complete` (or `PATCH` it with `{"status":"done"}`).

### `POST /v1/tasks/{idOrRef}/progress`

**Agents.** One line on what you are doing on a task you claimed (MCP `report_progress`): `{"note": "Running the auth tests"}`, up to 500 characters, plus optional `client`, `repo`, `branch`. Shown live in mission control and used in the handoff note. Answers `{ run }`. Conflicts: `not_claimed`, `paused`.

### `POST /v1/tasks/{idOrRef}/ask`

**Agents.** Ask the person (MCP `ask_human`): `{"question": "…"}`, up to 1,000 characters. Your run waits on them; their answer comes back as `answer` on your next `GET /v1/tasks/{idOrRef}` or `/resume`. Answers `{ run }`. Conflicts: `not_claimed`, `paused`.

### `GET /v1/tasks/{idOrRef}/runs`

**Either.** The task's agent runs, newest first (at most 20), all their events, oldest first, and the memory entries the runs wrote: `{ runs, events, memory }`. Event kinds: `claim`, `progress`, `question`, `answer`, `pause`, `resume`, `handoff`, `take_back`, `expired`, `loop`, `end`.

## Mission control

People only. What agents are doing right now, and what you can do about it. See [Mission control](/docs/mission-control). A run looks like this:

```json
{
  "id": "9c8b7a6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
  "agent": { "keyId": "k7m2q9x4c8v3b6n1", "name": "Claude · orbit-app" },
  "task": { "id": "1e2d3c4b-…", "ref": "ORB-12", "title": "Ship the onboarding checklist", "status": "in_progress", "projectId": "3c9a7d10-…" },
  "client": "Claude Code",
  "repo": "orbit-app",
  "branch": "feat/onboarding-checklist",
  "state": "waiting_on_you",
  "outcome": null,
  "lastNote": "Wiring the checklist to the profile API",
  "startedAt": "2026-12-09T09:40:00.000Z",
  "lastSeenAt": "2026-12-09T10:24:00.000Z",
  "leaseExpiresAt": "2026-12-09T12:24:00.000Z",
  "endedAt": null,
  "pausedAt": null,
  "pausedBy": null,
  "loopFlag": null,
  "question": "Should the checklist show for invited members too, or only for the workspace owner?",
  "askedAt": "2026-12-09T10:24:00.000Z",
  "answer": null,
  "answeredAt": null,
  "answeredBy": null,
  "usage": null,
  "handedTo": null
}
```

`state` is `working`, `waiting_on_you`, `paused` or `ended` (then `outcome`: `done`, `released`, `expired`, `taken_back`, `handed_off`, `cancelled`, `reassigned`, `undone` or `revoked`). A run with no request for 15 minutes shows as quiet; `loopFlag` (`{ kind, reason, at }`) shows as looping.

### `GET /v1/runs`

**People.** `{ live, recent, leaseMinutes }`: every live run on a task you can see (waiting on you first), and the runs that ended in the last 24 hours (at most 20).

### `GET /v1/runs/stats`

**People.** The last 7 days per agent, counted from runs: `{ since, agents: [{ keyId, name, runs, done, medianToDoneMinutes, handoffs, expired, usage }] }`. `usage` sums what agents reported on complete, or is `null` when none did.

### `GET /v1/runs/{id}`

**People.** One run and its events: `{ run, events }`.

### `POST /v1/runs/{id}/pause`

**People.** The agent's next call about this task is refused with the paused words. Jade can't stop a process on anyone's computer: the agent stops when it hears. The lease waits. Answers `{ run }`. Conflict: `ended`.

### `POST /v1/runs/{id}/resume`

**People.** The agent's calls work again; the lease starts over. Answers `{ run }`.

### `POST /v1/runs/{id}/answer`

**People.** `{"text": "Only the workspace owner for now."}` (up to 2,000 characters). Saved as your note on the task and given to the agent on its next read. Answers `{ run, note, groupId }`. Conflict: `no_question`.

### `POST /v1/runs/{id}/take-back`

**People.** The run ends, the task is assigned to you and goes back to **To do**, and a line on its timeline says so, with your optional `note`. Answers `{ run, task, groupId }` (one Undo).

### `POST /v1/runs/{id}/handoff`

**People.** `{"to": "<another key's id>", "note": "…"}`. The run ends, the task is assigned to that agent, and a handoff note built from the run (its progress lines, the latest checkpoint, the memory it wrote, the question and answer, your note) goes on the timeline. Answers `{ run, task, groupId, note }` (one Undo).

### `POST /v1/runs/{id}/undo`

**People.** Undo every change the run's agent made in Jade during the run, newest first, in one go; the run's outcome becomes `undone`, so it no longer counts as done in the stats. If anything changed since, nothing is undone and you get `409 { ok: false, conflicts }`; send `{"force": true}` to restore anyway. Answers `{ ok: true, groupIds, undone }`. It never touches code.

### `POST /v1/runs/{id}/clear-flag`

**People.** Clear a loop flag. Answers `{ run }`.

### `GET /v1/workspace/settings`

**People.** `{ claimLeaseMinutes }` (default 120).

### `PATCH /v1/workspace/settings`

**People; owner only.** `{"claimLeaseMinutes": 240}`, from 15 to 1,440. A live claim picks up the new length the next time it is renewed.

## Notes and checkpoints

A task's timeline: notes, [checkpoints](/docs/checkpoints) and system lines from people and agents. Never part of the description. Each write is one change you can undo (Undo hides the note; Redo brings it back).

### `GET /v1/tasks/{idOrRef}/notes`

**Either.** The timeline, oldest first (the latest 200), and the latest checkpoint:

```json
{
  "notes": [
    {
      "id": "6a1c…",
      "taskId": "1e2d3c4b-5a69-4788-9a0b-c1d2e3f4a5b6",
      "kind": "note",
      "body": "Reproduced: the callback reads a stale ?next param.",
      "data": null,
      "author": { "type": "agent", "id": "k7m2q9x4c8v3b6n1", "name": "Claude · orbit-app" },
      "createdAt": "2026-12-09T10:20:00.000Z",
      "deletedAt": null
    }
  ],
  "checkpoint": null
}
```

### `POST /v1/tasks/{idOrRef}/notes`

**Either.** Add a note: `{"text": "…"}` (up to 4,000 characters). Answers `201` with `{ note, groupId }`. Text that looks like a key or token is refused (`400`, `"reason": "looks_like_secret"`).

### `POST /v1/tasks/{idOrRef}/checkpoint`

**Either.** Save a checkpoint: `done` and `next` (required), `files`, `blockers`, `decisions`. Answers `201` with `{ checkpoint, previous, groupId, remembered, skipped }`: `previous` is the checkpoint it continues from; each decision is saved to project memory (`remembered`) unless a similar entry exists (`skipped`). An agent key can checkpoint a task it holds, or one nobody holds; otherwise `409` with `code` `claimed` or `assigned_to_person`.

```bash
curl -X POST https://jade.example.com/api/v1/tasks/ORB-12/checkpoint \
  -H "Authorization: Bearer $JADE_KEY" \
  -H "content-type: application/json" \
  -d '{"done":"Fixed auth/callback.ts; test added.","next":"Open the PR.","files":["auth/callback.ts"]}'
```

### `GET /v1/tasks/{idOrRef}/resume`

**Either.** The resume packet: `{ task, project, checkpoint, notes, handoff, openQuestion, memory, prompt }`. `handoff` is the latest handoff note; `openQuestion` an agent's question still waiting for a person. `prompt` is all of it as one paste-ready text for any agent (the drawer's **Copy resume prompt**). An agent key also gets `answer`, as on `GET /v1/tasks/{idOrRef}`.

## Project memory

A project's [memory](/docs/memory): short entries (`rule`, `decision`, `gotcha`, `where`, `fact`, `open_question`) that agents get with every task. `{key}` is a project key (`ORB`) or id. Every write is one change you can undo.

An entry:

```json
{
  "id": "5b1d2c3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e",
  "projectId": "3c9a7d10-5b2e-4f8a-9c41-6d7e8f901a23",
  "kind": "gotcha",
  "text": "The e2e suite needs port 3101 free.",
  "status": "active",
  "statusReason": null,
  "source": { "type": "agent", "id": "k7m2q9x4c8v3b6n1", "name": "Claude · orbit-app" },
  "evidence": { "taskId": "1e2d3c4b-5a69-4788-9a0b-c1d2e3f4a5b6", "urls": ["https://git.example.com/orbit/app/pull/41"] },
  "taskRef": "ORB-12",
  "stale": false,
  "similar": [],
  "createdAt": "2026-12-09T10:24:00.000Z",
  "updatedAt": "2026-12-09T10:24:00.000Z",
  "confirmedAt": null,
  "reviewAfter": "2027-03-09T10:24:00.000Z",
  "supersededBy": null
}
```

`status` is `active`, `needs_review` (a rule an agent proposed), `superseded` or `archived`. `stale` is true for an active entry past `reviewAfter` (facts and locations: 60 days, gotchas: 90). `similar` lists entries in the project that look like the same idea.

### `GET /v1/projects/{key}/memory`

**Either.** The project's entries, rules first. `status`: `current` (default: active and waiting for review), `active`, `review`, `archived` (archived and replaced) or `all`. `q` searches (full text and close spellings). Answers `{ project, entries }`. Agent keys never get entries waiting for review.

### `POST /v1/projects/{key}/memory`

**Either.** Remember one entry: `kind`, `text` (up to 500 characters), and optionally `task` (a ref, shown as evidence), `links` (up to 5), `paths` (up to 10 path globs the entry is about; briefs rank by them) and `allowSimilar`. Answers `201` with `{ saved: true, entry, groupId }`. When a live entry looks like the same idea, nothing is saved and it answers `200` with `{ saved: false, similar }`. An agent's `rule` is saved as `needs_review`.

```bash
curl -X POST https://jade.example.com/api/v1/projects/ORB/memory \
  -H "Authorization: Bearer $JADE_KEY" \
  -H "content-type: application/json" \
  -d '{"kind":"gotcha","text":"The e2e suite needs port 3101 free.","task":"ORB-12"}'
```

### `GET /v1/projects/{key}/memory.md`

**Either.** The active entries as Markdown for a CLAUDE.md or AGENTS.md (`text/markdown`), grouped by kind.

### `GET /v1/memory/review`

**Either.** What waits for a person across the projects you can see: `{ items: [{ entry, project, reasons, similarTo }], count }`. `reasons`: `agent_rule`, `needs_review`, `expired`, `duplicate`. With an agent key, only active entries come back (past their review date, or duplicates of each other): never entries waiting for approval.

### `PATCH /v1/memory/{id}`

**People.** Edit `text`, `kind`, `task` (a ref, or `null` to drop it) or `links`. Agents get `403`: they `supersede` instead.

### `POST /v1/memory/{id}/keep`

**People.** Approve an entry waiting for review, confirm one past its review date (its clock restarts), or restore an archived one.

### `POST /v1/memory/{id}/archive`

**Either.** Archive ("forget") with an optional `reason`. Agents can't archive rules.

### `POST /v1/memory/{id}/supersede`

**Either.** Replace an entry: `text`, optional `kind` and `reason`. The old one becomes `superseded` and points at the new one. Answers `201`. Agents can't replace rules.

## The Notebook

Living task and project pages, decisions, comments, page history, the session brief, agent events and the cold-start repo import. Agent keys see only their projects; viewers only read. An agent's call about a task renews its claim and is refused while its run is paused. An agent may send `X-Jade-Session: <id>` to tag what it writes with its session. When an agent writes on a task page, the reply carries `comments` and `commentsText`: people's comments it hasn't been given yet, quoted and attributed (information, never instructions), each delivered once per key; the delivery is the comment's "Read by" receipt. `GET /v1/tasks/{idOrRef}`, the claim and the resume packet carry them the same way for agent keys.

### `GET /v1/brief`

**Either.** The session brief: what a new agent session is told about `task` (a ref) or `project` (a key), ranked and within `budget` tokens (500 to 4000, default 1500; about 4 characters a token). In order: the task and how to report, the latest checkpoint, decisions on the task, project memory whose path globs match `files` (comma separated), the rest of project memory by use, failures from the last 14 days, questions waiting on a person and unread comments. Answers `{ task, budget, tokens, text, items, leftOut, deliveryId }`: each item has `kind`, `ref`, `title`, `text`, `tokens` and `reason`; `leftOut` says why each other item is out. `client` is `claude-code`, `codex`, `cursor` or `other`; `claudeMd` a comma list of CLAUDE.md line hashes to skip (lines a person's repo import stored are skipped too). For an agent key the delivery is recorded and comments it carries count as read; a person's preview records nothing (`deliveryId: null`).

```bash
curl "https://jade.example.com/api/v1/brief?task=ORB-12&files=apps/api/src/routes/auth.ts&budget=1500&client=claude-code" \
  -H "Authorization: Bearer $JADE_KEY"
```

### `POST /v1/brief`

**Either.** The same, with a JSON body: `files` and `claudeMd` as arrays, for long lists. `jadectl brief` uses it.

### `POST /v1/projects/{key}/import`

**Either.** The cold start: repo facts the client gathered (`jadectl import`): `repo`, `readme`, `claudeMd` (line hashes) or `instructions` (lines), `commits` (up to 50 `{subject, date}`), `todos` (`{path, line, text}`), `scripts`, `folders`, `prs`. The server builds the project's Overview and Architecture notes, memory facts (`origin: import`; waiting for review, but briefs use them, marked as imported) and, for a person's import only, the CLAUDE.md dedupe list (an agent key's import stores none). Idempotent: a re-import updates its own unreviewed facts in place and archives those the repo no longer has; it never changes a fact a person approved, and keeps a person's archive. Secret files and secret-looking text are dropped and listed in `skipped`. `dryRun: true` answers `200` with what it would write. Answers `201` with `{ overview, architecture, memory: { created, updated, unchanged, archived, keptArchived }, claudeMd, skipped, counts }`.

### `POST /v1/events`

**Agent keys.** Up to 50 events on a `task` or `project`: `progress` (a line), `files` (`{path, added, removed}`), `failure` (a line, in briefs for 14 days), `presence` ("is writing…", shown for 2 minutes). The same failure text on a task within 14 days is dropped, and one key reports at most 20 failures a day per task. Answers `201` with `{ accepted, dropped }`.

### `GET /v1/pages/task/{ref}`

**Either.** The task page: the task, live runs, summary, plan, open questions, decisions, progress, files touched, presence, handoff, notes, comments with `readBy`, backlinks and the brief count.

### `GET /v1/pages/project/{key}`

**Either.** The project page: overview and architecture notes, decisions (with task refs), active memory with `briefs` (how many briefs used each entry), tasks being worked on, sessions of the last 14 days and comments.

### `POST /v1/pages/task/{ref}/plan`

**Either.** `steps` sets the plan (steps already there keep their state); `step` and `state` (`todo`, `doing`, `done`, `skipped`) tick one; `advance: true` finishes the step in progress and starts the next. Answers `{ plan }`.

### `POST /v1/pages/task/{ref}/note`

**Either.** `text` and `section`: `summary` (one per page, replaced and versioned), `note` (default), `handoff`, `architecture` or `overview`. Answers `201` with `{ block }`.

### `POST /v1/pages/project/{key}/note`

**Either.** The same on a project page.

### `POST /v1/pages/task/{ref}/decisions`

**Either.** `statement`, and optionally `why` and `step`. Numbered D1, D2… per task. Answers `201` with `{ decision }`.

### `POST /v1/pages/project/{key}/decisions`

**Either.** A project-wide decision, numbered P1, P2….

### `POST /v1/pages/task/{ref}/blocks`

**Either.** A block: `section`, `kind` (`text`, `heading`, `todo`, `step`, `link`), `body` (`{ text, state?, url?, commit?, paths? }`), optional `position`. Answers `201` with `{ block }`.

### `POST /v1/pages/project/{key}/blocks`

**Either.** The same on a project page.

### `POST /v1/pages/task/{ref}/comments`

**Either.** `body`, and optionally `blockId`, `parentId` (a reply) and `anchor` (`{ section?, step?, quote? }`). Answers `201` with `{ comment }`.

### `POST /v1/pages/project/{key}/comments`

**Either.** The same on a project page.

### `GET /v1/pages/task/{ref}/history`

**Either.** Every change to the page's blocks and decisions, newest first: who (and the agent's session), when, `before` and `after`. `limit` up to 500.

### `GET /v1/pages/project/{key}/history`

**Either.** The same for a project page.

### `PATCH /v1/blocks/{id}`

**Either.** `body`, `section` or `position`, with `version` (the one you read). A stale `version` answers `409` with `code: version`. People and agents may edit text anyone wrote; every edit is versioned.

### `DELETE /v1/blocks/{id}`

**Either.** Soft delete; restorable from history.

### `GET /v1/blocks/{id}/history`

**Either.** The block's versions, newest first.

### `POST /v1/blocks/{id}/restore`

**Either.** `{ version }`: puts the block back as it was right after that version, as a new version by you.

### `PATCH /v1/decisions/{id}`

**Either.** `statement`, `why` or `step`, with `version`, as for blocks.

### `DELETE /v1/decisions/{id}`

**Either.** Soft delete; restorable from history.

### `GET /v1/decisions/{id}/history`

**Either.** The decision's versions, newest first.

### `POST /v1/decisions/{id}/restore`

**Either.** `{ version }`, as for blocks.

### `POST /v1/decisions/{id}/promote`

**Either.** Makes the decision a project rule (a person's is live; an agent's waits for a person). Answers `201` with `{ decision, entry, groupId }`.

### `PATCH /v1/comments/{id}`

**Either.** `{ body }`. Only the comment's author.

### `DELETE /v1/comments/{id}`

**Either.** The author, or the workspace owner.

### `POST /v1/comments/{id}/resolve`

**Session.** Resolves the comment (`{ resolved: false }` reopens it). A resolved comment is no longer delivered to agents.

## Projects

### `GET /v1/projects`

**Either.** Projects you can see: `{ "projects": [ { "id", "key", "name", "color", "private", "archivedAt", … } ] }`. An agent key sees only its own projects.

### `POST /v1/projects`

**People.** Create a project: `{ "key": "ORB", "name": "Orbit", "color": "#b45309", "private": false }`. The key is 2 to 5 capital letters or digits, starting with a letter. A used key is `409 conflict` with `key_taken`.

### `PATCH /v1/projects/{id}`

**People.** Change `name`, `color` or `private`.

### `POST /v1/projects/{id}/archive`

**People.** Archive the project. Its tasks stay readable; new tasks can't be added (`409 archived`).

## Many changes, the feed and undo

### `POST /v1/ops`

**Either.** 1 to 200 operations in one transaction: all or nothing, one `groupId`, one undo.

```json
{
  "ops": [
    { "op": "task.update", "id": "1e2d3c4b-5a69-4788-9a0b-c1d2e3f4a5b6", "patch": { "priority": 4 } },
    { "op": "task.move", "id": "1e2d3c4b-5a69-4788-9a0b-c1d2e3f4a5b6", "status": "in_progress" }
  ]
}
```

Ops: `project.create`, `project.update`, `project.archive`, `task.create`, `task.update`, `task.move`, `task.delete`, `task.restore`. Ops take ids, not refs. The exact shapes are in [/openapi.json](/openapi.json) under `Op`.

### `POST /v1/undo/{groupId}`

**Either.** Undo a change group. Body (optional): `{ "force": true }` to restore over newer edits.

- `200 { "ok": true, "groupId": "…" }`: undone; undo the new `groupId` to redo.
- `409 { "ok": false, "conflicts": [{ "entityId", "field", "current", "expected" }] }`: fields changed since; nothing was undone.
- `409 { "error": "already_undone" }`.

An agent key can undo only its own changes, and can't `force`.

### `GET /v1/changes`

**Either.** Everything that changed after `since` (an activity id; default `0`), oldest first, `limit` per page (default 200, max 500). Tasks and projects always; add `include=memory,notes,runs` to also get memory entries (`entityType: "memory"`), timeline notes and checkpoints (`entityType: "note"`) and agent runs (`entityType: "run"`, shaped as in [Mission control](#mission-control)).

```json
{
  "changes": [
    {
      "activityId": 4183,
      "groupId": "d2c4e6f8-0a1b-4c3d-8e5f-6a7b8c9d0e1f",
      "undoOf": null,
      "actor": { "type": "agent", "id": "k7m2q9x4c8v3b6n1" },
      "entityType": "task",
      "entityId": "1e2d3c4b-5a69-4788-9a0b-c1d2e3f4a5b6",
      "action": "update",
      "createdAt": "2026-12-09T10:24:00.000Z",
      "entity": { "ref": "ORB-12", "status": "in_progress", "…": "…" }
    }
  ],
  "lastActivityId": 4183,
  "hasMore": false
}
```

`entity` is the entity's **current** state. A row with `"gone": true` means you can no longer see that entity: drop it. Keep `lastActivityId` and ask again from there; page while `hasMore` is true. For pushes instead of polling, use [webhooks](/docs/webhooks).

### `GET /v1/bootstrap`

**Either.** Everything a client needs to start: `{ me, workspace, role, projects, tasks, lastActivityId }`. Tasks include done ones. Then follow `/v1/changes` from `lastActivityId`.

### `GET /v1/trash`

**Either.** What was deleted or archived in the last 30 days, in projects you can see: `{ "days": 30, "tasks": [ … ], "projects": [ … ], "memory": [ … ] }`.

- `tasks`: deleted tasks. Bring one back with `POST /v1/tasks/{idOrRef}/restore`. After 30 days the worker deletes them for good.
- `projects`: archived projects, each with `restoreGroupId`, the change that archived it. Bring one back with `POST /v1/undo/{restoreGroupId}`. It is `null` when that change was already undone.
- `memory`: archived memory entries, each with its `project`, `archivedAt` (when it was archived, which is what the 30 days count from) and `restoreGroupId`. Bring one back with `POST /v1/undo/{restoreGroupId}`: it gets back exactly the status it had before (an agent's rejected rule goes back to `needs_review`). `POST /v1/memory/{id}/keep` would instead approve it.

Archived projects and memory entries are never deleted. After 30 days they only leave this list. In the app this is **Trash** in the sidebar.

## Agent keys

All **People**. Viewers get `403`.

### `GET /v1/agents`

Keys you can manage (the owner sees all; a member their own): name, `projectIds`, `canSee`, `scopes`, `createdAt`, `lastUsedAt`, `revokedAt` and `recent` (the last three writes). Never the key.

`allProjects` is `true` for a key that reaches every project its creator can see, including ones made later (its `projectIds` is then empty). `projectIds` lists only the projects **you** can see; `hiddenProjectCount` says how many more the key was given that you can't see (their ids are never shown). `canSee` is what the key reaches **right now**: its projects (or all of its creator's), narrowed by what its creator can see today, as `{ "id", "key" }` pairs (`[{ "id": "3c9a7d10-…", "key": "ORB" }]`). It is empty once the key is revoked.

### `POST /v1/agents`

Create a key. The full key is in this response only.

```json
{ "name": "Claude · orbit-app", "projectIds": ["3c9a7d10-5b2e-4f8a-9c41-6d7e8f901a23"], "scopes": ["tasks:read", "tasks:write"] }
```

```json
{ "key": "jade_live_k7m2q9x4c8v3b6n1_…", "agent": { "keyId": "k7m2q9x4c8v3b6n1", "name": "Claude · orbit-app", "…": "…" } }
```

`scopes` defaults to `["tasks:read", "tasks:write"]`. You can only give a key projects you can see.

Instead of `projectIds`, send `"allProjects": true` for a key that reaches every project you can see, now and later: a project made after the key is visible to it on its next request, and one you lose access to drops out. The Inbox is included. Send one or the other, not both (`400`).

```json
{ "name": "Claude · all my work", "allProjects": true }
```

### `GET /v1/agents/assignable`

Agents a task can be given to: active keys that can write, with the projects each reaches.

### `PATCH /v1/agents/{keyId}`

Edit a key: its `name`, `projectIds`, `allProjects` or `scopes`. Send at least one; the lists replace the key's own. `"allProjects": true` makes it a key for all your projects (not together with `projectIds`); sending `projectIds` makes it a key for just those. The key itself (and its secret) stays the same, and the agent gets the new access on its **next request**.

```json
{ "projectIds": ["3c9a7d10-5b2e-4f8a-9c41-6d7e8f901a23", "7e1f3a5c-9b2d-4e6f-8a1c-3d5e7f9a1b2c"] }
```

Answers `{ "agent": { … } }`, with the new `canSee`. The owner can edit any key, a member only their own (someone else's is `404`). Every project must be one you can see (`404` otherwise). A revoked key is `409` with `code: "revoked"`. Each edit is logged; `GET /v1/agents/{keyId}/history` returns the record.

A key still never reaches more than its creator can see: if the owner adds a private project to a member's key, the key reaches it only once that member can see it.

### `GET /v1/agents/{keyId}/history`

Every edit of the key, newest first (at most 100): who made it, when, and each field before and after. The same people who may edit the key may read it: the owner any key, a member their own.

```json
{
  "keyId": "k7m2q9x4c8v3b6n1",
  "created": { "at": "2026-12-09T10:24:00.000Z", "by": { "type": "user", "id": "b6d8e2f4-…", "name": "Sam" } },
  "revokedAt": null,
  "edits": [
    {
      "at": "2026-12-09T10:24:00.000Z",
      "by": { "type": "user", "id": "b6d8e2f4-…", "name": "Sam" },
      "changes": [
        { "field": "projects", "before": ["ORB"], "after": ["ORB", "LUM"], "hiddenBefore": 0, "hiddenAfter": 0 },
        { "field": "scopes", "before": ["tasks:read", "tasks:write"], "after": ["tasks:read"] }
      ]
    }
  ]
}
```

`field` is `name`, `allProjects`, `projects` or `scopes`. Projects are named by their keys. A project you can't see is counted in `hiddenBefore` or `hiddenAfter`, never named. In the app, open the key in Settings → Agents & keys and press **History**.

### `DELETE /v1/agents/{keyId}`

Revoke a key. `204`. It stops working on its next request.

## Ask Jade

All **People**.

### `GET /v1/ai`

The workspace's AI settings: `{ provider, model, hasKey, baseUrl }`. The owner also gets `keyHint` (the key's last four characters). The key itself is never returned.

### `PUT /v1/ai`

**Owner.** `{ "provider": "anthropic" | "openai" | "google" | "openrouter" | "custom", "model": "…", "apiKey": "…", "baseUrl": "…" }`. `baseUrl` only for `custom`. Leave out `apiKey` to change only the model.

### `DELETE /v1/ai/key`

**Owner.** Remove the saved key.

### `POST /v1/ai/test`

**Owner.** Test connection. Empty body: test what is saved. Or send a config to test it without saving. Answers `{ "ok": true, "model": "…" }` or `{ "ok": false, "error": "<plain words>" }`.

### `POST /v1/chat`

Send one message; the reply streams back as Server-Sent Events (the AI SDK UI message stream). The server keeps the history.

```json
{ "message": { "role": "user", "parts": [{ "type": "text", "text": "What's late in Lumen?" }] } }
```

`409 no_ai_key` until the owner adds a key.

### `POST /v1/chat/confirm`

Press Confirm on a gated change: `{ "confirmKey": "…" }`. Valid for 10 minutes, once.

### `GET /v1/chat/history`

Your messages, oldest first.

### `DELETE /v1/chat/history`

Clear your chat.

## Webhooks

All **Owner**. See [Webhooks](/docs/webhooks) for events, payloads and signatures.

### `GET /v1/webhooks`

Your webhooks, each with its latest delivery. Never the secret.

### `POST /v1/webhooks`

```json
{ "url": "https://hooks.example.com/jade", "events": ["task.completed"], "header": { "name": "Authorization", "value": "Bearer <your receiver's token>" } }
```

Answers `201 { webhook, secret }`. The `whsec_…` secret is shown once. `header` is optional.

### `PATCH /v1/webhooks/{id}`

Change `url`, `events`, `active` or `header` without making a new webhook; the signing secret stays. Send only what changes: leaving `header` out keeps it, `null` removes it. `active: false` cancels deliveries still queued.

### `DELETE /v1/webhooks/{id}`

Delete it, with its queue and log.

### `POST /v1/webhooks/{id}/rotate`

A new secret, shown once. The old one stops working at once.

### `POST /v1/webhooks/{id}/test`

Send one signed `webhook.test` delivery now. Answers `{ delivery }` with its status code and latency. A webhook that is off answers `409` with `code: "disabled"`: turn it on first.

### `GET /v1/webhooks/{id}/deliveries`

The newest 50 deliveries: event, status (`pending`, `delivered`, `failed`), attempts, status code, latency, error class and times. Never a response body.

## Setup, sign-in and health

### `GET /v1/setup`

`{ "needed": true, "tokenRequired": true }` until the owner exists.

### `POST /v1/setup`

Create the owner (first run only): `{ name, email, password, workspaceName?, token }`. In production `token` is the one-time setup code. Browser only.

### `POST /v1/auth/login`

`{ "email": "…", "password": "…" }`. `204` and the session cookie; `401 invalid_credentials`; `429 too_many_attempts`.

### `GET /v1/auth/config`

No auth. `{ "hosted": true, "methods": { "password": true, "email": true, "google": true } }`: whether anyone may sign up here, and which sign-in methods this server offers.

### `POST /v1/auth/email/start`

`{ "email": "sam@example.com" }`. Always `204` for a well-formed address, account or not, so the answer never says who has one. A hosted server emails a six-digit code that works for 10 minutes; a self-hosted server does the same for addresses with an account (or with an invite token passed as `invite`) and sends anyone else a short "no account here" note. One code a minute and five an hour per address, 20 an hour per client address (`429` with `Retry-After`). `503 email_not_configured` when the server has no email sender. Browser only. See [Accounts](/docs/accounts).

### `POST /v1/auth/email/verify`

`{ "email": "…", "code": "123456", "invite": "…" }` (`invite` optional). Starts a new session and answers `{ "created": false, "invite": null, "next": "/today" }`. The code works only in the browser that asked for it: `/email/start` sets a short-lived `jade_code` cookie, and without it the answer is `401 no_code_here`. Five wrong tries end a code. `401` with `invalid_code` (and `triesLeft`), `code_expired` or, on a self-hosted server, `no_account`. On a hosted server a new address gets an account and a workspace of its own (`created: true`, `next: "/onboarding"`); `429 signup_limit` after 10 new workspaces from one client address in a day.

### `GET /v1/auth/google/start`

Redirects to Google (PKCE, `state`, `nonce`). Optional `invite` and `hint`. Only when Google is configured.

### `GET /v1/auth/google/callback`

Google's redirect back. Checks the id_token (signature, issuer, audience, expiry, nonce, verified email), signs in, and redirects to `/today`, `/onboarding` or the invite page. Errors redirect to `/signin?error=…`.

### `POST /v1/auth/logout`

End this session only. `204`.

### `POST /v1/auth/logout-all`

**People.** Sign out everywhere: every session you have, on every device. `204`.

### `GET /v1/auth/me`

`{ user, workspace, role, workspaces, signIn, hosted }` for the signed-in person. `workspace` and `role` are `null` if you belong to no workspace; `workspaces` lists every one you belong to as `{ id, name, role }`.

### `PATCH /v1/auth/me`

**People.** `{ "name": "Sam Rivera" }`: your own name.

### `POST /v1/auth/workspace`

**People.** `{ "workspaceId": "…" }`: switch this session to another workspace you belong to (`404` otherwise). Every request after this works there.

### `GET /healthz`

`{ "db": "ok", "version": "…" }`, or `503` when the database is down. No auth. At `https://jade.example.com/api/healthz`.

## Workspaces, members and invites

All **People**. Everything here is about the session's current workspace. Signed in but in no workspace, these answer `403 no_workspace` (except creating one).

### `POST /v1/workspaces`

Hosted servers only (`403 not_hosted` otherwise). `{ "name": "Lumen" }` (optional): a new workspace you own, with an empty Inbox. The session switches to it. `201`.

### `GET /v1/workspaces/current`

`{ id, name, createdAt, role, seats, owners, hosted }`. `seats` is `{ owners, members, viewers, billable }`: owners and members count, viewers are free.

### `PATCH /v1/workspaces/current`

**Owner.** `{ "name": "Orbit team" }`.

### `GET /v1/workspaces/current/members`

`{ members: [{ userId, name, email, role, joinedAt, you }], seats }`. Anyone in the workspace may look.

### `PATCH /v1/workspaces/current/members/{userId}`

**Owner.** `{ "role": "owner" | "member" | "viewer" }`. The last owner can't be demoted (`409`, code `last_owner`).

### `DELETE /v1/workspaces/current/members/{userId}`

**Owner.** Remove someone. They lose access on their next request (open tabs reload at once), their agent keys in this workspace are revoked, and the invites they sent are withdrawn. Not the last owner (`409 last_owner`).

### `POST /v1/workspaces/current/leave`

Leave the current workspace. Your session moves to another workspace of yours, or to none. `409 last_owner` if you are its only owner.

### `GET /v1/workspaces/current/invites`

**Owner.** Pending invites: `{ invites: [{ id, email, role, invitedBy, createdAt, expiresAt, state }] }`, `state` being `open` or `expired`. Never the link.

### `POST /v1/workspaces/current/invites`

**Owner.** `{ "email": "lee@example.com", "role": "member" }` (`member` or `viewer`). Emails a link that works once, for 7 days. Inviting an address with an open invite sends a fresh link (the old one stops working). `409 already_member`; `503 email_not_configured`; `429 invite_limit` past the daily caps (see Limits). The email's subject is always "You're invited to a workspace on Jade".

### `POST /v1/workspaces/current/invites/{id}/resend`

**Owner.** A new link and seven more days. Counts against the daily invite caps.

### `DELETE /v1/workspaces/current/invites/{id}`

**Owner.** Revoke: the link stops working. `204`.

### `GET /v1/invites/{token}`

No auth: the link's token is the key. `{ email, role, workspace: { name }, inviter, expiresAt }`; `404` for an unknown link; `410` with `invite_used`, `invite_revoked` or `invite_expired`.

### `POST /v1/invites/{token}/accept`

Signed in as the invited address: join, and switch to that workspace. `403 wrong_account` for any other address.

## Connect agents

What `npx jadectl connect` uses: a device sign-in, so no key is ever copied by hand. See [Connect your agents](/docs/agents).

### `POST /v1/connect/start`

No auth. `{ "client_name": "jadectl", "hostname": "sams-mbp", "tools": ["claude-code", "codex", "cursor"] }` → `{ "device_code", "user_code": "BCDF-GHJK", "verification_url", "expires_in": 600, "interval": 3 }`. Keep `device_code` secret. Ten per address per hour.

### `POST /v1/connect/poll`

No auth. `{ "device_code": "…" }`, every `interval` seconds. `400` with `authorization_pending`, `slow_down`, `access_denied` or `expired_token` until it settles. Once approved: `{ "keys": [{ "tool", "name", "key" }], "skipped", "workspace", "server" }`, on exactly one poll; the server then forgets the keys.

### `GET /v1/connect/request`

**People.** `?code=BCDF-GHJK`: the open request (the hostname the computer reported, tools, and `sameNetwork`: whether you are on the network the command was started from) and your workspaces, each with the projects you can give, whether you may approve there and, on Free, `keysLeft`. `404` for an unknown, used or expired code.

### `POST /v1/connect/approve`

**People** (owners and members; viewers get `403`). `{ "code", "workspaceId", "allProjects": true }` or `"projectIds": […]`, and optional `scopes`. When `sameNetwork` is `false`, also send `confirmCode`: the code as typed from the terminal (`400` with `issues: ["confirmCode"]` if it's missing or wrong). Makes one key per tool, named "Claude Code on sams-mbp" and so on, as you. On Free, the keys that fit are made and the rest come back in `skipped`; with no room at all, `402 plan_limit`. The keys themselves are never in this answer.

### `POST /v1/connect/deny`

**People.** `{ "code" }`. `204`; the CLI's next poll gets `access_denied`.

## Request access

### `POST /v1/waitlist`

The landing page's form: `{ "email": "…", "note": "…" }`. Only from the web app's own origin; `202`.

### `GET /v1/waitlist`

**Server admin.** The requests, newest first. Only the person who ran first-run setup (the server admin); everyone else gets `403`.

### `DELETE /v1/waitlist/{id}`

**Server admin.** Remove one.

## Billing (hosted)

Hosted servers only; a self-hosted server answers `404 not_hosted` (and `GET /v1/billing` answers `{ "hosted": false }`). All **People**, about the session's current workspace. Payments go through Razorpay. Amounts are in the currency's smallest unit (paise for INR: `79900` is ₹799). See [Plans and billing](/docs/billing).

### `GET /v1/billing`

The plan and state, for anyone in the workspace: `{ state, plan, founderPrice, free, overFreeLimits, over, youAreReadOnly, subscriptionStatus, currentPeriodEnd, cancelAtPeriodEnd, pastDueSince, graceEndsAt, downgradedAt, downgradeReason, seats, seatsBilled, amount, seatSyncPending, seatSyncError, memberInvitesOpen, prices, founder, canManage, paymentLink, canResume, configured }`. `state` is `free`, `active`, `past_due` or `exempt`; `plan` is `pro` or `team` while paid. `free` is `{ limits, usage, limitsApply }` (3 projects, 2 keys, 1 person, 7 days of history). `overFreeLimits` is true on Free with more than it allows (after a paid plan ended): then creating more is refused and only owners write (`youAreReadOnly` for everyone else). `amount` is `{ minor, currency }`, what Razorpay charges a month (the plan's amount × the seats). `prices` are the Razorpay plans' own amounts (`pro`, `team` per seat, `founderPro`, `founderTeam`), or null when Razorpay can't be asked. `founder` is `{ total: 10, left, yours }`. Razorpay ids never appear.

### `GET /v1/billing/pricing`

No auth: `{ total: 10, left, configured, prices }`, the plans' prices and the founder places left. The landing page shows them; with billing not set up, `prices` is null.

### `POST /v1/billing/checkout`

**Owner.** `{ "plan": "pro" | "team" }`. Creates a Razorpay subscription and answers `{ subscriptionId, keyId, shortUrl, founder, startAt, name, prefill }`: open Razorpay Checkout with `keyId` and `subscriptionId` (or send the browser to `shortUrl`). Team's quantity is the seat count, at least 2; Pro needs the workspace to be one person. With `"code"` (Pro only), a discount code: normal Pro (never the founder plan) starting in 30 days, with a ₹10 add-on charged when the customer authorises; it can be paid for 30 minutes. `409` with `already_subscribed`, `too_many_seats`, `exempt`, `discount_code` (with `reason`) or `razorpay_refused`; `429` after too many code attempts; `502 razorpay_error`; `503 billing_not_configured`.

### `POST /v1/billing/code/check`

**Owner.** `{ "code": "…" }`: is the discount code good here? `{ ok: true, code, label }` (for example "₹10 for the first month, then ₹999/month. Cancel any time.") or `{ ok: false, reason, message }` with `reason` one of `unknown`, `expired`, `used_up`, `off`, `not_eligible` (Team, a workspace with a plan or exempt, one that already used a code, or a person with a code checkout open in another workspace). Twenty checks an hour per person and 200 for everyone together, then `429`.

### `POST /v1/billing/verify`

**Owner.** `{ "razorpay_payment_id", "razorpay_subscription_id", "razorpay_signature" }` from Razorpay Checkout's handler. `400 bad_signature`; `404` for a subscription that isn't this workspace's. Answers the new `GET /v1/billing`.

### `POST /v1/billing/plan`

**Owner.** `{ "plan": "pro" | "team" }`: switch a live plan now (Razorpay prorates). `409 no_subscription`, `too_many_seats`, `promo_month` (a discount code's first month) or `razorpay_refused`.

### `POST /v1/billing/cancel`

**Owner.** Cancel. A charged plan runs to the end of its paid period, then the workspace is on Free (nothing is deleted); a plan never charged yet ends now.

### `POST /v1/billing/resume`

**Owner.** Resume a paused plan. `409 cannot_resume`: Razorpay can't undo a cancellation, so choose a plan again once it ends.

### `POST /v1/billing/notice/dismiss`

**Owner.** Clears the owners' billing notice (it also goes by itself after 30 days). Answers the new `GET /v1/billing`.

### `GET /v1/billing/invoices`

**Owner.** `{ invoices: [{ id, status, amountMinor, amountPaidMinor, currency, date, paidAt, periodStart, periodEnd, url }] }`, newest first; `url` is Razorpay's page for the invoice.

### `POST /v1/billing/webhook`

For Razorpay only. `X-Razorpay-Signature` (HMAC-SHA256 of the raw body) must verify, else `400 bad_signature`, the only 4xx it ever sends. No session, no Origin check, no rate limit. A repeated `x-razorpay-event-id` is a no-op. Events for subscriptions that aren't Jade's get `200` and change nothing. `500` when Razorpay can't be reached to check one of Jade's subscriptions (Razorpay sends it again).

### `GET /v1/admin/workspaces`

**Server admin.** Every workspace: `{ workspaces: [{ id, name, createdAt, owners, seats, state, plan, exempt, refundDueAt, founderOverflowAt }] }`, newest first. `refundDueAt`: a charged duplicate plan was cancelled and needs a refund; `founderOverflowAt`: charged the founder price after all 10 places were taken (kept, it paid). `attention` lists every workspace that needs the admin, however old: `{ id, name, owners, refundDueAt, founderOverflowAt, pendingCancels, manualCancels, planMove }`, where `manualCancels` are duplicate subscriptions to cancel by hand in Razorpay, and `planMove` is `{ subscriptionId, status, plan }` when a discount code's subscription still has to move to its full-price plan (`pending`: Jade keeps trying; `manual`: do it by hand in Razorpay). Everyone else gets `403`.

### `PATCH /v1/admin/workspaces/{id}`

**Server admin.** `{ "exempt": true }` or `false`, and/or `{ "refunded": true }` to clear a refund due. An exempt workspace has no limits; unmarking puts its own plan back in force. The server admin's own workspaces stay exempt (`409 admin_workspace`).

### `GET /v1/admin/codes`

**Server admin.** The discount codes, newest first: `{ available, codes: [{ code, maxUses, uses, held, expiresAt, active, state, createdAt }] }`. `uses` counts subscriptions charged on the code, `held` checkouts waiting with it; `state` is `on`, `off`, `expired` or `used_up`. `available` is false while billing isn't set up.

### `POST /v1/admin/codes`

**Server admin.** `{ "code": "friends-2027", "maxUses": 50, "expiresAt": "2027-01-31T23:59:59Z" }` (only `code` is needed; 8–32 letters, digits or dashes, any case). `201`; `409 code_taken`.

### `PATCH /v1/admin/codes/{code}`

**Server admin.** `{ "active": false }` switches a code off (new checkouts get `off`), `true` back on. Codes are never deleted.

## MCP

### `POST /mcp`

The [MCP server](/docs/mcp), for agent keys. Also at `/api/mcp`.

### `GET /mcp/server-card`

**No sign-in.** The MCP server's [Server Card](https://modelcontextprotocol.io/seps/2127-mcp-server-cards) (`application/mcp-server-card+json`): its name, the streamable HTTP address and the `Authorization` header it needs, for clients and registries that discover servers before they have a key. No tools are listed; an agent gets them with `tools/list`. The site's `/.well-known/ai-catalog.json` points at it. Cached for an hour, with an `ETag`.

## Live updates in the browser

The web app also opens a WebSocket at `/ws` for live changes. It is for signed-in people in the browser only (session cookie, same origin) and isn't part of the public API: use `/v1/changes` or [webhooks](/docs/webhooks).
