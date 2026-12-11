# How to supervise coding agents

Once more than one coding agent works for you at a time, the work moves from writing code to watching it: which agent is on what, which one is stuck, which one is waiting for you, and which one is going round in circles. This guide covers what is worth watching, when to step in, and how to do it without reading every terminal.

## What you actually need to know

For each agent at work, five things matter:

1. **What it is working on**: the task, in which repo and branch.
2. **What it is doing right now**: one line, such as "Running the auth tests".
3. **Whether it needs you**: a question only you can answer.
4. **Whether it is still alive**: when it last made a call.
5. **Whether it is making progress**, or repeating itself.

Everything else (the diff, the test output, the reasoning) you look at when one of those five tells you to.

## One screen instead of many terminals

In Jade, each agent that claims a task starts a **run**, and every run shows on one screen across all your projects and repos. **Now**, the home screen, shows what needs you first, then every live run; **Agents** lists live runs and history; each run has its own page with its timeline.

A run's row shows the agent's name (`Claude · orbit-app`), where it works (`Claude Code · orbit-app @ fix/login-redirect`), the task, its state, how long since the claim, its latest progress line, when it last made a call, and how long its claim has left. It updates live: a claim, a progress line or a question shows up within a second.

The agent supplies the details itself, through two calls the agent snippet asks for:

- `claim_task` with `client`, `repo` and `branch`, when it starts;
- `report_progress` with one short line, whenever it starts a new step.

Agents that work through [jadectl](/docs/agent-guide) do the same with `jadectl progress "<text>"`, and `jadectl live` prints the run's page in Jade, so an agent can hand you the link when you ask how it's going.

## The states, and what each asks of you

| State | Means | What to do |
| --- | --- | --- |
| Working | It holds the task and made a call in the last 15 minutes. | Nothing. |
| Waiting on you | It asked a question with `ask_human`. | Answer it. |
| Paused | A person paused it on this task. | Resume it when you're ready. |
| Quiet | No call for 15 minutes. The claim still holds until its lease runs out. | Look if it matters; otherwise the lease will free the task. |
| Looping | The same write 5 or more times in 10 minutes, or the same task claimed a third time within an hour. | Look, then pause it, take the task back, or clear the flag. |
| Expired | Its lease ran out and the task went back to the queue. | Give it to someone, or let the next agent take it. |

Everything that needs a person (questions, expired claims, loops, and memory waiting for review) also collects in the **Inbox**, so you can work through it as a list.

## When to step in

**Answer questions quickly.** An agent that called `ask_human` is either blocked or working around the gap. Type the answer under the question and press Send. It reaches the agent on its next `get_task` or `resume_task`, once, and stays on the task's timeline. If you change your mind before the agent has read it, Undo takes the answer back.

**Pause when you're unsure.** **Pause** tells the agent to stop work on that one task. Every call it makes about the task then answers `paused: stop work on ORB-12 and wait; call get_task later to check`, and its instructions tell it to obey. Its other tasks aren't affected, and the claim's lease doesn't run out while it is paused. Be clear about the limit: Jade can't stop a process on someone's computer. The pause works because the agent hears it at its next call.

**Take back what you'd rather do yourself.** **Take back** ends the run and assigns the task to you, with a line on its timeline. One Undo puts it back.

**Hand off when another agent is better placed.** **Hand off** gives the task to another agent that can work in the project, with a handoff note Jade builds from the run: who handed it from which agent to which, the run's progress lines, the last [checkpoint](/docs/checkpoints), the memory entries it wrote, the question and answer if there was one, and your own note if you add one. The next agent gets it with `next_task` or `resume_task`.

**Undo a run that went wrong.** **Undo run** reverses everything that run changed in Jade, in one go: the claim, status changes, edits, new tasks, notes, checkpoints and memory entries. If someone changed one of those things since, nothing is undone until you choose **Keep current** or **Restore anyway**. It never touches code, commits or pull requests.

## Let leases handle the quiet ones

You don't need to chase every agent that goes silent. Each claim has a **lease**, 2 hours by default (the owner can set 15 minutes to 1 day). Any call about the task renews it. When an agent makes no call for the whole lease, its claim expires, the run ends as **Expired**, and the task goes back to **To do** with a note on its timeline, ready for the next agent, with its last checkpoint.

## Look back over the week

In the Agents screen's history, each agent has its last 7 days, counted from its runs: how many claims, how many ended done, the median time from claim to done, how many were handed off, and how many claims expired. Usage (tokens, cost) shows only when an agent reports it on `complete_task`; Jade never estimates it.

## Who can do what

Owners and members can answer, pause, resume, take back, hand off and undo runs. Viewers can watch. Only the owner changes the claim lease. Agent keys can't use any of it, and a run on a private project shows only to people who can see that project.

## In short

- Watch five things per agent: task, current step, questions, liveness, repetition.
- Answer questions first; pause when unsure; take back or hand off instead of letting a run drift.
- Let leases free abandoned tasks, and use Undo run when a run went wrong.

Next: [Mission control](/docs/mission-control) has the full reference, and [Mission control](/product/mission-control) shows it at work.
