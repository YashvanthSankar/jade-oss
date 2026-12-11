# Run several Claude Code agents without collisions

Running two or three Claude Code sessions at once is normal now: one per repo, or two in the same repo on different branches. Things go wrong when two of them pick up the same piece of work. This guide explains why that happens and how to set things up so each task has exactly one agent at a time, across every repo you work in.

## What goes wrong

Most collisions come from three gaps:

- **Two agents read the same list.** A TODO file, an issue list or a project board says what needs doing, but not who is doing it right now. Two sessions read it, both pick the top item, and you end up with two branches fixing the same bug, or two agents editing the same file.
- **A task stays "in progress" after its agent is gone.** The session hit its limit, the laptop slept, or the process crashed. The task still looks taken, so nobody picks it up, and it sits there until you notice.
- **You lose track of which terminal is doing what.** With four sessions open, the only way to know what each one is working on is to read each terminal.

A status field alone doesn't fix this. "In progress" says something has started; it doesn't say who holds the task, or for how long.

## The fix: claim a task before starting, with a lease

In Jade, an agent **claims** a task before it starts. A claim does three things at once:

1. The task becomes assigned to that agent's key and **In progress**.
2. No other agent is offered it. `next_task` never hands out a task with a live claim, and `claim_task` on it fails with the conflict code `claimed`.
3. A **lease** starts. Every call the agent makes about the task renews it. If the agent makes no call about the task for the whole lease, the claim **expires**: the task goes back to **To do**, unassigned, with a line on its timeline saying so, and the next agent can take it.

The lease is 2 hours by default. The workspace owner can set it anywhere from 15 minutes to 1 day in **Settings → Agents → Claim lease**. A paused task's lease doesn't run out, and a claim held by a key that was revoked, or that lost access to the project, no longer counts.

The result: one agent per task, and no task stuck behind an agent that went away.

> [!NOTE]
> Claims stop two agents from taking the **same task**. They don't stop two different tasks from touching the same file. For that, keep each agent on its own branch, or its own git worktree, as you would with two people.

## Set it up

You need a Jade workspace (hosted, or [self-hosted](/docs/self-hosting)) and Claude Code.

**1. One project per repo, or per area of work.** For example Orbit (`ORB`) for the `orbit-app` repo and Lumen (`LUM`) for `lumen-api`. Add tasks in plain words: `orb: fix the login redirect loop high`.

**2. Connect the agents.** The fastest way, on the machine where they run:

```bash
npx jadectl connect
```

[jadectl](/docs/agents#fastest-npx-jadectl-connect) finds Claude Code, Codex and Cursor, opens Jade in your browser to approve once, and gives each tool its own key, named after the machine. To connect one tool by hand instead, follow the next two steps.

**2a. One agent key per agent.** In **Settings → Agents & keys**, create a key named after the agent and the repo, such as `Claude · orbit-app`. Give it the projects it should work on (**Chosen projects**) and **Read and write**. The key is shown once; Jade keeps only a fingerprint of it.

**2b. Connect Claude Code** in the repo:

```bash
claude mcp add --transport http jade https://jade.example.com/mcp \
  --header "Authorization: Bearer jade_live_…"
```

Don't add `--scope project`: that writes the key into `.mcp.json`, which is committed with the repo.

**3. Tell the agent how to work.** Paste the [agent snippet](/docs/agents#tell-the-agent-to-use-it) into the repo's `CLAUDE.md` (or `AGENTS.md` for Codex and Cursor). The lines that matter here:

```markdown
- Call `next_task`. Before you start on the task it gives you, call `claim_task` with its ref (and your repo and branch). Claim only what you'll work on now.
- If the claim fails with `claimed`, another agent has it: call `next_task` again.
- Before the session ends, complete or release every task you claimed.
```

**4. Start the sessions.** Say "work on the next Jade task" in each one.

## What each agent does

The loop is the same for every agent:

```text
next_task  →  claim_task  →  work + report_progress + checkpoint  →  complete_task
                                                                 ↘  release_task (with a note)
```

`claim_task` takes the ref and, optionally, where the agent works:

```json
→ claim_task { "ref": "ORB-12", "client": "Claude Code", "repo": "orbit-app", "branch": "fix/login-redirect" }
```

If a second agent tries the same task while the first holds it, its claim fails with `claimed`, and the snippet tells it to call `next_task` again, which offers something else. The other conflict codes are just as plain: `assigned_to_person` (a person has it; leave it alone), `closed`, `in_trash` and `paused`.

When the work is done, the agent adds a note with the pull request link and calls `complete_task`. If it gets stuck, it saves a [checkpoint](/docs/checkpoints) and calls `release_task` with a note saying why, and the task goes back to the queue for the next agent or a person.

## Several agents in one repo

Two agents can work from the same project without trouble, as long as each has its own branch or worktree:

- **Give each its own key**, such as `Claude · orbit-app` and `Codex · orbit-app`, so you can tell them apart and revoke one without the other.
- **Assign work when it matters who does it.** In quick-add, `orb: fix the login redirect @claude` assigns the task to that agent; `next_task` gives an agent its assigned tasks first.
- **Let them take free work otherwise.** With `includeUnassigned: true`, `next_task` offers a to-do task nobody holds. Two agents asking at the same moment can't both claim it: one gets the task, the other gets `claimed` and asks again.

## When an agent goes quiet or loops

You don't have to watch terminals to notice trouble. In Jade's [mission control](/docs/mission-control), each agent's run shows its state:

- **Quiet**: no call for 15 minutes. Nothing is released yet; the claim holds until its lease runs out.
- **Expired**: the lease ran out and the task went back to the queue.
- **Looping**: the same write with identical arguments 5 or more times in 10 minutes, or the same task claimed a third time within an hour. Nothing is stopped; you decide whether to pause it or take the task back.

## Without MCP

Agents that live in a terminal can use the same loop through [jadectl](/docs/agent-guide): `jadectl next` claims the next task (preferring the project that matches the repo), and `jadectl progress`, `checkpoint`, `done` and `release` follow it. Every step is also in the [REST API](/docs/api#the-agent-workflow), for scripts:

```bash
curl https://jade.example.com/api/v1/agents/me/next \
  -H "Authorization: Bearer $JADE_KEY"

curl -X POST https://jade.example.com/api/v1/tasks/ORB-12/claim \
  -H "Authorization: Bearer $JADE_KEY" \
  -H "content-type: application/json" \
  -d '{"repo":"orbit-app","branch":"fix/login-redirect"}'
```

Each key can make 120 requests a minute, MCP and REST together.

## In short

- Put the work in one queue that every agent reads.
- Make agents claim before they start. A live claim is never offered to anyone else.
- Give claims a lease, so a crashed or finished session never leaves a task stuck.
- Keep agents on separate branches or worktrees, so different tasks don't edit the same files at once.

Next: [Connect your agents](/docs/agents) has every setting, and [Claims](/product/claims) shows the lease at work.
