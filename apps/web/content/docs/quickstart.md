# Quickstart

Create your workspace, add a project, and add your first tasks in plain words. About five minutes.

## 1. Create your workspace

Open your Jade address, for example `https://jade.example.com/setup`. The first person to finish setup becomes the **owner**.

Fill in:

- **Name** and **Email**: how you sign in and how others see you.
- **Password**: at least 12 characters.
- **Workspace name** (optional): defaults to "Sam's workspace".
- **Setup code**: on a server you run yourself, the deploy prints a one-time link with the code in it, like `https://jade.example.com/setup?token=…`. Open that link and the code is filled in. See [Self-hosting](/docs/self-hosting#the-setup-code).

You land on **Today**. Your workspace already has one project, the **Inbox**.

## 2. Make a project

Press **⌘K** (Ctrl-K on Windows and Linux), type `new project` and press Enter.

- **Name**: `Orbit`
- **Key**: `ORB`. 2 to 5 capital letters or digits, starting with a letter. Every task in the project gets a ref from it: `ORB-1`, `ORB-2`, …
- **Colour**: pick one. It marks the project's tasks everywhere.
- **Private**: leave it off. A private project is visible only to the workspace owner and the project's own members. Everyone in the workspace sees the rest.

Make two more the same way: `Lumen` with key `LUM`, and something personal, `Home` with key `HOM`.

## 3. Add tasks in plain words

On **Today**, click the line that says "Add a task in plain words" (or press **C** from anywhere). Type:

```text
orb: ship the onboarding checklist friday high #launch
```

As you type, Jade shows what it understood as chips under the line: the project **Orbit**, the date **Fri 11 Dec**, priority **High**, the label **launch**. Press **Enter**. The task is `ORB-1`, "Ship the onboarding checklist".

A few more to try:

```text
home: call the plumber on mon urgent
renew passport next month
lum: fix the dark mode toggle #ui #bug asap
```

A line with no `project:` prefix goes to the Inbox. The full grammar is on [Quick-add](/docs/quick-add).

## 4. Find and jump with ⌘K

**⌘K** opens one box for everything:

- type part of a task's title or its ref (`ORB-1`) to open it;
- type a project name to go there;
- type an action: "New project", "Switch to Board", "Create an agent key";
- or ask Jade a question.

Keys that work everywhere (not while you are typing in a field):

| Key | Does |
| --- | --- |
| ⌘K / Ctrl-K | Open or close the command menu |
| C | Add a task (focuses quick-add on Today) |
| G then T | Go to Today |
| G then U | Go to Upcoming |
| G then I | Go to Inbox |
| G then P | Pick a project |
| Esc | Close the open panel |

## 5. Open a task

Click any task to open it on the right. Change its title, status, priority, date, labels and description there. Each change saves as you make it and shows a small receipt at the bottom of the screen with **Undo**.

## Next

- Connect a coding agent so it can take tasks: [Connect your agents](/docs/agents).
- Add your AI key so you can ask Jade to do things for you: [Ask Jade](/docs/ask-jade).
- Learn the views: [Views and shortcuts](/docs/views).
