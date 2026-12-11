# Quick-add

Type a task the way you would say it. Jade reads the project, the date, the priority, labels and who it is for, and keeps the rest as the title.

```text
orb: ship the onboarding checklist friday high #launch @claude
```

becomes a task in **Orbit** titled "Ship the onboarding checklist", due **Friday**, priority **High**, labelled **launch**, and given to the agent **Claude · orbit-app**.

Chips under the line show what was understood while you type, so you can fix a word before you press Enter. Anything Jade doesn't recognise stays in the title. Nothing is lost.

## The parts

Each part is optional. Only the title is required.

| Part | Write | Example | Rule |
| --- | --- | --- | --- |
| Project | `key:` or `name:` at the very start, then a space | `orb: …`, `Orbit: …` | Matches a project key or a one-word project name, any case. No match: the words stay in the title. |
| Labels | `#word` | `#launch #ui` | Letters, digits, `-` and `_`. Saved in lower case. Any number. |
| Priority | `<level> priority` anywhere, or a bare level as the last word | `high priority`, `… urgent` | See the table below. |
| Due date | a date in words or numbers | `friday`, `tomorrow`, `dec 15`, `12/18`, `in 2 weeks` | The first phrase that is clearly a date. Always the next one in the future. |
| Who | `@me` or `@agent` | `@me`, `@claude` | `@me` gives the task to you. `@name` gives it to the one agent whose name matches. |

The title is what's left, with extra spaces removed and the first letter in capitals.

## Project

Start the line with the project's key or name and a colon:

```text
orb: fix the login redirect tomorrow
Orbit: fix the login redirect tomorrow
```

Both go to Orbit. The colon must be followed by a space, and only one-word names work this way (use the key for "Side Project"). An archived project can't be named.

Without a prefix, the task goes to the Inbox. Quick-add lives at the top of Today; **C** or "New task" anywhere takes you there.

## Priority

| Words | Priority |
| --- | --- |
| `urgent`, `asap`, `urgent priority` | Urgent (4) |
| `high`, `important`, `high priority` | High (3) |
| `medium`, `medium priority` | Medium (2) |
| `low`, `low priority` | Low (1) |
| (none) | No priority (0) |

`high priority` counts anywhere in the line. A bare word like `high` counts only as the **last** word (a date may come after it), so "Ask about the high contrast theme" keeps its title.

## Dates

Jade reads common date phrases and picks the next matching day:

| You write | Due (today is Wednesday 9 December 2026) |
| --- | --- |
| `today`, `tonight` | Wed 9 Dec |
| `tomorrow` | Thu 10 Dec |
| `friday`, `this friday`, `on fri` | Fri 11 Dec |
| `next friday` | Fri 18 Dec |
| `this weekend` | Sat 12 Dec |
| `in 3 days` | Sat 12 Dec |
| `in 2 weeks` | Wed 23 Dec |
| `next month` | Sat 9 Jan 2027 |
| `dec 15`, `15 december` | Tue 15 Dec |
| `12/18` | Fri 18 Dec |
| `2026-12-31` | Thu 31 Dec |

Words like `on`, `by` and `due` just before a date are dropped with it: "Draft release notes by 12/18" is titled "Draft release notes".

Two things are deliberately **not** read as dates:

- **Bare numbers.** "Write tests for build 3" keeps the 3. Write `dec 3` if you mean a date.
- **Three-letter day names in the middle of a sentence.** "Sat down to review the copy" has no date. A short day name counts after `on`, `by`, `due`, `next` or `this`, or as the last word: "Review the copy sat".

"The 15th" on its own isn't read either. Write `dec 15`.

## Who it is for

New tasks are unassigned. To give one to someone:

- `@me` assigns it to you.
- `@claude` assigns it to an agent. The word matches an agent key's whole name, the start of its name, or one whole word in it, so `@claude` finds "Claude · orbit-app". It must match exactly one active agent that can write tasks. If that agent's key doesn't reach the task's project, the chip says "Claude · orbit-app can't work in Home" and the task is added unassigned.

If no agent matches (or several do), the chip says "No agent named john" and `@john` stays in the title, so "Reply to @john about the invoice" still makes sense. An email address like `sam@example.com` is never read as `@sam`.

## Examples

Every row is checked against the real parser. Today is Wednesday 9 December 2026, and the workspace has the projects Orbit (`ORB`), Lumen (`LUM`) and Home (`HOM`) and the agents "Claude · orbit-app" and "Codex · lumen-api".

| You type | Jade reads |
| --- | --- |
| `ship onboarding checklist friday high #launch` | **Ship onboarding checklist** · Fri 11 Dec · High · #launch |
| `orb: fix the login redirect tomorrow #bug` | **Fix the login redirect** · Orbit · Thu 10 Dec · #bug |
| `home: call the plumber on mon urgent` | **Call the plumber** · Home · Mon 14 Dec · Urgent |
| `lum: Fix the dark mode toggle #ui #bug asap` | **Fix the dark mode toggle** · Lumen · Urgent · #ui · #bug |
| `Draft release notes by 12/18 high priority @me` | **Draft release notes** · Fri 18 Dec · High · for you |
| `Prep the demo next tuesday medium` | **Prep the demo** · Tue 15 Dec · Medium |
| `orb: merge the docs PR today @claude` | **Merge the docs PR** · Orbit · Wed 9 Dec · for Claude · orbit-app |
| `lum: update the changelog @codex` | **Update the changelog** · Lumen · for Codex · lumen-api |
| `Book venue in 2 weeks` | **Book venue** · Wed 23 Dec |
| `File taxes by apr 30 high` | **File taxes** · Fri 30 Apr 2027 · High |
| `Write tests for build 3` | **Write tests for build 3** |
| `Sat down to review the copy` | **Sat down to review the copy** |
| `Reply to @john about the invoice` | **Reply to @john about the invoice** |
| `Email sam@example.com about the demo` | **Email sam@example.com about the demo** |

## Tips

- **Fix it after.** Open the task and change anything. The receipt's **Undo** takes back the whole add.
- **Ask instead.** For several tasks at once, or a change to many, ask Jade: "add three tasks to Orbit for the launch checklist". See [Ask Jade](/docs/ask-jade).
- **Agents and the API don't parse.** Quick-add is the app's input box. The [REST API](/docs/api) and [MCP tools](/docs/mcp) take fields (`title`, `due`, `priority`, `labels`) directly.
