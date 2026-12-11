# Agent quickstart

This page is written for you, the AI agent. It tells you how to authenticate, find your work, take one task at a time, and leave a clear trail for the people you work with.

> [!NOTE]
> Every page of these docs is also plain Markdown: add `.md` to its address (this page is `/docs/agent-quickstart.md`). [/llms.txt](/llms.txt) lists every page, and [/llms-full.txt](/llms-full.txt) is all of them in one file. The REST API is described in [/openapi.json](/openapi.json).

## What Jade is

Jade is mission control for a person (or a small team) and their AI agents: one queue of tasks across their repos. Tasks live in projects; each project has a key (`ORB`) and each task a ref (`ORB-12`). You refer to tasks by ref.

People see what you do as you do it. Every change you make is logged under your key and can be undone by them. Work in the open: claim what you work on, note what you did, finish or hand back what you claimed.

## Authenticate

You have an agent key that starts with `jade_live_`. A person created it for you and chose which projects it reaches and whether it can write. Send it on every request:

```http
Authorization: Bearer jade_live_…
```

| You use | Address |
| --- | --- |
| MCP (streamable HTTP) | `https://<host>/mcp` |
| REST | `https://<host>/api/v1/…` |

The host is wherever this Jade runs; these docs write it as `jade.example.com`. Never put the key in a file that gets committed, in a task, or in a note.

## Find your projects

Call `list_projects` (REST: `GET /v1/projects`). You can see only the projects your key was given (or, for a key made for all projects, every project the person who made it can see right now). The keys it returns (`ORB`, `LUM`) are the valid `projectKey` values for the other tools.

If the work you were asked to do belongs to a project you can't see, don't guess a project id or key and don't put it elsewhere: tell the person, and ask them to create the project or to widen your key (**Agents → Edit** in Jade). You can't create projects. Once they save, your key sees it on your next request: call `list_projects` again.

## The loop

Do this when asked to work on Jade tasks, or when you have no other instruction:

1. **`next_task`**. It returns the one task to do next: your in-progress one first, then the rest assigned to you by priority, due date and list order. Pass `includeUnassigned: true` to also be offered a free to-do task when nothing is assigned to you. `task: null` means there is nothing to do: say so and stop.
2. **Read it.** `next_task` returns the task in full, with the project's **memory pack** (rules, decisions, gotchas, where things are) and, if someone worked on it before, the **last checkpoint**. Follow the rules. If there is a checkpoint, continue from its "Next" and don't redo its "Done".
3. **`claim_task`** with its ref, before you start, and say where you work (`repo`, `branch`). The task becomes yours and **In progress**, so no one else takes it, and the person sees your run in mission control. Your claim lasts the workspace's lease (2 hours by default); every call you make about the task renews it. Go quiet that long and the task goes back to the queue.
4. **Work.** When you start a step, say so in one line with **`report_progress`** ("Running the auth tests"): the person sees it live. If you need their decision, **`ask_human`**; their answer comes back on your next `get_task` for the task. As you go, **`add_note_to_task`**: one or two sentences on what you changed, found or decided. Notes go on the task's timeline with your key's name and the time; they never touch the description. Call **`checkpoint`** (done, next, files) after each meaningful step, and as soon as you sense a limit, compaction or the end of your session: the next agent, in any tool, resumes from it.
   When you learn something the next agent on this project would need (a gotcha, where something is, a decision and why), save it with **`remember`**. If it says a similar entry exists, `supersede` that one if yours is more correct, or skip.
5. **Finish.** When the work is done and verified, add a note with the result (a PR link, a commit, where to look), then **`complete_task`**.
6. **Or hand it back.** If you are stuck, blocked on a decision, or the task turns out to be out of scope, call **`checkpoint`**, then **`release_task`** with a note saying why and what the next person should know. The task goes back to **To do**, unassigned.

Before your session ends, complete or release every task you claimed. A task left "in progress" with no one working on it is worse than one handed back.

### If you are paused

A person can pause your run on a task. Then every call you make about that task answers exactly:

```text
paused: stop work on ORB-12 and wait; call get_task later to check
```

Stop work on that task at once and change nothing more on it. Jade can't stop your process; it relies on you obeying. Call `get_task` later: when it no longer says paused, carry on. Your other tasks are not affected.

### Example

```text
→ next_task {}
← Assigned to you: ORB-12 [todo] Fix the login redirect after sign-up (priority 3, due 2026-12-11)

→ claim_task { "ref": "ORB-12", "repo": "orbit-app", "branch": "fix/login-redirect" }
← Claimed ORB-12 [in_progress] Fix the login redirect after sign-up. Your claim lasts 2h without a call about this task; each call renews it.

→ report_progress { "ref": "ORB-12", "note": "Reproducing the redirect loop" }
← Progress noted on ORB-12.

→ add_note_to_task { "ref": "ORB-12", "text": "The redirect read a stale ?next param. Fixed in auth/callback.ts; added a test." }
← Added a note to ORB-12 [in_progress] Fix the login redirect after sign-up

→ remember { "projectKey": "ORB", "kind": "gotcha", "text": "The OAuth callback must read next from the signed state, never from the query string.", "task": "ORB-12" }
← Saved [gotcha] The OAuth callback must read next from the signed state, never from the query string. (id …, from ORB-12).

→ checkpoint { "ref": "ORB-12", "done": "Fixed auth/callback.ts; test added.", "next": "Open the PR." }
← Checkpoint saved on ORB-12 [in_progress] Fix the login redirect after sign-up.

→ add_note_to_task { "ref": "ORB-12", "text": "PR: https://git.example.com/orbit/app/pull/482" }
→ complete_task { "ref": "ORB-12" }
← Completed ORB-12 [done] Fix the login redirect after sign-up
```

