# Connect your agents

Give a coding agent a key, and it can read your tasks, take the next one, note what it did and tick it off, in the same list you work from. Claude Code, Cursor, Codex and any other MCP client connect the same way.

## Fastest: npx jadectl connect

On the machine where your agents run:

```bash
npx jadectl connect
```

jadectl is open source (MIT): [GitHub](https://github.com/YashvanthSankar/jadectl) · [npm](https://www.npmjs.com/package/jadectl).

It finds Claude Code, Codex and Cursor, shows a code like `BCDF-GHJK` and opens Jade in your browser. Check the code matches what the terminal shows (if the request came from a different network than your browser's, Jade warns you and asks you to type the code instead), pick the projects (the default is **All projects, including future ones**, with **Read and write**) and press **Approve**. That is the only step that needs you, once per machine.

Jade then makes one agent key per tool, named after the machine ("Claude Code on sams-mbp", "Codex on sams-mbp", …), and `jadectl` sets each tool up:

| Tool | What jadectl does |
| --- | --- |
| Claude Code | `claude mcp add --transport http jade https://jade.example.com/mcp --header "Authorization: Bearer …" --scope user`. If a `jade` server is already there it asks first; `--yes` replaces it. |
| Codex | Adds or replaces `[mcp_servers.jade]` in `~/.codex/config.toml` (the format is under [Connect Codex](#connect-codex)). A backup is saved next to it first. |
| Cursor | Adds or replaces `mcpServers.jade` in `~/.cursor/mcp.json`. A backup is saved next to it first. |

Keys are never printed and never shown in the browser. They go into those configs and into `~/.config/jadectl/credentials.json` (readable only by you), which the [agent commands](/docs/agent-guide) use. The new keys appear on the **Agents** page like any other; edit or revoke them there.

Running it again when every tool already has a working key prints "Already connected" and does nothing else: no browser, no question. A tool you install later needs one more approval.

| Option | |
| --- | --- |
| `--server <url>` | Your Jade server. Default `https://jade.yup.fyi`. Self-hosting? Pass your own address. |
| `--tools claude-code,codex,cursor` | Which tools to connect. Default: the ones installed on this machine. |
| `--yes` | Replace an existing `jade` server in Claude Code without asking. |
| `--no-browser` | Print the link instead of opening the browser. |

On Free (2 agent keys), the keys that fit are made and the page and terminal say which tool was skipped. The code lasts 10 minutes and works once; if the terminal is closed before it collects the keys, they are revoked a few minutes later. Approving needs an owner or member who can make keys, the same rule as below.

Then say "take the next Jade task" in a repo, or let the agent use [jadectl](/docs/agent-guide) from its shell.

## How it works

1. You create an **agent key** in **Settings → Agents & keys**, limited to some projects.
2. You add Jade to the agent as an MCP server, with the key.
3. You put a short note in the repo's `CLAUDE.md` or `AGENTS.md` telling the agent to work from Jade.
4. The agent calls `next_task`, claims the task, works, adds notes, and completes it or hands it back.

You see it happen live in [mission control](/docs/mission-control): which agent is on which task, in which repo and branch, what it is doing right now, and for how long. You can pause it, answer its questions, take the task back or hand it to another agent. Every change it makes is logged under its key and can be undone, one change at a time or the whole run at once.

## Create a key

Open **Settings → Agents & keys** (⌘K → "Connect an agent") and fill in **New agent key**:

- **Name**: who uses it, so you can tell agents apart. Use the agent and the repo: `Claude · orbit-app`. In quick-add, `@claude` then finds it.
- **Projects**: what this key can see and change. Either **Chosen projects** (tick what the repo's work belongs to), or **All projects**: every project you can see, including ones you make later.
- **Access**: **Read and write** (it can take and finish tasks) or **Read only** (it can look, not touch).

Press **Create key**. The key is shown **once**:

```text
jade_live_k7m2q9x4c8v3b6n1_Q2xhdWRlIGlzIGEgZ29vZCBhZ2VudC4gU3RvcmUgbWUu
```

Copy it now. Jade keeps only a fingerprint of it, so it can't show it again. If you lose it, revoke it and make a new one.

Keys made before Jade was renamed start with the old `stw_live_` prefix. They keep working; there's nothing to change.

Next to the key the page shows the exact command to connect Claude Code, and a `curl` example to check it works. The example names a project the key can reach by its key, such as `"projectKey": "ORB"`.

### What a key can do

| | Read only | Read and write |
| --- | --- | --- |
| List projects and tasks, read a task | Yes | Yes |
| Get its next task | Yes | Yes |
| Create, change, complete tasks | No | Yes |
| Claim and release tasks | No | Yes |
| Create or change projects | No | No |
| Assign tasks to people or other agents | No | No |
| Undo its own changes | No | Yes |
| Undo anyone else's changes | No | No |

In API terms these are the scopes `tasks:read` and `tasks:write`.

A key for **All projects** follows you: a project you create (or are added to) later is visible to it on its next request, and a project you lose access to drops out. It includes your Inbox. Its row says `Can see: all your projects`. Pick it for an agent you trust across your work; pick **Chosen projects** to keep an agent to one repo's project.

A key never reaches more than the person who made it. If that person loses access to a project, so does the key; if they become a viewer, the key becomes read-only; if they leave the workspace, the key stops working. This is checked on every request.

Owners and members can create keys. Viewers can't.

### Edit a key

Gave a key too little, or too much? Press **Edit** on its row. The same form opens with the key's name, projects and access filled in. Change what you need and press **Save changes**.

- The key itself doesn't change, so there's nothing to paste again. The agent gets the new access on its **next request**.
- You can switch a key between **Chosen projects** and **All projects** here too.
- You can only add projects you can see. Owners can edit any key; members their own.
- Every edit is recorded: who changed which key's name, projects or access, and when (never the key itself). Press **History** on the key's row to see it, newest first, with when the key was made and, for a revoked key, when it was revoked. Projects you can't see are counted, not named.

If an agent tells you the project it needs isn't listed, this is the fix: create the project, or add it to the agent's key here.

### Revoke a key

In Settings → Agents & keys, press **Revoke** on the key's row and confirm. The next request with that key gets `401 unauthorized`. Owners can revoke any key; members their own.

Each row also shows what the key **can see** right now (`Can see: ORB, LUM`, after its creator's access is applied, or `Can see: all your projects`), its access and scopes, when it was last used, and its latest changes.

## Connect Claude Code

Run this in the repo, with your key:

```bash
claude mcp add --transport http jade https://jade.example.com/mcp \
  --header "Authorization: Bearer jade_live_…"
```

Check it with `claude mcp list`, or `/mcp` inside a session. You should see `jade` with its tools.

By default Claude Code saves the server for this repo only, in your own settings. Don't add `--scope project`: that writes the key into `.mcp.json`, which is committed with the repo.

> [!TIP]
> Settings → Agents & keys shows the same command with `https://jade.example.com/api/mcp`. Both addresses work.

## Connect Cursor

> [!NOTE]
> Community-tested: these settings follow Cursor's MCP docs but aren't part of Jade's own test runs. If your version differs, the [generic settings](#any-other-mcp-client) below are what matters.

Add Jade to `~/.cursor/mcp.json` (all projects) or `.cursor/mcp.json` in the repo (keep that file out of git):

```json
{
  "mcpServers": {
    "jade": {
      "url": "https://jade.example.com/mcp",
      "headers": { "Authorization": "Bearer jade_live_…" }
    }
  }
}
```

Then check **Settings → MCP**: `jade` should be listed with its tools.

## Connect Codex

> [!NOTE]
> Community-tested: these settings follow Codex's MCP docs but aren't part of Jade's own test runs.

`npx jadectl connect` writes this to `~/.codex/config.toml` for you:

```toml
[mcp_servers.jade]
url = "https://jade.example.com/mcp"
http_headers = { "Authorization" = "Bearer jade_live_…" }
```

Or keep the key out of the file and read it from an environment variable:

```toml
[mcp_servers.jade]
url = "https://jade.example.com/mcp"
bearer_token_env_var = "JADE_KEY"
```

and in your shell:

```bash
export JADE_KEY="jade_live_…"
```

## Any other MCP client

Jade speaks MCP over **streamable HTTP**:

| | |
| --- | --- |
| URL | `https://jade.example.com/mcp` |
| Method | `POST` (JSON responses; there are no long-lived sessions) |
| Header | `Authorization: Bearer jade_live_…` |

A client that only runs local (stdio) servers can reach it through `mcp-remote` (community-tested, not part of Jade's own test runs):

```json
{
  "mcpServers": {
    "jade": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://jade.example.com/mcp", "--header", "Authorization:${JADE_AUTH}"],
      "env": { "JADE_AUTH": "Bearer jade_live_…" }
    }
  }
}
```

No MCP at all? Everything is also in the [REST API](/docs/api):

```bash
curl https://jade.example.com/api/v1/agents/me/next \
  -H "Authorization: Bearer $JADE_KEY"
```

## Tell the agent to use it

Paste this into the repo's `CLAUDE.md` (Claude Code) or `AGENTS.md` (Codex, Cursor and others). It is the same text Settings → Agents & keys offers. It has no key in it, so it is safe to commit.

```markdown
## Jade

This repo's tasks and project memory live in Jade (MCP server `jade`). Work from it when you're asked to work on Jade tasks, or when you have no other instruction.

- Call `next_task`. Before you start on the task it gives you, call `claim_task` with its ref (and your repo and branch). Claim only what you'll work on now.
- If the claim fails with `claimed`, another agent has it: call `next_task` again.
- Read the project memory and the last checkpoint that come with the task: follow the rules, and continue from "Next" without redoing "Done".
- As you work, say what you're doing with `report_progress` and add notes worth keeping with `add_note_to_task`. Call `checkpoint` (done, next) after each meaningful step, and as soon as you sense a limit, compaction or the end of the session.
- If you need a person's decision, call `ask_human`; the answer comes back on `get_task`.
- If any call answers `paused: stop work on …`, stop work on that task at once and make no more changes to it. Call `get_task` later to check; continue only when it no longer says paused.
- When you learn something the next agent would need (a gotcha, where something is, a decision and why), save it with `remember`. Never write keys, tokens or passwords into Jade.
- When it's done, add a note with the PR link, then call `complete_task`. If you get stuck, call `checkpoint`, then `release_task` with a note saying why.
- Before the session ends, complete or release every task you claimed.
- Put follow-up work in new tasks with `create_task` instead of doing it unasked.
```

Then say "work on the next Jade task", or just start a session with no other instruction.

## Give an agent work

Agents take tasks two ways:

- **You assign it.** In the task drawer, pick the agent as the assignee. Or in quick-add: `orb: fix the login redirect @claude`. `next_task` gives the agent its assigned tasks first.
- **It takes free work.** With `next_task` and `includeUnassigned: true`, an agent with nothing assigned gets a to-do task nobody holds, in its projects.

A task has one assignee at a time. A task held by a person is never offered to an agent, and an agent can't take it.

## The claim workflow

```text
next_task  →  claim_task  →  work + report_progress + checkpoint (+ ask_human)  →  complete_task
                                                                              ↘  release_task (with a note)
```

| Step | What happens in Jade |
| --- | --- |
| `next_task` | Returns one task: the agent's own in-progress one first, then its assigned ones by priority, due date and list order. Never a blocked one. It comes with the project's [memory](/docs/memory) and, if someone worked on it before, the last [checkpoint](/docs/checkpoints). |
| `claim_task` | The task becomes assigned to the key and **In progress**, and the agent's run starts in [mission control](/docs/mission-control). Others see "Claude is working". The claim lasts the workspace's lease (2 hours by default); every call about the task renews it. |
| `report_progress` | One line on what it is doing now, shown live in mission control: "Running the auth tests". |
| `ask_human` | A question pinned on top of mission control with a reply box. The answer comes back on the agent's next `get_task`. |
| `add_note_to_task` | A note goes on the task's timeline in the drawer, with the key's name and the time: **Claude · orbit-app** "Fixed the redirect; PR #482." The description is never changed. |
| `checkpoint` | Done, next, files: where the agent is, so any agent can [resume](/docs/checkpoints). |
| `remember` | Something the next agent needs goes into the project's [memory](/docs/memory). |
| `complete_task` | The task is **Done**. It shows in Today's "Done today". |
| `release_task` | Unassigned and back to **To do**, with the note on its timeline, for a person or another agent to pick up. |

If a claim fails, the conflict code says why:

| Code | Meaning | What the agent should do |
| --- | --- | --- |
| `claimed` | Another agent holds it. | Call `next_task` again. |
| `assigned_to_person` | A person is assigned. | Leave it alone. |
| `closed` | It is done or cancelled. | Call `next_task` again. |
| `in_trash` | It was deleted. | Call `next_task` again. |
| `not_claimed` | (release) This key doesn't hold it. | Nothing to release. |
| `paused` | A person paused this agent's run on the task. | Stop work on it and call `get_task` later. |

A claim held by a key that was revoked, or that lost the project, no longer counts: the task is free to claim. Neither does a claim whose lease ran out: an agent that crashed or went quiet never leaves a task stuck.

## Limits

- **120 requests a minute** per key, MCP and REST together. Over that: `429 rate_limited` with a `Retry-After` header.
- A request body can be up to 1 MB.

## Next

- Claude Code: the [Claude Code plugin](/docs/claude-code-plugin) briefs every session and saves checkpoints for you.
- Agents on the command line: [jadectl for agents](/docs/agent-guide).
- The tools in detail: [MCP tool reference](/docs/mcp).
- Written for the agent itself: [Agent quickstart](/docs/agent-quickstart).
- If an agent sees too little: [FAQ](/docs/faq#my-agent-only-sees-one-project).
- Running several agents at once: the guide [Run several Claude Code agents without collisions](/guides/run-multiple-claude-code-agents).
