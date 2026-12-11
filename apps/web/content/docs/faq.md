# FAQ and troubleshooting

Answers to common questions, and what to do when something doesn't work.

## Agents

### My agent only sees one project

A key made for **Chosen projects** reaches exactly the projects it was given, and no others. Projects created later are not added to it on their own. To give an agent more:

1. In **Settings → Agents & keys**, press **Edit** on the agent's key.
2. Tick the projects it should reach, or pick **All projects** so it also gets every project made later, and press **Save changes**.

The key stays the same, so there's nothing to reconnect: the agent sees the new projects on its next request. The row's **Can see** line shows what the key reaches now.

A key also never reaches more than the person who made it. If the missing project is **private** and that person isn't one of its members, the key can't see it either: add that person to the project, or have the owner (who sees every project) make a new key.

### My agent gets `401 unauthorized`

The key is wrong, revoked, or its creator left the workspace. Check that:

- the header is exactly `Authorization: Bearer jade_live_…`, with no quotes or spaces inside the key;
- the key isn't revoked in Settings → Agents & keys;
- the address is right: `https://jade.example.com/mcp` for MCP, `https://jade.example.com/api/v1/…` for REST.

If the server's `AGENT_KEY_PEPPER` was changed, every key stops working. Make new ones.

### My agent gets `forbidden` when it tries to change a task

The key is **Read only**, or the person who made it is now a viewer (their keys become read-only). Create a **Read and write** key. Agents also can't create or change projects or assign anyone: ask a person.

### `claim_task` fails with `claimed`

Another agent holds the task. That's working as intended: call `next_task` for something else. If the other agent's key was revoked or lost the project, the task is free again.

### My agent says it is paused

