# Webhooks

Jade can tell another system when a task or a project's memory changes: a chat channel, a deploy script, your own service. Each event is a signed `POST` with a JSON body.

## Set one up

The workspace owner adds webhooks in **Settings → Webhooks**:

1. Enter the **URL** that should receive events (`https://hooks.example.com/jade`).
2. Pick the **events** it wants.
3. Optionally add one **custom header**, such as `Authorization: Bearer …`, if your receiver needs its own token. Put tokens here, not in the URL's `?query`: URLs end up in logs.
4. Save. Jade shows the **signing secret** (`whsec_…`) **once**. Store it with your receiver.
5. Press **Send test** to send a `webhook.test` event right away and see the result. A webhook that is off can't send a test: turn it on first.

To change the URL, the events or the header later, press **Edit** on the webhook's row. The webhook and its secret stay the same. A new URL applies to deliveries still queued too: retries of earlier events go to the new address. The header's value is never shown again: keep it, replace it, or remove it.

A workspace can have up to 20 webhooks. Each one shows its latest delivery, and its log keeps the newest 50: event, status, status code, how long it took and, for a failure, a class like `timeout` or `http_status`. Never a response body.

**Disable** a webhook to stop it: deliveries still queued are cancelled and nothing new is queued. **Rotate** gives it a new secret; the old one stops working at once. **Delete** removes it with its queue and log.

## Events

| Event | Sent when |
| --- | --- |
| `task.created` | A task is created. |
| `task.updated` | Anything about an existing task changes, including a restore from the Trash. |
| `task.completed` | A task moves to **Done**. |
| `task.deleted` | A task is moved to the Trash. A restore comes back as `task.updated`, so subscribe to both if you need to see tasks return. |
| `task.assigned_to_agent` | A task is given to an agent (created for one, assigned to one, or claimed). |
| `task.note_added` | A line is added to a task's [timeline](/docs/checkpoints): a note, a checkpoint, the reason an agent gave when it released the task, a person's answer to an agent's question, or a line Jade writes when a claim expires or a person takes a task back or hands it off ([mission control](/docs/mission-control)). The payload carries the `note`. |
| `memory.created` | A [project memory](/docs/memory) entry is added, by a person, Ask Jade or an agent. An agent's rule arrives with `status` `needs_review`. The payload carries the `memory` entry. |
| `memory.updated` | Anything about an existing memory entry changes: its text, kind or evidence, a person's **Keep**, its status, or an Undo. |
| `memory.status_changed` | An entry's status moves: a rule approved, an entry archived ("forget"), replaced by a newer one (`superseded`), or brought back. Sent together with `memory.updated`. |
| `webhook.test` | You press **Send test**. Can't be subscribed to. |

One change can be several events. Moving a task to Done is `task.updated` **and** `task.completed`; a webhook gets each one it subscribed to, and only those. Subscribe to `task.completed` alone and you get exactly one event per finished task.

Changes by anyone count: people in the app, Ask Jade, and agents.

A note or checkpoint doesn't change the task, so it is `task.note_added`, never `task.updated`. Undoing a note sends nothing.

Memory works the same way. Archiving an entry is `memory.updated` **and** `memory.status_changed`. Replacing one (supersede) is two entries in one change: the new entry's `memory.created`, and the old entry's `memory.updated` and `memory.status_changed` (to `superseded`).

## The request

```http
POST /jade HTTP/1.1
Host: hooks.example.com
Content-Type: application/json
User-Agent: Jade-Webhooks/1
Jade-Event: task.completed
Jade-Delivery: 0f1e2d3c-4b5a-4968-8778-695a4b3c2d1e
Jade-Signature: t=1797064800,v1=5f3c…e9a1
```

| Header | Value |
| --- | --- |
| `Jade-Event` | The event name. |
| `Jade-Delivery` | The delivery's id (a uuid). Retries keep it, so use it to drop duplicates. Same as `id` in the body. |
| `Jade-Signature` | `t=<unix seconds>,v1=<hex HMAC>`. See below. |
| `User-Agent` | `Jade-Webhooks/1` |

> [!NOTE]

## The payload

