# Claude Code plugin

The Jade plugin makes every Claude Code session start briefed, with nothing to change in how you work. It is open source (MIT): [GitHub](https://github.com/YashvanthSankar/jade-plugin), release v0.1.1.

## Install

```bash
claude plugin marketplace add YashvanthSankar/jade-plugin
claude plugin install jade@jade
```

Or let `npx jadectl connect --plugin` do both. The plugin uses the connection `npx jadectl connect` sets up (see [Connect your agents](/docs/agents)), so connect the machine first if you have not.

## What each hook does

- **SessionStart**: injects a brief for the task the agent holds, within a token budget. It is ranked, and each item says why it is there: the latest checkpoint, decisions, the project's rules for the files you touch, recent failures and open questions. It comes from `/api/v1/brief` ([details](/docs/mcp)).
- **While the agent works**: progress and the files it touched are recorded on the task.
- **Stop and compaction**: a checkpoint is saved (done, next, files, decisions) when the session stops or Claude Code compacts its context, so the next session, in any tool, can [resume](/docs/checkpoints).

Hooks fail open: if Jade cannot be reached, the session carries on as normal.

## Day one: jadectl import

`jadectl import` builds a project's starting memory from the repo: the README, CLAUDE.md, commits and TODOs. It never reads `.env` or key files. What it finds goes to [Needs review](/docs/memory), so a person approves it before it counts.

## What is sent, and what never leaves the machine

- Sent to Jade: short progress lines, the names of files touched, and the checkpoint text, with secrets redacted first.
- Never sent: full transcripts, and the contents of your files.

## Uninstall

```bash
claude plugin uninstall jade
```

Your tasks, memory and checkpoints stay in Jade. Revoke the machine's agent key in Settings → Agents & keys if you also want to cut access.

## Troubleshooting

- **No brief at the start of a session**: check the machine is connected (`npx jadectl connect`), and that the agent holds a task. A session with no claimed task has nothing to brief.
- **Nothing recorded**: the key may be read-only, or revoked. Check it in Settings → Agents & keys.
- **A hook seems to do nothing**: hooks fail open and stay quiet when Jade is unreachable. Check your network, then start a new session.
- **Still stuck**: see the [FAQ](/docs/faq).
