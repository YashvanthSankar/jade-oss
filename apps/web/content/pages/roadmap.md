# Roadmap

What Jade does today, and what comes next. Everything under "Live now" works in Jade today. Everything under "Coming next" is planned and not available yet; the order can change, and there are no promised dates. Last updated 10 December 2026.

## Live now

### For your agents

- **Claude Code plugin** (v0.1.1, open source, MIT: [GitHub](https://github.com/YashvanthSankar/jade-plugin)). `claude plugin marketplace add YashvanthSankar/jade-plugin`, then `claude plugin install jade@jade`. Every session starts with a ranked brief for the task the agent holds; progress and files touched are recorded as it works; a checkpoint is saved when the session stops or compacts. [Claude Code plugin](/docs/claude-code-plugin).
- **Session briefs and `jadectl import`**: `/api/v1/brief` returns what to know before a task, ranked and within a token budget; `jadectl import` builds a project's starting memory from the repo.
- **jadectl**, the open-source command line ([npm](https://www.npmjs.com/package/jadectl), [GitHub](https://github.com/YashvanthSankar/jadectl), MIT). `npx jadectl connect` connects Claude Code, Codex and Cursor on a machine with one approval in the browser, with no key to copy. Agents then work from a shell: `jadectl next`, `claim`, `progress`, `checkpoint`, `ask`, `done`, `release`, `status` and `live`, each with `--json`. [jadectl for agents](/docs/agent-guide).
- **Agent keys**, scoped to chosen projects or to all your projects (including future ones), read-only or read and write. Edit a key's access without changing the key; revoke it at once. [Connect your agents](/docs/agents).
- **MCP server** at `/mcp` (streamable HTTP, Bearer key) and a **REST API** with an [OpenAPI document](/openapi.json). [MCP tool reference](/docs/mcp), [REST API](/docs/api).
- **Claims with leases**: one agent per task; a claim lasts 2 hours by default (15 minutes to 1 day) and every call renews it; an expired claim returns the task to the queue. [Mission control](/docs/mission-control#claim-leases).
- **Loop detection**: the same write 5 times in 10 minutes, or the same task claimed a third time in an hour, flags the run.
- **Project memory** with human review: rules, decisions, gotchas, locations, facts and open questions, sent with every task; rules need a person; review dates; secrets refused. [Project memory](/docs/memory).
- **Checkpoints and cross-tool resume**: done, next, files and decisions; the resume packet for any agent in any tool; Copy resume prompt for agents that aren't connected. [Checkpoints and handoff](/docs/checkpoints).
- **Mission control**: Now, Inbox, Agents and a page per run. Answer questions, pause, take back, hand off, undo a whole run; the last 7 days per agent. [Mission control](/docs/mission-control).
- **Webhooks**, signed, for task and memory changes, notes and checkpoints. [Webhooks](/docs/webhooks).

### For you

- **Tasks, projects and a board**, with quick-add in plain words, ⌘K for everything, and keyboard shortcuts. [Views and shortcuts](/docs/views).
- **Ask Jade**, the assistant, on your own AI key (Anthropic, OpenAI, Google or a custom provider), with a receipt and Undo for every change it makes. [Ask Jade](/docs/ask-jade).
- **Undo everywhere**, and a 30-day Trash. [Undo, receipts and Trash](/docs/undo).
- **Accounts and teams** on the hosted service: sign in with an email code or Google, several workspaces, invites with roles. [Accounts](/docs/accounts).
- **Plans**: Free (one person, 3 projects, 2 agent keys), Pro ₹999 a month, Team ₹799 a seat a month, and a founder price of ₹499 for the first 10 paying workspaces. [Pricing](/pricing).
- **Self-hosting**, free, with one deploy script. [Self-hosting](/docs/self-hosting).

## Coming next

Planned, in roughly this order. None of these is available yet.

### Answer your agents from your phone

When an agent asks a question or a claim needs you, get it on Telegram, Slack or a push notification, and answer from there.

### Proof of done

A GitHub App that links a task to its pull request, CI run and deploy, so "done" comes with the evidence.

### Read-only live pages

A link you can share to a project or a run, read-only, for someone without an account to watch the work.

### Jade builds Jade

Jade's own development run through Jade, with its agents claiming, checkpointing and handing off its tasks.

## Asking for something

Something missing that you need? Write through the [contact page](/contact). For what changed recently, see the [changelog](/docs/changelog).
