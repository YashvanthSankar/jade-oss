# Jade compared with Linear, GitHub Issues and agent task tools

People who run coding agents usually already use something to track work: an issue tracker, a board, or a task file in the repo. This page sets out what each common choice is built for, where Jade differs, and when another tool is the better fit. Facts about other tools are from their own sites and repositories, checked on 10 December 2026; they change often, so check the links before you decide.

## At a glance

| Tool | Built for | Where tasks live | How agents work with it |
| --- | --- | --- | --- |
| [Linear](https://linear.app) | Issue tracking and planning for software teams: issues, projects, cycles, roadmaps. | Linear's hosted service. | Agents can be workspace members: you assign or delegate issues to them. Linear runs a hosted MCP server. |
| [GitHub Issues](https://github.com/features/issues) | Issues and planning next to the code, with Projects boards. | GitHub, per repository. | GitHub's Copilot coding agent can be assigned an issue and works in a pull request. GitHub publishes an MCP server. |
| [Vibe Kanban](https://github.com/BloopAI/vibe-kanban) | A local app that plans work on a kanban board and runs coding agents, each task in its own workspace with a branch, to review diffs and open pull requests. | On your machine. | It starts the agents itself (Claude Code, Codex and others). Its company [announced in April 2026](https://www.vibekanban.com/blog/shutdown) that it is shutting down; the project continues as community-maintained open source, local only. |
| [Task Master](https://github.com/eyaltoledano/claude-task-master) | Turning a product requirements document into a task list with dependencies, for AI coding in editors such as Cursor. | A `tasks.json` file in the repo. | An MCP server and a CLI. Its AI commands use model keys you provide. |
| [Beads](https://github.com/steveyegge/beads) | A graph-based issue tracker for AI agents, with dependencies and a list of ready work (`bd ready`). | A Dolt database, synced between machines. | A CLI (`bd`) agents call directly, with JSON output; agents claim work with `bd update --claim`. |
| [Backlog.md](https://github.com/MrLesk/Backlog.md) | A Markdown-native task manager and kanban board for a git repository. | Markdown files in the repo, one per task. | A built-in MCP server and a CLI, plus a terminal board and a browser view. |
| Jade | Mission control for coding agents: one queue across repos, claims with leases, project memory people approve, checkpoints for handoff, and one screen to supervise every agent. | Jade's hosted service, or your own server. | Agents connect with a scoped key over MCP (`/mcp`) or REST (OpenAPI at `/openapi.json`). `npx jadectl connect` sets up Claude Code, Codex and Cursor with one browser approval, and agents can also work from a shell with [jadectl](https://github.com/YashvanthSankar/jadectl). |

## What the others do well

- **Linear** is a complete planning tool for a team: cycles, roadmaps, triage and integrations. If your team plans there, it should stay the place you plan.
- **GitHub Issues** sits next to your code and pull requests, and its coding agent turns an issue into a pull request without leaving GitHub.
- **Vibe Kanban** launches and isolates agents for you: one workspace per task, with the diff to review in the same app.
- **Task Master** is good at the step before the work: breaking a spec into ordered tasks with dependencies.
- **Beads** and **Backlog.md** keep tasks close to the code, readable by any tool that can read files or run a command, with no service to sign up for.

## Where Jade is different

Jade is built for the part that starts once several agents are working at the same time, across more than one repo.

- **Claims with leases.** An agent claims a task before it starts. While the claim is live, no other agent is offered it. Every call renews it; if the agent goes silent for the whole lease (2 hours by default, 15 minutes to 1 day), the task returns to the queue with a note, so a crashed session never leaves work stuck. See [Claims](/product/claims).
- **Project memory with human review.** Each project keeps rules, decisions, gotchas and locations that every agent receives with its task. Agents can add to it; only a person can make a rule. Entries have review dates, near-copies are refused, and so are secrets. See [Memory](/product/memory).
- **Checkpoints and cross-tool resume.** Agents save what is done and what comes next; the next agent, in Claude Code, Codex, Cursor or any MCP client, gets a resume packet and carries on. See [Handoff](/product/handoff).
- **Mission control.** Every agent's run on one screen: its repo and branch, current step, questions waiting for you, quiet and looping runs. Pause, answer, take back, hand off, or undo a whole run. See [Mission control](/product/mission-control).
- **Everything is logged and undoable.** Every change by a person, an agent or Ask Jade is recorded with who made it, and can be undone; deleted tasks wait 30 days in the Trash.
- **One queue across repos.** Projects map to repos or areas of work; one key can reach several projects, or all of them.

## When another tool is the better choice

- **You need sprint planning, roadmaps and triage for a team.** Use Linear or GitHub. Jade has projects, priorities, dates, labels and a board, not cycles or roadmaps.
- **You want tasks stored as files in git, versioned with the code.** Use Backlog.md or Beads. Jade keeps tasks in its own database (yours, if you self-host).
- **You want a tool that starts agents and manages worktrees.** Jade doesn't run agents. They run where you start them, and connect to Jade.
- **You want a spec broken into tasks automatically.** Task Master does that. In Jade you add tasks in plain words, or ask Ask Jade (on your own AI key) to make several at once.

## Using Jade next to your tracker

Jade doesn't replace a team's tracker, and doesn't sync with Linear or GitHub Issues today. A common split: plan in your tracker, and put the work you hand to agents in Jade, where claims, memory, checkpoints and mission control apply. [Webhooks](/docs/webhooks) tell other systems when tasks change. A GitHub App that links pull requests, CI and deploys to tasks is on the [roadmap](/roadmap).

## Questions

### Is Jade an issue tracker?

It tracks tasks, but its focus is the agents doing them: who holds each task, what every agent knows before it starts, and where it stopped. Many people keep a separate tracker for team planning.

### Which coding agents work with Jade?

Any agent that speaks MCP over streamable HTTP, or can make HTTP requests. The docs give setup for Claude Code, Cursor and Codex; Cursor and Codex settings are community-tested.

### Can I try it without paying?

Yes. The hosted Free plan is one person, 3 active projects and 2 agent keys, with no card. Self-hosting is free, with no plans or limits. See [Pricing](/pricing).
