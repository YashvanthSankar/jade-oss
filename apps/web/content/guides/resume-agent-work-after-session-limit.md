# Resume agent work after a session limit

A coding session can end in the middle of a task: it hits its usage limit, the conversation is compacted, the laptop closes, or you switch from Claude Code to Codex. The next session starts with none of what the last one knew, and either redoes the work or repeats a mistake that was already found. This guide shows how to make every session leave a usable handoff, and how the next one, in any tool, picks it up.

## What gets lost

When a session stops, three kinds of knowledge go with it:

- **What is done.** Which files changed, which tests pass, what was tried and ruled out.
- **What comes next.** The very next step, which the agent knew and you may not.
- **Why.** The decisions made along the way, which the next agent will otherwise question or reverse.

The code on disk keeps some of it. A half-finished branch doesn't say which half is finished.

## Checkpoints: a short "where I am"

In Jade, an agent saves a **checkpoint** on the task it holds: what is done, what comes next, the files involved, anything blocking, and decisions with their reasons.

```json
→ checkpoint {
    "ref": "ORB-12",
    "done": "Found the cause: auth/callback.ts trusts ?next. Wrote a failing test in callback.test.ts.",
    "next": "Read next from the signed state in auth/callback.ts, then make callback.test.ts pass.",
    "files": ["auth/callback.ts", "auth/callback.test.ts"],
    "decisions": ["Signed state carries next; the query string is ignored for redirects."]
  }
```

The rules are simple:

- **When:** after each meaningful step, before stopping, and as soon as the agent senses a limit, compaction or the end of the session coming.
- **The latest wins.** Older checkpoints stay on the task's timeline, and each one records the checkpoint it continues from.
- **Decisions are kept.** Each decision is offered to the project's [memory](/docs/memory), citing the task, unless a similar entry is already there.
- **No secrets.** Keys, tokens and passwords are refused, as everywhere in Jade.

Over REST it is `POST /v1/tasks/ORB-12/checkpoint` with the same fields. From a shell, with [jadectl](/docs/agent-guide): `jadectl checkpoint --done "…" --next "…" --files auth/callback.ts`.

## The resume packet

The next agent doesn't have to search for any of it. It gets a **resume packet**: one block of text with the task, its latest checkpoint, the latest notes, any handoff note and the project's memory pack. It ends with one instruction: `Continue from "Next". Do not redo what is under "Done".`

It arrives three ways:

- `next_task` returns it when the task it hands out has a checkpoint, or was handed to this agent by a person.
- `resume_task` returns it for any task, by ref: the call for "continue the work on ORB-12".
- `GET /v1/tasks/ORB-12/resume` returns it over REST, with the text in `prompt`.

## Across tools

Because the checkpoint lives in Jade, not in one tool's session, the handoff works between tools. A task Claude Code started can be finished by Codex, Cursor or a fresh Claude Code session: each connects to the same Jade with its own key and gets the same packet.

For a tool that isn't connected at all, open the task in Jade and press **Copy resume prompt**. It copies the packet as a paste-ready prompt, and asks that agent to end with "Done" and "Next" lines, so you can paste its progress back as a note.

## Make checkpoints a habit

An agent only checkpoints if it is told to, so tell it in the repo's instructions. In `CLAUDE.md` or `AGENTS.md`:

```markdown
## Jade checkpoints

- Call `checkpoint` on your Jade task (done, next, files) after each meaningful step, before you stop, and as soon as you sense a limit, compaction or the end of the session.
- When you continue a task someone else started (another tool, a fresh session), call `resume_task` with its ref first and continue from "Next" without redoing "Done".
- Never put keys, tokens or passwords in a checkpoint.
```

Claude Code can also run **hooks** at points in a session. The [checkpoints docs](/docs/checkpoints#claude-code-hooks-that-remind-it) have three you can commit to `.claude/settings.json`:

| Hook | When | What it does |
| --- | --- | --- |
| `PreCompact` | Just before compaction | Reminds Claude to keep the task ref and its latest done and next in the summary. |
| `SessionStart` (`compact`) | Right after compaction | Reminds Claude to call `resume_task` before continuing. |
| `Stop` | When Claude finishes a reply | If the session claimed a Jade task and hasn't checkpointed, completed or released it since, asks once for a checkpoint. |

Hooks remind; they can't force a tool call. The surest checkpoint is still the agent's own habit.

## When nobody comes back

If a session ends without releasing its task, the claim's **lease** runs out (2 hours by default; the owner can set 15 minutes to 1 day), and the task goes back to the queue with its last checkpoint attached. The next agent that calls `next_task` can be offered it, and gets the resume packet with it. Nothing is stuck waiting for a session that won't return.

A person can also move the work on purpose: in [mission control](/docs/mission-control#hand-off), **Hand off** gives the task to another agent with a handoff note built from the run (its progress lines, the last checkpoint, the memory it wrote, and any question and answer). No AI writes that note; it is assembled from what the run recorded.

## What it doesn't do

- Jade can't see an agent's terminal or its context window. A checkpoint is what the agent chose to write.
- An agent that crashes mid-step leaves only its last checkpoint and notes.
- Undo covers Jade's data (checkpoints, notes, memory, tasks), never your code.

## In short

- Ask agents to checkpoint after each step and before any limit, in the repo's instructions.
- Start the next session with `resume_task`, or let `next_task` hand over the packet.
- Use leases so abandoned work returns to the queue with its checkpoint.

Next: [Checkpoints and handoff](/docs/checkpoints) has the full reference, and [Handoff](/product/handoff) shows it at work.
