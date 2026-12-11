# Mission control

Mission control shows what every agent is doing right now, across all your projects and repos, without reading a terminal. Open it from **Mission control** in the sidebar, or click the agent card at the bottom of the sidebar.

## What you see

Each agent on a task is one row:

| Part | What it shows |
| --- | --- |
| Agent | The key's name, such as **Claude · orbit-app**. |
| Where | The client, repo and branch: `Claude Code · orbit-app @ fix/login-redirect`. The agent says this itself on `claim_task` or `report_progress`; the client defaults to what its MCP client reported when it connected. |
| Task | The ref and title. Click it to open the task. |
| State | **Working**, **Waiting on you**, **Paused**, **Quiet**, **Looping**, or (after it ended) **Expired** and the other outcomes. |
| Time | How long since the claim. |
| Last progress | The agent's latest `report_progress` line, such as "Running the auth tests". |
| Footer | When the agent last made a call, and how long its claim has left. |

Runs **waiting on you** are pinned on top, with the question and a reply box. Below the live rows: the runs that ended in the last day, and the last 7 days per agent.

It is live: a claim, a progress line, a question or a pause shows up within a second, over the same connection as the rest of the app.

### States

| State | Means |
| --- | --- |
| Working | The agent holds the task and made a call in the last 15 minutes. |
| Waiting on you | It asked you something with `ask_human`. |
| Paused | You (or someone) paused it. |
| Quiet | No call from the agent for 15 minutes. Nothing is released for that: the claim still holds until its lease runs out. |
| Looping | Jade spotted a loop (see [Loops](#loops)). |
| Expired | Its claim lease ran out and the task went back to the queue. |

A run starts when an agent claims a task and ends when the task is completed, released, cancelled, deleted, given to someone else, taken back, handed off, when its claim expires, or when its key is revoked.

## Answer a question

When an agent calls `ask_human`, the run turns **Waiting on you** and moves to the top. Type the answer and press **Send** (Enter; Shift+Enter for a new line). The answer:

- is saved on the task's timeline as your note (Undo works);
- reaches the agent on its next `get_task` or `resume_task` for that task, once.

**Undo** on "Answer sent" takes the answer back while the agent hasn't read it yet: the run waits on you again. Once the agent has read it, Undo is refused ("The agent has already read this answer"): send a correction instead.

The question also shows on the task, in the drawer, and in Ask Jade's "Today at a glance".

## Pause

**Pause** tells the agent to stop work on this one task. From then on, every call it makes about the task answers:

```text
paused: stop work on ORB-12 and wait; call get_task later to check
```

Jade can't stop a process on someone's computer or read a terminal. The pause works because the agent hears it at its next call and is told, in its instructions and in the [CLAUDE.md snippet](/docs/agents#tell-the-agent-to-use-it), to obey it. Its other tasks are not affected.

**Resume** lets its calls through again. While a run is paused, its claim lease doesn't run out.

## Take back

**Take back** ends the agent's run, assigns the task to you (to do), and adds a line to its timeline: "Taken back from Claude · orbit-app by Sam." One Undo puts it back.

## Hand off

**Hand off** gives the task to another agent that can work in its project. Jade writes a **handoff note** on the task, built from the run without any AI:

- who handed it, from which agent to which, and the run (claim time, client, repo, branch);
- the run's progress lines;
- the task's latest [checkpoint](/docs/checkpoints) (done, next);
- the [memory](/docs/memory) entries the run wrote;
- the question and its answer, if there was one;
- your own note, if you add one.

The next agent gets it with `next_task` or `resume_task`, inside the resume packet:

```text
Handoff note, just now:
> Handed off by Sam from Claude · orbit-app to Codex · orbit-app.
> Run: claimed 2026-12-10 09:40 UTC, 47m ago (Claude Code, repo orbit-app, branch fix/login-redirect).
> Progress, oldest first:
> - 09:52 Reproduced the redirect loop in callback.test.ts
> Last checkpoint (Claude · orbit-app, 2026-12-10 10:20 UTC):
> Done: Callback reads next from the signed state.
> Next: Open a PR and ask for review.
```

One Undo reverses the hand off.

## Undo a whole run

**Undo run** undoes everything that run changed in Jade, in one go: the claim, status changes, edits, new tasks, notes, checkpoints and memory entries. It runs Jade's normal [undo](/docs/undo), newest change first.

If someone changed one of those things since, nothing is undone and Jade says what changed. Choose **Keep current** or **Restore anyway**.

Undo run never touches code, commits or pull requests: only what is in Jade.

## Claim leases

A claim doesn't last forever. Each claim has a **lease**: 2 hours by default. Any call the agent makes about the task renews it. If the agent makes none for the whole lease (it crashed, its session ended, it was closed), the claim **expires**:

- the run ends as **Expired**;
- the task goes back to **To do**, unassigned, so `next_task` offers it to the next agent;
- its timeline says: "Claim by Claude · orbit-app expired after 2h with no activity. Back in the queue."

A person can undo an expiry; the agent whose claim expired can't. Every agent-held task that is in progress has a lease: if a change (an Undo of a take back, say) gives a task back to an agent in progress, its run starts again with a fresh lease, and a task an agent holds in progress with no run at all is released once neither the task nor the agent's key has been active for the lease (an agent still making requests gets a run with a fresh lease instead).

A claim that lapsed can be taken by another agent even before Jade frees it (it checks every minute). A live claim is never offered to anyone else.

The workspace owner sets the lease in **Settings → Agents → Claim lease**: from 15 minutes to 1 day. A claim held at the time picks up the new length at its agent's next call.

## Loops

Jade flags a run as **Looping**, with the reason, when:

- its agent makes the same write (a change or a claim) with identical arguments 5 or more times in 10 minutes; or
- it claims the same task a third time within an hour, releasing it each time.

Reads never count (an agent checking back with `get_task` is doing what it was told), and nothing counts while the run is paused or waiting on you. Nothing is stopped for it. The flag shows in mission control and in "Today at a glance"; look, then pause, take back, or press **Clear flag**. After you clear it, only fresh repeats flag it again.

## The last 7 days

Per agent, counted from its runs that started in the last 7 days on tasks you can see:

| Column | Counts |
| --- | --- |
| Runs | Claims. |
| Done | Runs that ended with the task done. |
| Claim to done | The median time from claim to done. |
| Handed off | Runs a person handed to another agent. |
| Expired | Claims whose lease ran out. |
| Reported usage | Only when agents report it on `complete_task` (tokens, cost). Jade never estimates it. |

## Who can do what

| | Owner | Member | Viewer |
| --- | --- | --- | --- |
| See runs (on tasks they can see) | Yes | Yes | Yes |
| Answer, pause, resume, take back, hand off, undo a run | Yes | Yes | No |
| Change the claim lease | Yes | No | No |

Agent keys can't use mission control. Runs follow task access: a run on a private project's task shows only to the people who can see that project.

## For developers

- REST: [`GET /v1/runs`](/docs/api#mission-control) and the actions under `/v1/runs/{id}/…`; a task's runs at `GET /v1/tasks/{idOrRef}/runs`.
- The change feed sends runs when you ask: `GET /v1/changes?include=runs`.
- Agents: [`report_progress`](/docs/mcp#report_progress), [`ask_human`](/docs/mcp#ask_human), and what [paused](/docs/mcp#paused) means.

What to watch and when to step in: the guide [How to supervise coding agents](/guides/supervise-coding-agents).
