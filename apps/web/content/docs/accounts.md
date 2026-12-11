# Accounts, workspaces and invites

How people sign in to Jade, how a workspace works, and how to bring your team in.

## Signing in

Jade has three ways in. Which ones you see depends on how the server is set up.

| Way | How it works |
| --- | --- |
| Email code | Type your email and Jade sends a six-digit code. It works for 10 minutes, once. No password to remember. |
| Google | **Continue with Google**. Jade uses your Google account's verified email. Shown only when the server has Google set up. |
| Password | For accounts made with a password at first-run setup. On **Sign in with a password** (`/login`). |

A Google account and an email code with the same address reach the **same account**. The first time you use Google, it is linked to the account with that verified email. Jade never links accounts by an address nobody has proven.

### Limits that keep codes safe

- A code lasts 10 minutes and can be used once.
- Five wrong tries and the code stops working. Ask for a new one.
- A code works only in the browser that asked for it (a short-lived cookie remembers which), on any network. Someone else asking for codes for your address can't replace yours or use up its tries.
- Only the newest code that browser was sent works.
- One code a minute and five an hour per address from one network, 50 a day per address in all, and 20 an hour from one network.
- After 30 wrong codes for an address from one browser in a day, that browser can't check codes for it until the next day. After 100 wrong codes for an address from all browsers together, no code is checked for it until the next day. Google and passwords still work.
- The answer to "email me a code" is the same whether or not the address has an account, so nobody can use it to find out who uses Jade.

### Sessions

Every sign-in starts a new session (30 days, renewed as you use Jade). **Log out** ends this browser's session only. **Settings → Account → Sign out everywhere** ends every session on every device, this one included. Agent keys are not sessions: they keep working.

## Workspaces

A workspace holds projects, tasks, agent keys, memory, webhooks and the Ask Jade key. Nothing crosses between workspaces: a person or an agent key in one can't see, change or even detect anything in another.

You can belong to several workspaces: your own, and ones you were invited to. The **workspace switcher** at the top of the sidebar lists them. Switching reloads the app on the other workspace, and any other open Jade tab reloads too.

On the hosted service, **Create a workspace** in the switcher makes a new, empty one that you own.

If you are removed from your last workspace (or leave it), you stay signed in and Jade says you're not in any workspace. On the hosted service you can start a new one from there.

## Signing up (hosted)

On the hosted service, anyone can start: **Start free** on the home page, or `/signup`.

1. Enter your email (or use Google) and type the code.
2. Jade makes your account and a workspace called "Sam's workspace" (your first name, or the part of your email before the @).
3. Name the workspace and make a first project, say **Orbit** with the key **ORB**. Or skip both and do it later.

There is no demo data: your workspace starts with an empty Inbox.

A self-hosted Jade has no public sign-up. The first account is made at [first-run setup](/docs/self-hosting), and everyone else joins by invite.

## Roles

| Role | Can |
| --- | --- |
| Owner | Everything: invite and remove people, change roles, rename the workspace, the Ask Jade key, webhooks, every agent key, private projects. |
| Member | Work on tasks and projects they can see, make their own agent keys. |
| Viewer | Look only. Viewers never change anything, and their agent keys can only read. |

A workspace always keeps at least one owner: the last owner can't leave, be removed or be demoted. Make someone else an owner first.

Private projects are visible only to owners and the people added to them. See [Views](/docs/views).

## Inviting your team

Owners invite people in **Settings → Members**.

1. Type their email, pick **Member** or **Viewer**, and press **Send invite**.
2. They get an email with the subject "You're invited to a workspace on Jade". It shows who invited them ("Invited by: Sam") and the workspace ("Workspace: Orbit team") on their own lines, and a **Join the workspace** button. The link works once, for 7 days.
3. They open it and sign in with Google or an email code **for that same address**. That's it: they're in, and Jade opens the workspace.

Someone already signed in with that address just presses **Join**. Signed in with another address, they're asked to sign out first: an invite only ever works for the address it was sent to.

Invite emails always have the subject "You're invited to a workspace on Jade", with the inviter's name and the workspace name on their own labelled lines. To keep Jade's email trustworthy, a person can send 50 invites a day (10 on their first day), and a workspace 50 a day; resends count. The whole server sends at most 300 invites an hour. If someone who sent invites is removed, leaves, or stops being an owner, their pending invites are withdrawn.

Pending invites are listed under the members with **Resend** (a fresh link and seven more days; the old link stops working) and **Revoke**. Inviting an address that already has an open invite sends a fresh one. Expired, revoked and used links say so plainly.

On a self-hosted Jade, an invite is the only way a new person gets an account (besides first-run setup).

## Removing someone

In **Settings → Members**, an owner presses **Remove** next to a person. At once:

- they lose access: their next request and their open tabs see the workspace is gone;
- their agent keys in this workspace are revoked, and their agents' live runs end;
- they leave any private projects in this workspace.

Their past work stays: tasks they made, notes and the activity history keep their name.

Anyone but the last owner can **Leave** a workspace from the same list.

## Seats

On the hosted service, owners and members are seats; viewers are free. The count is shown under the members list.

## Email

Jade sends three kinds of email, all short and plain, with no tracking: the sign-in code, the invite, and (self-hosted servers only) a note to an address that asked for a code but has no account there. Self-hosters set up email with a [Resend](https://resend.com) key; see [Self-hosting](/docs/self-hosting).
