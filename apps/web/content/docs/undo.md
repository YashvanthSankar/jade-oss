# Undo, receipts and Trash

Nothing in Jade is final. Every change is logged with who made it, and a change can be taken back in one step, even after someone else has touched the same task.

## Change groups

Every change belongs to a **group**: the things that happened together. Adding a task from quick-add is one group. Ask Jade moving eight tasks to Friday is one group. An agent claiming a task is one group.

Undo works on a whole group. It reverses every change in it, as one change of its own, and it is logged like any other change.

| The group did | Undo does |
| --- | --- |
| Changed fields (title, status, date, …) | Puts the old values back |
| Created a task | Moves the task to the Trash |
| Deleted a task | Restores it from the Trash |
| Created a project | Archives the project |

Undoing an undo is a **redo**.

## Receipts

When you change something in the app, a small toast at the bottom says what happened, with **Undo**. It stays while your pointer is over it.

When Ask Jade changes something, its reply carries a **receipt**: a tick, a one-line summary ("Updated 3 tasks: due → 2026-12-11"), the refs it touched (each opens the task) and **Undo**. After Undo the receipt is struck through and offers **Redo**. Receipts stay in the chat, so you can undo something Ask Jade did an hour ago.

## Conflicts

Undo never silently overwrites someone else's work. Before it changes anything, it checks every field the group wrote. If any of them has been changed again since, nothing is undone, and you choose:

- **Keep current**: leave things as they are.
- **Restore**: undo anyway, putting back the values from before the group, over the newer edit.

For example: Ask Jade retitled `ORB-12` to "Ship the onboarding checklist". Then Sam renamed it to "Ship the onboarding checklist v2". Undo on the receipt now shows the conflict on `title`. Keep current leaves Sam's title; Restore puts the original back.

Agents can undo only their own changes, and can't choose Restore.

## The Trash

Deleting a task moves it to the **Trash**. It disappears from every view but is kept for **30 days**, then deleted for good (the server checks every hour). Its history stays in the log.

To bring a task back:

- open **Trash** in the sidebar and press **Restore** on its row; or
- press **Undo** on the toast or receipt of the delete; or
- ask Jade to undo that change; or
- use the API: `GET /v1/trash` lists what's there, and `POST /v1/tasks/ORB-12/restore` brings one back. See the [REST API](/docs/api).

### The Trash view

**Trash**, at the bottom of the sidebar, lists what was deleted or archived in the last 30 days, in projects you can see:

- **Tasks**, each with the days it has left before it is deleted for good.
- **Projects** that were archived. Restore undoes the change that archived it. If someone changed the project since, Jade asks first: **Restore anyway** or **Keep it archived**.
- **Memory** entries that were archived ("forget"). Restore undoes the change that archived it, so the entry gets back exactly the status it had: an agent's rule that a person rejected goes back to **Needs review**, never straight to an approved rule. If someone changed the entry since, Jade asks first, as for projects.

Archived projects and memory entries are never deleted; after 30 days they just leave this list (archived memory is still under **Archived** on the project's Memory page). Every restore shows a receipt with **Undo**. Owners and members can restore; viewers can look.

A task in the Trash can't be edited, claimed or released; those calls answer with the conflict code `in_trash`.

## Undoing an agent's work

Everything an agent does is logged under its key, and the task drawer's history shows it: "Claude · orbit-app set status to in progress". To take an agent's change back today:

- change the task back in the drawer (that is a new change, with its own Undo); or
- call the API: `GET /v1/tasks/ORB-12/activity` shows each change with its `groupId`, and `POST /v1/undo/{groupId}` undoes it, with the same conflict check.

To take back everything one agent did on a task at once, use **Undo run** in [mission control](/docs/mission-control#undo-a-whole-run): it undoes every change of that run (the claim, statuses, edits, new tasks, notes, checkpoints, memory), newest first, with the same conflict check. It never touches code.

If an agent should stop work on a task, **Pause** it in mission control. If it should stop altogether, revoke its key in Settings → Agents & keys. Both take effect on the agent's next request.

Notes, checkpoints and [project memory](/docs/memory) undo the same way. Undoing a note or checkpoint hides it from the timeline (Redo brings it back). Undoing a new memory entry archives it; undoing an edit, an archive or a replacement puts the entry back as it was, with the usual conflict check if someone changed it since.

## Confirm before big changes

Ask Jade can't delete anything, undo something big, or change more than 10 tasks in one reply until you press **Confirm** on the card it shows. See [Ask Jade](/docs/ask-jade#confirm).
