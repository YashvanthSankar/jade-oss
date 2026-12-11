# Changelog

What's new in Jade, newest first.

## 10 December 2026

### Live today

- **A full redesign** of the app, the site, the docs and sign-in.
- **Now, Inbox, Agents** (with a page for each run) and **Settings**, which has its own menu.
- **Ask Jade** (⌘J) from every screen.
- **Archive a project** when it is done, and bring it back later.
- **jadectl 0.1.1**: `npx jadectl connect`, the agent commands and `jadectl live`. It is open source (MIT): [GitHub](https://github.com/YashvanthSankar/jadectl) · [npm](https://www.npmjs.com/package/jadectl).
- **The Claude Code plugin (v0.1.1)**: every session starts briefed, and progress and checkpoints are saved as the agent works. Open source (MIT): [GitHub](https://github.com/YashvanthSankar/jade-plugin). [How it works](/docs/claude-code-plugin).
- **Session briefs** (`/api/v1/brief`): what to know before starting a task, ranked, with the reason for each item, within a token budget.
- **`jadectl import`**: builds a project's starting memory from the repo (README, CLAUDE.md, commits, TODOs; never `.env` or key files), so day-one sessions start briefed.
- **Guides**, [how Jade compares](/compare) and the [roadmap](/roadmap).
- **For assistants**: `/llms.txt`, and an MCP server card so clients can discover the MCP server.
- **Legal pages**: terms, privacy and the rest.
- **Tester discount codes** for the hosted plans.

### A new look, guides, and easier to find

- **A redesign of the app and the site**, on one design system. The app is now **Now** (what needs you, then every live agent run), **Inbox** (questions, memory to review, expired claims and loops, as a list), **Agents** (live runs, history, and a page per run), **My tasks**, projects and Settings, one topic per page. Old addresses such as `/today` and `/mission` still work.
- **Guides**: [run several Claude Code agents without collisions](/guides/run-multiple-claude-code-agents), [keep agent memory across sessions and tools](/guides/agent-memory-across-sessions), [resume agent work after a session limit](/guides/resume-agent-work-after-session-limit) and [how to supervise coding agents](/guides/supervise-coding-agents). Also [how Jade compares](/compare) with other tools, and the [roadmap](/roadmap).
- **For assistants and search engines**: `/llms.txt` now says what Jade is, who it is for and what is planned; `/llms-full.txt` adds an overview, the guides, the comparison and the roadmap. `/sitemap.xml`, `/robots.txt` (AI crawlers welcome on public pages), canonical links and structured data on every public page.
- **MCP discovery**: a [Server Card](/docs/api#get-mcpserver-card) at `/mcp/server-card`, listed in `/.well-known/ai-catalog.json`, so clients and registries can find the MCP server and the header it needs.

### Trust and the public site

- **Trash**, in the sidebar: tasks deleted in the last 30 days with the days each has left, and projects and memory entries archived in that time, each with **Restore** and a receipt you can undo. [Undo, receipts and Trash](/docs/undo#the-trash-view).
- **Key history**: press **History** on an agent key to see every edit of its name, projects and access, who made it and when. `GET /v1/agents/{keyId}/history`. [Connect your agents](/docs/agents#edit-a-key).
- **Memory webhooks**: `memory.created`, `memory.updated` and `memory.status_changed`, signed like every other event, with the entry in the payload. [Webhooks](/docs/webhooks#events).
- New public pages: [Pricing](/pricing), [Security](/security) and [Status](/status), which checks the API and its database live and shows the deployed version. `/healthz` now includes `build`, the git sha the server was built from.

### Plans and billing (hosted)

- **Free, Pro and Team.** Every hosted workspace starts on **Free** (₹0, no card): one person, 3 active projects, 2 active agent keys, 7 days of run history. **Pro** is for one person with no limits; **Team** is per seat (owners and members; viewers are free); prices come from the server's Razorpay plans (for example ₹999 a month and ₹799 a seat a month). The first 10 workspaces to pay get the **founder price** for life. Self-hosting stays free. [Plans and billing](/docs/billing).
- Free's limits are checked only when you make something new, in plain words with an **Upgrade** link. Nothing is ever taken away.
- **Settings → Billing**: the plan in plain words, what Free uses, Choose Pro or Team (Razorpay Checkout), Switch, Cancel, and your invoices.
- **Seats follow the team**: on Team, adding or removing someone updates the subscription at once.
- **A failed payment** leaves everything working for 7 days. A plan that ends moves the workspace to Free; nothing is deleted. Over Free's limits, the owner keeps working and everyone else is read-only (`402 payment_required`) until the owner upgrades.
- **Settings → Admin** for the server admin: every workspace with its plan and seats, and a switch to mark one exempt.
- REST: `/v1/billing`, `/checkout`, `/verify`, `/plan`, `/cancel`, `/resume`, `/invoices`, `/pricing`, `/webhook`, and `/v1/admin/workspaces`. Free's limits answer `402 plan_limit`.
- **Discount codes**: the first month of Pro for ₹10, then normal Pro (cancel in that month and nothing more is charged). Enter one under Pro with **Have a code?**; one per workspace. The server admin makes codes, with a number of uses and an optional end date, in Settings → Admin. `POST /v1/billing/code/check`, `/v1/admin/codes`. [Plans and billing](/docs/billing#discount-codes).

### Accounts, workspaces and team invites

- **Sign in with an email code** or **with Google**. A six-digit code works for 10 minutes, once, and five wrong tries end it. A Google account links to the account with the same verified email. Passwords keep working. [Accounts](/docs/accounts).
- **Invite your team** from **Settings → Members**, as a member or a viewer. The link works once, for 7 days; **Resend** and **Revoke** are next to each pending invite. Owners change roles and remove people; removing someone ends their access at once and revokes their agent keys in that workspace.
- **Several workspaces**: belong to your own and to ones you were invited to, and switch from the top of the sidebar.
- **Settings → Account**: your name, how you sign in, and **Sign out everywhere**.
- The hosted service takes sign-ups: **Start free** makes your account and a workspace of your own, then a short setup (name it, add a first project, or skip).
- REST: `/v1/auth/email/*`, `/v1/auth/google/*`, `/v1/auth/workspace`, `/v1/auth/logout-all`, `/v1/workspaces/*` and `/v1/invites/*`. `/v1/auth/me` now lists your workspaces.

### Mission control

- **Mission control**, in the sidebar: every agent on a task, live, across all projects and repos. Its client, repo and branch, the task, its state (working, waiting on you, paused, quiet, looping), how long since the claim, and its last progress line. [Mission control](/docs/mission-control).
- **Questions come to you.** Agents ask with the new `ask_human` tool; the question is pinned on top with a reply box, and the answer reaches the agent on its next `get_task`.
- **Pause** an agent on one task: its calls about it answer "paused: stop work on ORB-12 and wait; call get_task later to check". Jade can't stop a process on anyone's computer; the agent stops when it hears.
- **Take back** a task, or **Hand off** to another agent with a handoff note built from the run (progress, the last checkpoint, the memory it wrote). No AI.
- **Undo run**: everything one run changed in Jade, in one go, with the usual conflict check. Never code.
- **Claim leases.** A claim lasts 2 hours without a call from its agent about the task (the owner sets it in **Settings → Agents**, 15 minutes to 1 day). When it runs out, the task goes back to the queue with a note, so a crashed agent never leaves a task stuck. `next_task` never offers a live claim and can offer an expired one.
- **Loops** are flagged: the same call 5 times in 10 minutes, or the same task claimed a third time in an hour.
- The task drawer shows the agent's live run on top and its run in the timeline. The last 7 days per agent: runs, done, median claim to done, hand offs, expired claims; usage only when an agent reports it.
- New MCP tools `report_progress` and `ask_human`; `claim_task` takes `client`, `repo` and `branch`; `complete_task` takes optional `usage`. REST: `/v1/runs`, `/v1/tasks/{ref}/progress`, `/ask`, `/complete`, `/runs`, and `/v1/workspace/settings`. The change feed sends runs with `include=runs`.

## 9 December 2026

### Project memory

- Each project has a **Memory** tab: rules, decisions, gotchas, where things are, facts and open questions. Agents get it with every task (rules first, about 1,500 words) and add to it as they learn, marked with their name. [Project memory](/docs/memory).
- **Rules need a person.** A rule an agent proposes waits in **Needs review** (in the sidebar when something waits). Facts and locations come back for a check after 60 days, gotchas after 90, and look-alike entries are paired, so memory stays current.
- No near-copies: an agent trying to save something already there gets the existing entry back. Keys, tokens and passwords are refused.
- **Import** a CLAUDE.md or AGENTS.md (split into entries you confirm) and **Copy as CLAUDE.md** to export.
- New MCP tools `get_memory`, `remember`, `supersede`, `forget`; `next_task`, `claim_task` and `get_task` carry the memory pack.

### Checkpoints and handoff

- Agents save **checkpoints** (done, next, files, blockers, decisions) with the new `checkpoint` tool, and any agent in any tool picks the task up with `resume_task`, or straight from `next_task`. [Checkpoints and handoff](/docs/checkpoints).
- The task drawer has a **timeline** (notes, checkpoints) with the last checkpoint on top, **Add a note**, and **Copy resume prompt** for any agent, connected or not.
- **Notes no longer go into the description.** `add_note_to_task` and `release_task`'s note go on the timeline. Notes already appended to descriptions were moved to the timeline, and descriptions hold only their own text again.
- Ready-made Claude Code hooks and AGENTS.md text remind agents to checkpoint.
- New webhook event **`task.note_added`**: a note, a checkpoint or a release reason on a task's timeline, with the note in the payload. Pick it in Settings → Webhooks. Notes are no longer `task.updated`, since they don't change the task. [Webhooks](/docs/webhooks#events).

### Edit agent keys, and keys for all projects

- **Edit** a key on the Agents page: its name, projects or access. The key stays the same and the agent gets the new access on its next request. Every edit is recorded in the database (not shown in the app yet).
- **All projects**: a key can reach every project you can see, including ones you make later. A project you lose access to drops out on its own.
- Each key's row says what it **can see** right now (`Can see: ORB, LUM`, or `Can see: all your projects`) and its scopes.
- The `curl` example for a new key names its project by key (`"projectKey": "ORB"`).
- Agents are told to ask you, never guess, when a project they need is missing.

### Webhooks: edit and polish

- **Edit** a webhook's URL, events or header without making a new one.
- Send test needs the webhook to be on.
- The form explains that restores arrive as `task.updated`, and that tokens belong in the custom header.

### Safer outgoing requests

- Custom AI and webhook URLs can't reach this server's own public address (`OUTBOUND_BLOCKED_CIDRS`, written by the deploy) or IPv4 wrapped in NAT64 (`64:ff9b::/96`), 6to4 (`2002::/16`) or IPv4-compatible (`::/96`) addresses.

### Docs for people and agents

- These docs, at `/docs`, with search, light and dark.
- Every page as plain Markdown at `/docs/<page>.md`, plus [/llms.txt](/llms.txt) and [/llms-full.txt](/llms-full.txt) for AI agents.
- An [Agent quickstart](/docs/agent-quickstart) written for the agents themselves.
- [/openapi.json](/openapi.json): the REST API as OpenAPI 3.1, built from the server's own schemas.

### Webhooks

- Signed `POST`s for `task.created`, `task.updated`, `task.completed`, `task.deleted` and `task.assigned_to_agent`.
- `Jade-Signature` with a timestamp, a delivery id for de-duplication, and retries with backoff for up to 24 hours.
- Send test, a delivery log, rotate, disable. See [Webhooks](/docs/webhooks).

### Agents take tasks

- `next_task`, `claim_task`, `release_task` and `my_tasks` over MCP, and the same over REST.
- Assign a task to an agent from the drawer, or with `@name` in quick-add.
- One assignee per task. Agents can't take a task a person holds or another agent claimed.
- The Agents page offers a `CLAUDE.md` snippet that teaches an agent the workflow.

### Ask Jade on more providers

- **OpenRouter**, and **Custom** for any OpenAI-compatible server with your own base URL.
- **Test connection** before you save.

### Motion

- Springs on panels and sheets, swipe to close on phones, a small pop when you tick a task off. Reduced motion is respected.

### Landing page

- A public page at `/` with Request access.

## 8 December 2026: Stage 1

The first release.

- **Projects and tasks** with keys and refs (`ORB-12`), statuses, priorities, dates, labels, links, and issues with type, severity and steps.
- **Quick-add** in plain words, with live chips: project, date, priority, labels.
- **Today, Upcoming, Inbox** and a page per project, each as a list or a **Board** with drag and drop.
- **⌘K** for search, navigation and actions; keyboard shortcuts throughout.
- **Undo** on every change, with conflict checks, and a 30-day **Trash**.
- **Live updates**: changes by anyone appear without a reload.
- **Ask Jade** on your own key (Anthropic, OpenAI, Google), with receipts and server-enforced Confirm.
- **Agent keys** scoped to projects, with read or read-and-write access, and an **MCP server** for Claude Code and other agents.
- **Roles**: owner, member and viewer, and private projects.
- **Self-hosting** with one deploy script: Docker Compose, Caddy with automatic TLS, health checks, automatic rollback, nightly backups.
- Light and dark themes, and a layout that works on phones.