A person paused its run on that task in [mission control](/docs/mission-control#pause): every call about the task answers `paused: stop work on ORB-12 and wait; call get_task later to check`. Press **Resume** there. Its other tasks were never affected.

### A task my agent claimed went back to the queue

Its claim expired: the agent made no call about the task for the whole claim lease (2 hours by default), so Jade put the task back with a note on its timeline. The owner can change the lease in **Settings → Agents**. An agent that calls `report_progress` or `checkpoint` as it works never runs out.

### `next_task` returns nothing

Nothing is assigned to the key. Assign a task to the agent (pick it in the task drawer, or type `@claude` in quick-add), or call `next_task` with `includeUnassigned: true` so it takes a free to-do task in its projects. Blocked tasks are never offered.

### Claude Code doesn't show the Jade tools

- Run `claude mcp list`. `jade` should be listed and connected.
- Check the URL ends in `/mcp` and the `--header` value starts with `Authorization: Bearer`.
- Start a new session after adding the server.
- A **Read only** key shows only the seven read tools.

### Where did the notes in my task descriptions go?

Agent notes used to be appended to the description as `— Claude · orbit-app, 2026-…: …` paragraphs. They now live on the task's **timeline** in the drawer, and the ones already in descriptions were moved there, with their author and time. The description keeps only the text before the first note. Text typed after the last note moved with that note.

### My agent's rule doesn't show up for other agents

Rules an agent saves wait for a person: open **Needs review** in the sidebar and press **Keep**. Until then they stay out of the memory pack. See [Project memory](/docs/memory#needs-review).

### `remember` says a similar entry exists

Jade found an entry in the project that looks like the same idea, so it saved nothing. Supersede that entry (its id is in the reply) if yours is more correct, or skip. `allowSimilar: true` saves anyway, and a person then sees the two as a possible duplicate.

### I lost an agent key

Jade can't show it again: it stores only a fingerprint. Revoke it and create a new one.

## Ask Jade

### "Add an AI key in Settings to start"

No AI key is set for the workspace. The owner adds one in **Settings → AI**. See [Ask Jade](/docs/ask-jade#set-up-the-key).

### Test connection fails

Read the message; it says what is wrong:

| Message | Fix |
| --- | --- |
| "Your … key was rejected." | Paste the key again. Check it's active and the account has credit. |
| "… doesn't know the model …" | The model id has a typo. Copy it from the provider's model list. |
| "… couldn't use the model …" | The id is wrong for OpenRouter or the custom server, or the model can't call tools. Pick one that supports tool calling. |
| "Jade couldn't reach …" | The base URL is wrong, or the server is down. It should end before `/chat/completions`, e.g. `https://api.together.xyz/v1`. |
| "That base URL points to a private or internal address" | Jade won't call private addresses. Use the provider's public https address. |
| "… is rate limiting this key." | Wait a minute. |
| "… didn't answer in time." | Try again; check the base URL for a custom provider. |

### It asked me to Confirm

Deletes, big undos and changes to more than 10 tasks at once wait for you. Read the card; press **Confirm** to go ahead or **Cancel** to change nothing. Typing "yes" doesn't count.

### Can teammates use Ask Jade?

Yes. Everyone in the workspace uses the owner's key. Each person has their own chat history. Viewers can ask questions but not change anything.

## Tasks

### Quick-add didn't read my date

Jade is careful not to read ordinary words as dates. Bare numbers ("build 3") and "the 15th" are not dates; write `dec 15` or `12/15`. A short day name in the middle of a sentence ("Sat down to …") isn't either; write `on sat` or put it last. See [Quick-add](/docs/quick-add#dates).

### Where did my deleted task go?

To the Trash, for 30 days. Press **Undo** on the toast, ask Jade to undo it, or restore it with `POST /v1/tasks/ORB-12/restore`. See [Trash](/docs/undo#the-trash).

### Undo says the task changed since

Someone (or something) edited the same field after the change you are undoing. Choose **Keep current** to leave their edit, or **Restore** to undo anyway. See [Conflicts](/docs/undo#conflicts).

### Can I invite teammates?

Yes. Owners invite people by email in **Settings → Members**, as a member or a viewer. See [Accounts, workspaces and invites](/docs/accounts#inviting-your-team).

### I didn't get a sign-in code

Check spam, and wait a minute: one code goes out per minute. Only the newest code works, for 10 minutes. On a self-hosted Jade, an address without an account gets a short "no account here" note instead of a code: ask the owner to invite you. If the page says the server can't send email, the person who runs it needs to set up email (`RESEND_API_KEY` and `EMAIL_FROM`).

### The invite link says it has expired

Invite links work for 7 days and once. Ask the owner to press **Resend** in Settings → Members: you get a fresh link.

### It says I'm not in any workspace

You were removed from your last workspace, or left it. You're still signed in. On the hosted service, start a new workspace from that screen; otherwise ask an owner to invite you again.

## Plans and billing

### It says "Free includes 3 projects"

Free counts active projects (archived ones don't count), active agent keys (revoked ones don't) and people. Archive a project, revoke a key, or upgrade to Pro or Team in **Settings → Billing**. [Plans and billing](/docs/billing).

### My agent says the workspace is on the Free plan

The workspace moved to Free (its paid plan ended) and the key belongs to someone who isn't an owner. On Free only owners make changes; everyone else can still read. Ask an owner to upgrade in **Settings → Billing**. Nothing was deleted.

### It says "Pro is for one person"

Pro is one person. **Switch to Team** in Settings → Billing to invite people; viewers are free on Team.

### Do agents count as seats?

No. Agents are never seats. Free allows 2 active agent keys; Pro and Team have no limit.

### How do I cancel?

**Settings → Billing → Cancel plan**, then confirm. Jade keeps the plan until the end of the month you paid for, then the workspace is on Free. Nothing is deleted.

### How do I change my card?

When a payment has failed, Settings → Billing has **Pay now**, which opens Razorpay's page where you can pay with any card. Otherwise Razorpay doesn't let a card be swapped on a running plan: to change your card, cancel and subscribe again.

## Webhooks

### Deliveries fail

Open the webhook's log in **Settings → Webhooks** and look at the error class:

| Class | Means |
| --- | --- |
| `http_status` | Your receiver answered with a non-2xx status. Check its logs. |
| `redirect` | It answered with a redirect. Use the final URL. |
| `timeout` | No answer within 10 seconds. Answer first, then do the work. |
| `dns` | The name doesn't resolve. |
| `connection`, `tls` | Couldn't connect, or the certificate is invalid. |
| `blocked` | The URL points to a private address. Jade won't call it. |

Then press **Send test**. Failed deliveries are retried for up to 24 hours.

### My signature check fails

Verify against the **raw** body bytes, before any JSON parsing, and use the whole `whsec_…` string as the key. If you rotated the secret, update your receiver. Check your server's clock: a timestamp more than 5 minutes off is refused. See [Verify the signature](/docs/webhooks#verify-the-signature).

## Self-hosting

### The deploy stops at preflight

It says why: port 80 or 443 is taken (often nginx or Apache), a firewall blocks them, or the disk is low. It changes nothing. Fix the cause and run it again.

### I lost the setup link

On the server, it's the `SETUP_TOKEN` line in `/opt/jade/.env`. Open `https://jade.example.com/setup?token=<that value>`.

### Everyone got signed out

Sessions belong to the address. After a domain change, everyone signs in again. A restore from a backup can also end newer sessions.

### The AI key stopped working after a move

The key is encrypted with `JADE_MASTER_KEY`. If `.env` was lost or regenerated, paste the AI key again in Settings, rotate each webhook's secret, and make new agent keys.