```json
{
  "id": "0f1e2d3c-4b5a-4968-8778-695a4b3c2d1e",
  "event": "task.completed",
  "createdAt": "2026-12-09T10:40:00.000Z",
  "workspace": { "id": "8f14e45f-ceea-4672-9b1f-2c3e4a5b6c70", "name": "Sam's workspace" },
  "actor": { "type": "agent", "id": "k7m2q9x4c8v3b6n1", "name": "Claude · orbit-app" },
  "task": {
    "id": "1e2d3c4b-5a69-4788-9a0b-c1d2e3f4a5b6",
    "ref": "ORB-12",
    "title": "Fix the login redirect after sign-up",
    "status": "done",
    "priority": 3,
    "due": "2026-12-11",
    "labels": ["auth"],
    "assigneeAgentKeyId": "k7m2q9x4c8v3b6n1",
    "updatedAt": "2026-12-09T10:40:00.000Z",
    "project": { "id": "3c9a7d10-5b2e-4f8a-9c41-6d7e8f901a23", "key": "ORB", "name": "Orbit" }
  },
  "changes": {
    "before": { "status": "in_progress" },
    "after": { "status": "done" }
  }
}
```

A memory event carries the entry instead of a task:

```json
{
  "id": "5a4b3c2d-1e0f-4a9b-8c7d-6e5f4a3b2c1d",
  "event": "memory.status_changed",
  "createdAt": "2026-12-09T11:02:00.000Z",
  "workspace": { "id": "8f14e45f-ceea-4672-9b1f-2c3e4a5b6c70", "name": "Sam's workspace" },
  "actor": { "type": "user", "id": "2b7e1c4d-9a3f-4e6b-8d2c-1f0a9b8c7d6e", "name": "Sam" },
  "task": null,
  "memory": {
    "id": "9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a",
    "workspaceId": "8f14e45f-ceea-4672-9b1f-2c3e4a5b6c70",
    "projectId": "3c9a7d10-5b2e-4f8a-9c41-6d7e8f901a23",
    "kind": "rule",
    "text": "Never push to main directly; open a PR.",
    "status": "active",
    "statusReason": null,
    "source": { "type": "agent", "id": "k7m2q9x4c8v3b6n1", "name": "Claude · orbit-app" },
    "project": { "id": "3c9a7d10-5b2e-4f8a-9c41-6d7e8f901a23", "key": "ORB", "name": "Orbit" }
  },
  "changes": {
    "before": { "status": "needs_review" },
    "after": { "status": "active", "confirmedAt": "2026-12-09T11:02:00.000Z" }
  }
}
```

