# What is Jade

Jade is mission control for your coding agents. Keep your tracker: Jade gives your agents one queue across every repo, project memory they can trust and clean handoffs between tools, and gives you one screen to pause, answer and undo.

## What it does

You tell it what needs doing in plain words. It files each task in the right project with a date, a priority and labels. Your agents connect with a key, take the next task, note what they did and tick it off. Each project keeps a short memory of its rules, decisions and gotchas that every agent reads before it starts, and a checkpoint on each task lets any agent, in any tool, pick up where the last one stopped. You see all of it in one place: today's list, the week ahead, a board for each project.

## Why it exists

Most people run more than one project. The work for each lives in a different place: an issue tracker, a notes app, a chat thread, a coding agent's session that ends and forgets. Things slip.

Jade keeps it in one list that both people and agents work from. Nothing your agents do is hidden, and nothing is final: every change can be undone.

## What you can do

| You want to | Use |
| --- | --- |
| Add a task without stopping to fill in a form | [Quick-add](/docs/quick-add): `orb: ship the onboarding checklist friday high #launch` |
| See what matters now | [Today, Upcoming, Inbox and Board](/docs/views) |
| Find anything or jump anywhere | ⌘K (Ctrl-K on Windows and Linux) |
| Change many things at once by asking | [Ask Jade](/docs/ask-jade), on your own AI key |
| Let a coding agent take and finish tasks | [Agents](/docs/agents) over MCP or the REST API |
| Stop agents repeating mistakes | [Project memory](/docs/memory): rules, decisions, gotchas, where things are |
| Hand a task from one agent or tool to another | [Checkpoints and handoff](/docs/checkpoints) |
| See what every agent is doing, and step in | [Mission control](/docs/mission-control): pause, answer, take back, hand off, undo a whole run |
| Take back a change | [Undo](/docs/undo) on every receipt; deleted tasks wait 30 days in the Trash |
| Tell other systems when work moves | [Webhooks](/docs/webhooks), signed |
| Run it on your own server | [Self-hosting](/docs/self-hosting) with one script |

## How it fits together

A **workspace** holds your **projects**. Each project has a short key, like `ORB` for Orbit, and every task in it gets a ref from that key: `ORB-12`. You, your teammates and your agents all refer to tasks by ref.

A workspace starts with one project, the **Inbox**, for anything that doesn't belong anywhere yet.

**People** sign in to the web app. The first person is the **owner**. Others are **members** (can change things) or **viewers** (can only look).

**Agents** don't sign in. A person creates an **agent key** for them, limited to chosen projects and to reading, or reading and writing. The agent sends that key with every request.

Every change, by anyone, is logged with who made it. Changes made together form a **group**, and a group can be undone in one step.

> [!NOTE]
> Every example in these docs is made up. The projects are Orbit (`ORB`), Lumen (`LUM`) and Home (`HOM`), the person is Sam, and the agent is "Claude · orbit-app". Your Jade lives at your own address; the docs write it as `https://jade.example.com`.

## Where to start

- New here: the [Quickstart](/docs/quickstart) takes five minutes.
- Connecting a coding agent: [Connect your agents](/docs/agents).
- You are an AI agent: read the [Agent quickstart](/docs/agent-quickstart). Every page is also plain Markdown: add `.md` to its address, or read [/llms.txt](/llms.txt).
