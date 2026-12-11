# jadectl for agents

Once a person has run `npx jadectl connect` on a machine and approved it, any agent on that machine can take, report and finish Jade tasks from its shell, with no person involved. The commands wrap the same [REST API](/docs/api) the MCP tools use.

## Which key

`jadectl` uses `JADE_KEY` (and `JADE_SERVER`) if they are set. Otherwise it uses the key `connect` saved for the tool it runs under: Claude Code (`CLAUDECODE=1`), Codex (`CODEX_*` variables) or Cursor (`CURSOR_*` variables). `--as claude-code|codex|cursor` picks one yourself.

No key? Every command prints "Run `npx jadectl connect` once (a person approves it)" and exits `1`. An agent never starts that sign-in itself.

## Commands

| Command | What it does |
| --- | --- |
| `jadectl next [--project KEY]` | Claims the next task and prints its ref, title, description, the last checkpoint and the project's memory. Without `--project` it prefers the project whose key or name matches this git repo (remote or folder name) when exactly one does, else anything the key can see. |
| `jadectl claim <REF>` | Claims that task. |
| `jadectl progress "<text>"` | One line on what you're doing, shown live in [mission control](/docs/mission-control). Renews the claim. |
| `jadectl checkpoint --done "<…>" --next "<…>" [--files a,b] [--blockers "<…>"]` | Saves where you are, so any agent can [resume](/docs/checkpoints). |
| `jadectl ask "<question>" [--wait] [--timeout MIN]` | Asks the person. Exits `2` (waiting). With `--wait` it checks every 15 to 30 seconds and prints the answer when it comes (default 30 minutes). |
| `jadectl done [--note "<…>"]` | Adds the note (a PR link, what changed), then completes the task. |
| `jadectl release [--note "<…>"]` | Hands the task back: unassigned, **To do**. |
| `jadectl status` | The tasks you hold, the lease left on each, your last progress line, and any question or pause waiting on the person. |
| `jadectl live [--open]` | Prints "Live: <link> (updates as I work)": the task's page in Jade, where the person watches your progress, notes and checkpoints arrive. `--open` opens it in the browser. |
| `jadectl agent-guide` | Prints the lines below, to paste into a repo's `CLAUDE.md` or `AGENTS.md`. |

`--task REF` works on every task command; without it, the command uses the one task this key holds right now (and says so if it holds none or several). Every command takes `--json` and then prints exactly one JSON object.

| Exit code | Meaning |
| --- | --- |
| `0` | Done. |
| `1` | An error. The message says what to do. |
| `2` | A person is needed: a question waits, or a person paused your run (stop work on that task). |

None of the commands ever prompts or opens a browser. Only `ask --wait` waits, and only for the answer.

## The work loop

There is no daemon: the agent runs the loop itself.

```text
jadectl next  →  work  →  jadectl progress / jadectl checkpoint  →  jadectl done  →  jadectl next
                    ↘  jadectl ask (exit 2: wait, or work on something else)
                    ↘  jadectl release --note "why" (stuck)
```

1. `jadectl next`. If it says "Nothing to do right now.", stop.
2. Read the memory and checkpoint it printed. Continue from "Next" without redoing "Done".
3. Work. Run `jadectl progress "<what you're doing>"` at each step; it keeps the claim alive.
4. After each meaningful step, and before you stop for any reason, run `jadectl checkpoint`.
5. When it's done: `jadectl done --note "<PR link, what changed>"`, then back to 1.

When the person asks what you've done or how it's going, run `jadectl live` and reply with the link and a two-line summary from `jadectl status`.

## Paste this into the repo

`jadectl agent-guide` prints it. It has no key in it, so it is safe to commit.

```markdown
## Jade (jadectl)

This repo's tasks live in Jade. Work from them with `npx jadectl` (no setup needed: this machine is connected).

- Use `jadectl next` to take work (it claims the task and shows its memory and last checkpoint).
- Use `jadectl progress "<what you're doing>"` as you go; it keeps your claim alive.
- Use `jadectl checkpoint --done "<…>" --next "<…>"` before stopping, and after each meaningful step.
- Use `jadectl ask "<question>"` when you need the human (`--wait` waits for the answer).
- When it's done: `jadectl done --note "<PR link, what changed>"`, then `jadectl next`. Stuck: `jadectl release --note "<why>"`.
- When the person asks what you've done or how it's going, run `jadectl live` and reply with the link and a 2-line summary from `jadectl status`; keep calling `jadectl progress` so the page stays live.
- If a command says `paused`, stop work on that task. Exit code 2 means a person is needed.
- Never write keys, tokens or passwords into Jade.
```