- `actor.type` is `user` (a person), `ai` (Ask Jade, acting for a person) or `agent` (an agent key). `actor.name` is the person's name, "Ask Jade", or the key's name.
- `task` is the whole task as it stood right after the change (every field of the [task object](/docs/mcp#the-task-object); some are left out above), plus its `project`. It is `null` in a test.
- `changes` lists only the fields that changed, before and after. It comes with every event caused by an update or a restore.
- `memory` comes with `memory.*` events only, and `task` is then `null`. It is the whole entry as it stood right after the change (the [memory entry](/docs/memory)), plus its `project`: `{ "id", "workspaceId", "projectId", "kind", "text", "status", "statusReason", "source", "evidence", "createdAt", "updatedAt", "confirmedAt", "reviewAfter", "supersededBy", "project": { "id", "key", "name" } }`. `changes` comes with `memory.updated` and `memory.status_changed`.
- `note` comes with `task.note_added` only: `{ "id", "kind", "body", "author", "createdAt" }`. `kind` is `note`, `checkpoint` or `system`; a checkpoint's `body` is its Done / Next lines (for example `"Done: Found the cause.\nNext: Write the fix."`); `author` is `{ "type", "id", "name" }` like `actor`.

## Verify the signature

`v1` is HMAC-SHA256, keyed with the webhook's whole secret (the `whsec_…` string, as UTF-8 bytes), over the bytes of `t`, a dot, and the **raw request body**:

```text
v1 = hex( HMAC-SHA256( key = "whsec_…", message = "<t>." + <raw body bytes> ) )
```

To verify a request:

1. Read the **raw body bytes**. Don't parse the JSON and serialise it again: the bytes would change.
2. Refuse a `t` more than **5 minutes** from now. That stops replays.
3. Compute the HMAC and compare it with each `v1` in **constant time**.
4. Answer any **2xx** within **10 seconds**. Do slow work after you answer.

### Node

No dependencies, Node 18 or later:

```js
import { createHmac, timingSafeEqual } from "node:crypto";

/** True when `rawBody` (a Buffer) was signed by Jade with `secret` in the last 5 minutes. */
export function verify(secret, header, rawBody, toleranceSec = 300) {
  let t = null;
  const sigs = [];
  for (const part of (header ?? "").split(",")) {
    const [k, v] = part.trim().split("=", 2);
    if (k === "t" && /^\d+$/.test(v ?? "")) t = Number(v);
    if (k === "v1" && v) sigs.push(v);
  }
  if (t === null || sigs.length === 0 || Math.abs(Date.now() / 1000 - t) > toleranceSec) return false;
  const want = createHmac("sha256", secret).update(`${t}.`).update(rawBody).digest();
  return sigs.some((s) => /^[0-9a-f]{64}$/.test(s) && timingSafeEqual(Buffer.from(s, "hex"), want));
}
```

A receiver with `node:http`. It collects the body as `Buffer` chunks and joins them once, so a multi-byte character split across two chunks stays intact:

```js
import { createServer } from "node:http";

createServer((req, res) => {
  const chunks = [];
  req.on("data", (chunk) => chunks.push(chunk));
  req.on("end", () => {
    const raw = Buffer.concat(chunks);
    if (!verify(process.env.JADE_WEBHOOK_SECRET, req.headers["jade-signature"], raw)) {
      res.writeHead(400).end();
      return;
    }
    res.writeHead(204).end(); // answer first, then work
    const event = JSON.parse(raw.toString("utf8"));
    console.log(event.event, event.task?.ref);
  });
}).listen(4000);
```

With Express, take the raw body for this route only:

```js
app.post("/jade", express.raw({ type: "application/json" }), (req, res) => {
  if (!verify(process.env.JADE_WEBHOOK_SECRET, req.get("jade-signature"), req.body)) return res.sendStatus(400);
  res.sendStatus(204);
  const event = JSON.parse(req.body.toString("utf8"));
  // …
});
```

### Python

Standard library only, Python 3.10 or later:

```python
import hashlib
import hmac
import re
import time


def verify(secret: str, header: str | None, raw_body: bytes, tolerance: int = 300) -> bool:
    """True when raw_body was signed by Jade with secret in the last 5 minutes."""
    t, sigs = None, []
    for part in (header or "").split(","):
        k, _, v = part.strip().partition("=")
        if k == "t" and re.fullmatch(r"[0-9]+", v):  # ASCII digits only
            t = int(v)
        elif k == "v1" and re.fullmatch(r"[0-9a-f]{64}", v):
            sigs.append(bytes.fromhex(v))
    if t is None or not sigs or abs(time.time() - t) > tolerance:
        return False
    want = hmac.new(secret.encode("utf-8"), f"{t}.".encode() + raw_body, hashlib.sha256).digest()
    return any(hmac.compare_digest(want, s) for s in sigs)  # bytes against bytes
```

With Flask, `request.get_data()` is the raw body:

```python
import os
from flask import Flask, abort, request

app = Flask(__name__)


@app.post("/jade")
def jade():
    if not verify(os.environ["JADE_WEBHOOK_SECRET"], request.headers.get("Jade-Signature"), request.get_data()):
        abort(400)
    event = request.get_json()
    print(event["event"], (event.get("task") or {}).get("ref"))
    return "", 204
```

With FastAPI, use `await request.body()`.

## Delivery, retries and order

- **Success** is any `2xx` within 10 seconds. The response body is ignored.
- **Anything else is retried**: other status codes, timeouts, connection and TLS errors. A `3xx` counts as a failure too; redirects are never followed.
- **Backoff**: about 30 seconds after the first failure, doubling each time up to 2 hours between tries, with some jitter.
- **Giving up**: once the next try would be more than **24 hours** after the event, the delivery is marked failed.
- **At least once.** A change that was saved always gets its deliveries, but a delivery can arrive more than once. Drop duplicates by `Jade-Delivery`.
- **Order is not guaranteed.** Deliveries for a webhook go out one at a time, oldest first, but a retry can land after a newer event. Use the delivery id (`Jade-Delivery`, or `id` in the body) to drop duplicates, and compare `task.updatedAt` with what you stored to ignore an older state.

## What Jade will call

Webhook URLs follow the same rules as Ask Jade's custom base URL:

- `https://` only;
- a public address. Private and internal addresses (`10.x`, `172.16–31.x`, `192.168.x`, `127.x`, `localhost`, link-local and cloud metadata addresses) are refused when you save, and checked again on every delivery after looking up the name;
- no username or password in the URL. A `?query` is allowed, but don't put a token there: use the custom header.

The custom header can't replace the headers Jade sets itself (`Content-Type`, `User-Agent`, anything starting with `Jade-`, and transport headers). Its value is stored encrypted, like the secret, and is never shown again.

## Coming

- **GitHub dispatch**: send an event straight to a repository's `repository_dispatch`, so a finished task can start a workflow.
