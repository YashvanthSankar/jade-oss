# Views and keyboard shortcuts

Jade has three views across all your projects, one view per project, and a board for any of them. Everything is reachable from the keyboard.

## Today

What needs you now, across every project:

- open tasks due **today or earlier** (late ones are marked in red);
- anything **in progress**, whatever its date;
- anything **blocked**, so it isn't forgotten.

Tasks are grouped by project, the Inbox last. Inside a group: blocked first, then by due date, then by priority, then by ref.

Under the list, **Done today** shows what was finished today, and the bar at the top shows how much of today's list is done. Quick-add sits at the top of Today.

## Upcoming

Every open task with a date **after today**, one group per day in date order. Use it to see the week ahead. A task can be on both Today and Upcoming (in progress with a later date, say).

## Inbox

The project every workspace starts with. Tasks you add without a `project:` prefix land here. Move them to a real project from the task drawer, by dragging them on the Board, or by asking Jade ("move my inbox tasks about the launch to Orbit").

## Projects

Each project has its own page at `/p/ORB`, listed under **Projects** in the sidebar with its count of open tasks. The line under the title sums it up: "2 late · 7 open · 3 with Claude."

Under the title, **Tasks** and **Memory** switch between the project's tasks and its [memory](/docs/memory) (`/p/ORB/memory`): the rules, decisions and gotchas its agents read before they start. **Needs review** appears in the sidebar when memory waits for you.

Private projects are seen only by the workspace owner and the project's own members. An archived project leaves the sidebar; its tasks stay readable.

## Board

Today, Inbox and every project can switch between **List** and **Board** (the control at the top right, or ⌘K → "Switch to Board"). Jade remembers the choice for each view on this device.

The Board has four columns: **To do**, **In progress**, **Blocked** and **Done**. **Backlog** (with cancelled tasks at its foot) is a fifth column behind the "Backlog · N" toggle.

Drag a card to change its status, or up and down to change its order. With the keyboard: focus a card, press **Space** to lift it, use the arrow keys, and **Space** again to drop it. **Esc** cancels the drag. **Enter** opens the card.

## The task drawer

Click a task (or press Enter on it) to open the drawer. Everything about the task is editable there: title, status, priority, due date, labels, description, links, project and who it is assigned to. The drawer also shows the task's recent history: who changed what, people and agents alike.

A task is assigned to **one** person or **one** agent at a time. When an agent is working on a task, the row says "Claude is working".

## Agents at work

The card at the foot of the sidebar shows which agents are working right now (an agent counts as working for 5 minutes after its last change) and their latest moves: "Completed ORB-12", "Claimed LUM-4". Click it, or **Mission control** in the sidebar, for [mission control](/docs/mission-control): every agent on a task, what it is doing, its questions for you, and Pause, Take back, Hand off and Undo run. The sidebar says how many runs need you (a question, a loop). The [Agents page](/docs/agents) has the full list of keys.

In the task drawer, the agent's live run sits on top of the timeline, and its claim, progress lines, questions, pauses and the memory it wrote are part of the timeline.

Changes from other people and agents appear live, without a reload.

## Keyboard shortcuts

Shortcuts never fire while you are typing in a field.

| Key | Does |
| --- | --- |
| ⌘K (Ctrl-K) | Open or close the command menu: search tasks, jump to a project, run an action, or ask Jade |
| C | Add a task: focuses quick-add (on Today) |
| G then T | Go to Today |
| G then U | Go to Upcoming |
| G then I | Go to Inbox |
| G then P | Pick a project (opens ⌘K on your projects) |
| Esc | Close the open panel, sheet or menu |
| Enter | Open the focused task; add the task in quick-add |
| Space, arrows | Lift, move and drop a card on the Board |

Press **G**, then the second key within about a second.

## The command menu

⌘K is one box for everything:

- **Tasks**: type words from a title, or a ref like `ORB-12`.
- **Projects**: type a project name to go there.
- **Actions**: New task, New project, Switch to Board or List, Create an agent key.
- **Go to**: Today, Upcoming, Inbox, Agents, Settings.
- **Ask Jade**: whatever you typed is always offered as "Ask …", which sends it to [Ask Jade](/docs/ask-jade).

## Light and dark

Settings → **Appearance** switches between Light and Dark. The choice is remembered on this device; until you choose, Jade follows your system setting.

## On a phone

The same app works on a phone. The sidebar sits behind the menu button, Ask Jade behind the button at the top, and they and the task drawer open as sheets. Swipe a sheet away, or press Esc, to close it.