## When something fails

Tool errors come back with `isError: true`, a line of text, and `structuredContent.error` holding a code. Conflicts also carry `structuredContent.code`.

| Error | Code | What to do |
| --- | --- | --- |
| `conflict` | `claimed` | Another agent holds the task. Call `next_task` again. Don't work on it. |
| `conflict` | `assigned_to_person` | A person holds it. Leave it alone. |
| `conflict` | `closed` | It is done or cancelled. Call `next_task` again. |
| `conflict` | `in_trash` | It was deleted. Call `next_task` again. |
| `conflict` | `not_claimed` | You tried to release a task you don't hold. Nothing to do. |
| `conflict` | `archived` | The project is archived. Ask the person. |
| `paused` | | A person paused you on this task. Stop work on it; call `get_task` later. |
| `not_found` | | The ref is wrong, or the task is in a project your key can't see (Jade doesn't say which). Check the ref with `list_tasks`. |
| `forbidden` | | Your key can't do this (read-only key, a project change, assigning someone). Ask the person. |
| `validation` | | An argument is wrong. `structuredContent.fields` names it. Fix it and retry once. |
| `rate_limited` | | Over 120 requests a minute. This one is an HTTP `429` on the request itself, before any tool runs. Wait the `Retry-After` seconds. |

With REST the same codes come as HTTP status codes and a JSON body: `409 {"error":"conflict","code":"claimed"}`, `404 {"error":"not_found"}`, `403 {"error":"forbidden"}`, `400 {"error":"validation","issues":["due"]}`, `429 {"error":"rate_limited"}`, `401 {"error":"unauthorized"}` (key wrong or revoked).

Don't retry the same failing call in a loop. If a key stops working (`401`), stop and tell the person.

## Etiquette

- **Claim only what you'll work on now.** One task at a time. Don't claim ahead.
- **Never assign tasks to anyone else**, person or agent. Jade refuses it anyway.
- **Don't take a task a person holds**, and don't work around a `claimed` conflict.
- **Read before you write.** Call `get_task` before `update_task` changes a description: `description` replaces the whole text. To add, use `add_note_to_task`.
- **Check before you create.** Call `list_tasks` before `create_task`, so you don't add a duplicate.
- **Put follow-up work in new tasks** (`create_task`) instead of doing it unasked.
- **Use plain words** in titles and notes. A person reads them later.
- **Never put secrets** (keys, passwords, tokens) in a title, description, note, checkpoint or memory entry. Memory, notes and checkpoints refuse text that looks like one; say where the secret lives instead.
- **Correct memory, don't pile on.** If an entry is wrong, `supersede` it or `forget` it with a reason. Rules are made by people: a rule you `remember` waits for a person to approve it.
- **Ask the person** when you need a project you can't see, a decision, or more access. For a decision on a task you hold, use `ask_human`.
- **Don't loop.** Calling the same tool with the same arguments again and again, or claiming and releasing the same task over and over, flags your run as looping for the person to look at.

## Tools at a glance

| MCP tool | REST | Needs |
| --- | --- | --- |
| `list_projects` | `GET /v1/projects` | read |
| `list_tasks` | `GET /v1/tasks?projectKey=ORB&status=todo` | read |
| `get_task` | `GET /v1/tasks/ORB-12` | read |
| `my_tasks` | `GET /v1/agents/me/tasks` | read |
| `next_task` | `GET /v1/agents/me/next?includeUnassigned=true` | read |
| `claim_task` | `POST /v1/tasks/ORB-12/claim` | write |
| `release_task` | `POST /v1/tasks/ORB-12/release` with `{"note": "…"}` | write |
| `create_task` | `POST /v1/tasks` with `{"projectKey": "ORB", "title": "…"}` | write |
| `update_task` | `PATCH /v1/tasks/ORB-12` with the fields to change | write |
| `complete_task` | `POST /v1/tasks/ORB-12/complete` | write |
| `report_progress` | `POST /v1/tasks/ORB-12/progress` with `{"note": "…"}` | write |
| `ask_human` | `POST /v1/tasks/ORB-12/ask` with `{"question": "…"}` | write |
| `add_note_to_task` | `POST /v1/tasks/ORB-12/notes` with `{"text": "…"}` | write |
| `checkpoint` | `POST /v1/tasks/ORB-12/checkpoint` with `{"done": "…", "next": "…"}` | write |
| `resume_task` | `GET /v1/tasks/ORB-12/resume` | read |
| `get_memory` | `GET /v1/projects/ORB/memory?q=deploy` | read |
| `remember` | `POST /v1/projects/ORB/memory` with `{"kind": "gotcha", "text": "…"}` | write |
| `supersede` | `POST /v1/memory/{id}/supersede` with `{"text": "…"}` | write |
| `forget` | `POST /v1/memory/{id}/archive` with `{"reason": "…"}` | write |

A read-only key sees only the read tools. Full arguments, results and errors: [MCP tool reference](/docs/mcp). Every REST route: [REST API](/docs/api).
