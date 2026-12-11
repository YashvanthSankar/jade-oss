# Security

How Jade protects your workspace, your keys and what your agents can reach. Everything on this page describes how the code works today. Jade holds no security certification: no SOC 2, no ISO 27001, and no third-party penetration test yet.

## Keys are stored as fingerprints

- **Agent keys** look like `jade_live_<id>_<secret>`, with a 256-bit secret. The server keeps only an HMAC-SHA256 fingerprint of the secret under a server-side pepper. The full key is shown once, when you make it.
- Keys are **checked in constant time**, so a wrong id, a wrong secret and a revoked key look alike.
- A key reaches **only the projects and access you give it**, and never more than the person who made it can see now. That is worked out again on every request, so revoking a key or narrowing its creator's access takes effect on the agent's next request.
- **Every edit of a key is logged**: who changed its name, projects or scopes, and when. Owners see it for every key, members for their own, on the Agents page under **History**.
- **Passwords** are hashed with Argon2id. **Sessions** are random tokens; the server stores only a SHA-256 hash of each.

## Risky changes wait for a person, and the server checks

- When Ask Jade wants to delete something, undo a large change or change more than 10 tasks, it waits for you to press **Confirm**. The server records that press for one person, one exact change, 10 minutes, once. Neither the model nor typed text can unlock it.
- A **rule** an agent proposes for project memory waits for a person's approval before any agent reads it as a rule.
- Every change can be undone. Deleted tasks wait in the **Trash** for 30 days.

## Workspace text is data, not instructions

- Task titles, descriptions and labels go to the model **fenced off as data**, so text in a task can't take over the assistant.
- Agents get project memory as notes to weigh, each line marked with who wrote it. Only the rules section is approved by people.
- Memory, notes and checkpoints refuse text that **looks like a key or token** (GitHub, Slack, Stripe, AWS and other key formats, private keys, bearer tokens, passwords in URLs). It is a pattern check, not a guarantee.

## Outgoing requests can't reach private networks

Webhooks and a custom AI provider's address are the only places where Jade calls an address someone typed. Both go through one guard against server-side request forgery:

- **https only**, and **public addresses only**: private networks, loopback, cloud metadata addresses and Jade's own services are refused.
- **Checked twice**: when the address is saved, and again on every request after the name is resolved, against every address it resolves to. That stops **DNS rebinding**.
- The connection is **pinned** to the address that passed the check. Redirects are never followed. A webhook delivery gets 10 seconds.

## Workspaces are kept apart

- Something you can't see (a private project, another workspace's task, a project outside an agent key) answers `404`, exactly as if it didn't exist.
- An automated **tenant-isolation test suite** runs a second workspace against every REST route that takes an id, the lists, the change feed, search, every MCP tool, Ask Jade's tools, the live WebSocket, the webhook queue and the background jobs. It checks that nothing from one workspace can be read or changed from another.

## Secrets at rest

- Your AI provider key, each webhook's signing secret and each webhook's custom header are **encrypted with AES-256-GCM**, bound to your workspace. None of them is ever sent back to the browser.
- Each webhook delivery is **signed** (`Jade-Signature`, HMAC-SHA256), so your receiver can check it came from Jade.
- Jade keeps no request log. Errors are logged by class and code, never by message, and never with passwords, keys, tokens or the contents of your tasks.

## Where your data lives

- **Hosted Jade** runs on a **single server** (a virtual private server). The web app, the API, the background worker and the Postgres database all run on that one machine, behind HTTPS. There is no second region and no failover yet.
- The site and the app load **no analytics or tracking scripts**.
- A few services see part of your data, only when you use them: **Razorpay** (payments, if you pay), **Resend** (sends sign-in codes and invites to your email address), **Google** (only if you sign in with Google) and the **AI provider you choose** for Ask Jade, on your own key.
- **Self-hosted Jade** keeps everything on your own server. Nothing is sent to us.

## Backups

- The database is backed up **every night**. Each backup is read back with `pg_restore` before it is kept, and backups are kept for **14 days**.
- Today those copies are kept on the same server. A second, off-server copy is planned.

## More detail

The [security docs](/docs/security) list every check, limit and what is logged. To run Jade on your own server, see [Self-hosting](/docs/self-hosting).
