import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MASTER_KEY, PEPPER } from "../auth/auth.test-util.js";
import { createAgentKey } from "../agents/keys.js";
import { tasks, webhookOutbox, webhooks } from "../db/schema.js";
import { applyOps } from "../ops/engine.js";
import { type Api, makeApi } from "../routes/routes.test-util.js";
import type { FetchFunction, Resolver } from "../net/outbound.js";
import {
  attempt,
  BACKOFF_BASE_MS,
  BACKOFF_MAX_MS,
  backoffMs,
  type DeliveryDeps,
  deliverLeased,
  GIVE_UP_AFTER_MS,
  leaseHooks,
  LOG_KEEP,
  pruneLog,
  startDeliveryLoop,
  USER_AGENT,
  webhookFetch,
} from "./deliver.js";
import { eventsFor, memoryEventsFor } from "./events.js";
import { checkWebhookUrl, headerProblem, MAX_HOOKS_PER_WORKSPACE } from "./hooks.js";
import { LEGACY_HEADER_PREFIXES, signatureHeader, verifySignature } from "./signing.js";

// Ruling 43: outgoing webhooks. The outbox is written in the ops transaction; the worker leases hooks and
// sends signed requests through the outbound guard; retries back off to 24 h; the routes are owner-only and
// show the secret once. The concurrent-worker race runs on real Postgres in webhooks.pg.test.ts.

const master = Buffer.from(MASTER_KEY, "base64");
const PUBLIC: Resolver = async () => [{ address: "93.184.216.34", family: 4 }];

interface Sent {
  url: string;
  headers: Record<string, string>;
  body: string;
}

/** A transport that records requests and answers with `status` (or what `reply` returns). */
function receiver(reply: (req: Sent) => Promise<Response> | Response = () => new Response("ok", { status: 200 })) {
  const sent: Sent[] = [];
  const transport: FetchFunction = async (input, init) => {
    const req = { url: String(input), headers: Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>)), body: String(init?.body ?? "") };
    sent.push(req);
    return reply(req);
  };
  return { sent, transport };
}

let api: Api;
const apis: Api[] = [];
let rx: ReturnType<typeof receiver>;
const resolver = { fn: PUBLIC };

async function freshApi(nodeEnv?: string) {
  rx = receiver();
  const a = await makeApi({ nodeEnv, outbound: { resolve: (h) => resolver.fn(h), transport: (i, o) => rx.transport(i, o) } });
  apis.push(a);
  return a;
}
// A fresh PGlite app per test is slow when the whole suite runs in parallel: give setup room.
beforeEach(async () => {
  resolver.fn = PUBLIC;
  api = await freshApi();
}, 30_000);
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
afterAll(async () => {
  for (const a of apis) await a.h.close().catch(() => {});
});

const deps = (over: Partial<DeliveryDeps> = {}): DeliveryDeps => ({
  db: api.h.db,
  masterKey: master,
  nodeEnv: "test",
  resolve: (h) => resolver.fn(h),
  transport: (i, o) => rx.transport(i, o),
  random: () => 0.5, // no jitter: exact backoff
  ...over,
});

/** Leases every due hook and sends one delivery each, like one pass of the worker. */
async function pass(d: DeliveryDeps = deps()) {
  const now = (d.now ?? (() => new Date()))();
  const leased = await leaseHooks(d.db, 50, now);
  const send = webhookFetch(d);
  return Promise.all(leased.map((h) => deliverLeased(d, send, h)));
}

const outbox = (hookId?: string) =>
  api.h.db
    .select()
    .from(webhookOutbox)
    .where(hookId ? eq(webhookOutbox.webhookId, hookId) : undefined)
    .orderBy(webhookOutbox.id);

async function hook(events: string[] = ["task.created", "task.updated", "task.completed", "task.deleted", "task.assigned_to_agent"], extra: Record<string, unknown> = {}) {
  const r = await api.post("owner", "/v1/webhooks", { url: "https://hooks.example.com/jade?src=1", events, ...extra });
  expect(r.status).toBe(201);
  return { id: r.body.webhook.id as string, secret: r.body.secret as string, body: r.body };
}

describe("events", () => {
  it("maps changes: created; updated (+ completed on → done, + assigned_to_agent on an agent assignee); deleted", () => {
    expect(eventsFor({ action: "create", before: null, after: { title: "x", assigneeAgentKeyId: null } })).toEqual(["task.created"]);
    expect(eventsFor({ action: "create", before: null, after: { assigneeAgentKeyId: "k" } })).toEqual(["task.created", "task.assigned_to_agent"]);
    expect(eventsFor({ action: "update", before: { status: "todo" }, after: { status: "done" } })).toEqual(["task.updated", "task.completed"]);
    expect(eventsFor({ action: "update", before: { title: "a" }, after: { title: "b" } })).toEqual(["task.updated"]);
    expect(eventsFor({ action: "update", before: { status: "done" }, after: { status: "done" } })).toEqual(["task.updated"]);
    expect(eventsFor({ action: "update", before: { status: "todo" }, after: { status: "in_progress" } })).toEqual(["task.updated"]);
    expect(eventsFor({ action: "update", before: { assigneeAgentKeyId: null }, after: { assigneeAgentKeyId: "k" } })).toEqual(["task.updated", "task.assigned_to_agent"]);
    expect(eventsFor({ action: "update", before: { assigneeAgentKeyId: "k" }, after: { assigneeAgentKeyId: null } })).toEqual(["task.updated"]);
    expect(eventsFor({ action: "delete", before: { deletedAt: null }, after: { deletedAt: "2026-12-09T00:00:00Z" } })).toEqual(["task.deleted"]);
    expect(eventsFor({ action: "restore", before: { deletedAt: "x" }, after: { deletedAt: null } })).toEqual(["task.updated"]);
  });

  it("each event type reaches only the hooks that subscribe to it, with the full payload", async () => {
    const all = await hook();
    const done = await hook(["task.completed"]);
    const agent = await hook(["task.assigned_to_agent"]);
    const p = await api.project("UNS", { name: "Unsung" });
    const { keyId } = await createAgentKey(api.h.db, api.workspaceId, { name: "Claude", projectIds: [p.id] }, { pepper: PEPPER, createdBy: api.ids.owner });
    const t = await api.task(p.id, "Ship it");
    await api.patch("owner", `/v1/tasks/${t.ref}`, { assigneeAgentKeyId: keyId });
    await api.patch("owner", `/v1/tasks/${t.ref}`, { status: "done" });
    await api.del("owner", `/v1/tasks/${t.ref}`);
    const ev = async (h: string) => (await outbox(h)).map((r) => r.event);
    expect(await ev(all.id)).toEqual(["task.created", "task.updated", "task.assigned_to_agent", "task.updated", "task.completed", "task.deleted"]);
    expect(await ev(done.id)).toEqual(["task.completed"]);
    expect(await ev(agent.id)).toEqual(["task.assigned_to_agent"]);

    const [completed] = await outbox(done.id);
    const payload = completed!.payload as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(payload).toMatchObject({
      id: completed!.deliveryId,
      event: "task.completed",
      workspace: { id: api.workspaceId },
      actor: { type: "user", id: api.ids.owner, name: "Robin" },
      task: { id: t.id, ref: t.ref, title: "Ship it", project: { id: p.id, key: "UNS", name: "Unsung" } },
      changes: { before: { status: "todo" }, after: { status: "done" } },
    });
    expect(typeof payload.workspace.name).toBe("string");
    expect(Date.parse(payload.createdAt)).not.toBeNaN();
    // A create has no `changes`; an agent's change names the agent.
    const [created] = await outbox(all.id);
    expect(created!.payload).not.toHaveProperty("changes");
    const { key } = await createAgentKey(api.h.db, api.workspaceId, { name: "Codex", projectIds: [p.id] }, { pepper: PEPPER, createdBy: api.ids.owner });
    await api.req("/v1/tasks", { body: { projectId: p.id, title: "from agent" }, headers: { authorization: `Bearer ${key}` }, origin: null });
    const last = (await outbox(all.id)).at(-1)!;
    expect((last.payload as { actor: unknown }).actor).toMatchObject({ type: "agent", name: "Codex" });
  });

  it("task.note_added: notes, checkpoints and release reasons reach hooks that ask for it, with the note; the task isn't updated", async () => {
    const notes = await hook(["task.note_added"]);
    const updates = await hook(["task.updated"]);
    const p = await api.project("ORB", { name: "Orbit" });
    const { key } = await createAgentKey(api.h.db, api.workspaceId, { name: "Claude · orbit-app", projectIds: [p.id] }, { pepper: PEPPER, createdBy: api.ids.owner });
    const as = (path: string, body: unknown) => api.req(path, { body, headers: { authorization: `Bearer ${key}` }, origin: null });
    const t = await api.task(p.id, "Fix the login redirect loop");
    const before = (await outbox(updates.id)).length;
    expect((await api.post("owner", `/v1/tasks/${t.ref}/notes`, { text: "Sam: keep the old param for one release." })).status).toBe(201);
    expect((await as(`/v1/tasks/${t.ref}/claim`, {})).status).toBe(200);
    expect((await as(`/v1/tasks/${t.ref}/checkpoint`, { done: "Found the cause.", next: "Write the fix." })).status).toBe(201);
    expect((await as(`/v1/tasks/${t.ref}/release`, { note: "Out of budget; checkpoint saved." })).status).toBe(200);
    const rows = await outbox(notes.id);
    expect(rows.map((r) => r.event)).toEqual(["task.note_added", "task.note_added", "task.note_added"]);
    const sent = rows.map((r) => (r.payload as { note: { kind: string; body: string; author: { type: string; name: string } } }).note);
    expect(sent).toMatchObject([
      { kind: "note", body: "Sam: keep the old param for one release.", author: { type: "user", name: "Robin" } },
      { kind: "checkpoint", body: "Done: Found the cause.\nNext: Write the fix.", author: { type: "agent", name: "Claude · orbit-app" } },
      { kind: "note", body: "Out of budget; checkpoint saved.", author: { type: "agent", name: "Claude · orbit-app" } },
    ]);
    expect(rows[1]!.payload).toMatchObject({ event: "task.note_added", actor: { type: "agent", name: "Claude · orbit-app" }, task: { id: t.id, ref: t.ref, project: { key: "ORB" } } });
    expect(rows[1]!.payload).not.toHaveProperty("changes");
    // The note alone is not a task update: only the claim and the release (status/assignee) are.
    expect((await outbox(updates.id)).length - before).toBe(2);
    // Undo of a note hides it and sends nothing new.
    const added = await api.post("owner", `/v1/tasks/${t.ref}/notes`, { text: "Another note." });
    expect((await api.post("owner", `/v1/undo/${added.body.groupId}`)).status).toBe(200);
    expect(await outbox(notes.id)).toHaveLength(4);
  });

  it("maps memory changes (Task 28): created; updated (+ status_changed when the status moves)", () => {
    expect(memoryEventsFor({ action: "create", before: null, after: { status: "active" } })).toEqual(["memory.created"]);
    expect(memoryEventsFor({ action: "update", before: { text: "a" }, after: { text: "b" } })).toEqual(["memory.updated"]);
    expect(memoryEventsFor({ action: "update", before: { status: "active" }, after: { status: "archived" } })).toEqual(["memory.updated", "memory.status_changed"]);
    expect(memoryEventsFor({ action: "update", before: { status: "needs_review" }, after: { status: "active", confirmedAt: "x" } })).toEqual(["memory.updated", "memory.status_changed"]);
    expect(memoryEventsFor({ action: "update", before: { confirmedAt: null }, after: { confirmedAt: "x" } })).toEqual(["memory.updated"]);
  });

  it("memory.*: create, edit, archive, keep, supersede and an agent's rule reach the hooks that ask, signed like task events", async () => {
    const all = await hook(["memory.created", "memory.updated", "memory.status_changed"]);
    const status = await hook(["memory.status_changed"]);
    const tasksOnly = await hook(["task.created", "task.updated"]);
    const p = await api.project("ORB", { name: "Orbit" });
    const made = await api.post("owner", "/v1/projects/ORB/memory", { kind: "gotcha", text: "Port 3101 must be free before the e2e run." });
    expect(made.status).toBe(201);
    const id = made.body.entry.id as string;
    expect((await api.patch("owner", `/v1/memory/${id}`, { text: "Ports 3100 and 3101 must be free before the e2e run." })).status).toBe(200);
    expect((await api.post("owner", `/v1/memory/${id}/archive`, { reason: "Moved to the README." })).status).toBe(200);
    expect((await api.post("owner", `/v1/memory/${id}/keep`)).status).toBe(200);
    const sup = await api.post("owner", `/v1/memory/${id}/supersede`, { text: "The e2e run picks free ports itself." });
    expect(sup.status).toBe(201);
    const ev = async (h: string) => (await outbox(h)).map((r) => r.event);
    const events = await ev(all.id);
    // create; edit; archive; keep (brings it back)
    expect(events.slice(0, 6)).toEqual(["memory.created", "memory.updated", "memory.updated", "memory.status_changed", "memory.updated", "memory.status_changed"]);
    // supersede, one group: the new entry is created and the old one becomes superseded
    expect(events.slice(6).sort()).toEqual(["memory.created", "memory.status_changed", "memory.updated"]);
    expect(await ev(status.id)).toEqual(["memory.status_changed", "memory.status_changed", "memory.status_changed"]);
    expect(await outbox(tasksOnly.id)).toHaveLength(0);

    const rows = await outbox(all.id);
    const created = rows[0]!.payload as Record<string, unknown>;
    expect(created).toMatchObject({
      id: rows[0]!.deliveryId,
      event: "memory.created",
      workspace: { id: api.workspaceId },
      actor: { type: "user", id: api.ids.owner },
      task: null,
      memory: { id, kind: "gotcha", text: "Port 3101 must be free before the e2e run.", status: "active", project: { id: p.id, key: "ORB", name: "Orbit" } },
    });
    expect(created).not.toHaveProperty("changes");
    expect(rows[1]!.payload).toMatchObject({ event: "memory.updated", changes: { before: { text: "Port 3101 must be free before the e2e run." }, after: { text: "Ports 3100 and 3101 must be free before the e2e run." } } });
    expect(rows[3]!.payload).toMatchObject({ event: "memory.status_changed", memory: { status: "archived", statusReason: "Moved to the README." }, changes: { before: { status: "active" }, after: { status: "archived" } } });

    // An agent's rule waits for review: memory.created with status needs_review; a person's approval is a status change.
    const { key } = await createAgentKey(api.h.db, api.workspaceId, { name: "Claude · orbit-app", projectIds: [p.id] }, { pepper: PEPPER, createdBy: api.ids.owner });
    const rule = await api.req("/v1/projects/ORB/memory", { body: { kind: "rule", text: "Never push to main directly." }, headers: { authorization: `Bearer ${key}` }, origin: null });
    expect(rule.status).toBe(201);
    const ruleId = ((await rule.json()) as { entry: { id: string } }).entry.id;
    const ruleRow = (await outbox(all.id)).at(-1)!;
    expect(ruleRow.payload).toMatchObject({ event: "memory.created", actor: { type: "agent", name: "Claude · orbit-app" }, memory: { kind: "rule", status: "needs_review" } });
    expect((await api.post("owner", `/v1/memory/${ruleId}/keep`)).status).toBe(200);
    expect((await outbox(status.id)).at(-1)!.payload).toMatchObject({ event: "memory.status_changed", memory: { status: "active" }, changes: { before: { status: "needs_review" }, after: { status: "active" } } });

    // Undo of a memory change is a memory.updated too.
    const before = (await outbox(all.id)).length;
    const edit = await api.patch("owner", `/v1/memory/${ruleId}`, { text: "Never push to main; open a PR." });
    expect((await api.post("owner", `/v1/undo/${edit.body.groupId}`)).status).toBe(200);
    expect((await outbox(all.id)).slice(before).map((r) => r.event)).toEqual(["memory.updated", "memory.updated"]);
  });

  it("the outbox is written in the change's own transaction: a failed batch leaves no outbox rows", async () => {
    await hook();
    const p = await api.project("UNS");
    const owner = { type: "user" as const, userId: api.ids.owner!, workspaceId: api.workspaceId, role: "owner" as const };
    const before = (await outbox()).length;
    await expect(
      applyOps(api.h.db, owner, [
        { op: "task.create", projectId: p.id, title: "never" },
        { op: "task.update", id: crypto.randomUUID(), patch: { title: "missing" } },
      ]),
    ).rejects.toThrow();
    expect(await outbox()).toHaveLength(before);
    expect(await api.h.db.select().from(tasks).where(eq(tasks.title, "never"))).toHaveLength(0);
    await applyOps(api.h.db, owner, [{ op: "task.create", projectId: p.id, title: "kept" }]);
    expect(await outbox()).toHaveLength(before + 1);
  });

  it("inactive hooks and workspaces without hooks queue nothing", async () => {
    const p = await api.project("UNS");
    await api.task(p.id);
    expect(await outbox()).toHaveLength(0);
    const h = await hook();
    await api.patch("owner", `/v1/webhooks/${h.id}`, { active: false });
    await api.task(p.id);
    expect(await outbox()).toHaveLength(0);
  });
});

describe("signing", () => {
  it("Jade-Signature is t=<unix>,v1=<hex HMAC-SHA256 of `${t}.${body}`> and verifies", () => {
    const secret = "whsec_test";
    const body = '{"a":1}';
    const t = 1_796_800_000;
    const header = signatureHeader(secret, t, body);
    expect(header).toMatch(/^t=1796800000,v1=[0-9a-f]{64}$/);
    const now = t * 1000;
    expect(verifySignature(secret, header, body, { now })).toBe(true);
    expect(verifySignature(secret, header, '{"a":2}', { now })).toBe(false);
    expect(verifySignature("whsec_other", header, body, { now })).toBe(false);
    expect(verifySignature(secret, header, body, { now: now + 301_000 })).toBe(false);
    expect(verifySignature(secret, "t=abc,v1=00", body, { now })).toBe(false);
    expect(verifySignature(secret, null, body, { now })).toBe(false);
  });
});

describe("delivery", () => {
  it("sends a signed POST the receiver can verify, with the event, delivery id, user agent and custom header", async () => {
    const h = await hook(["task.created"], { header: { name: "Authorization", value: "Bearer rx-token" } });
    const p = await api.project("UNS");
    const t = await api.task(p.id, "Signed");
    expect(await pass()).toEqual(["delivered"]);
    expect(rx.sent).toHaveLength(1);
    const req = rx.sent[0]!;
    expect(req.url).toBe("https://hooks.example.com/jade?src=1");
    const [row] = await outbox(h.id);
    expect(req.headers).toMatchObject({
      "content-type": "application/json",
      "user-agent": USER_AGENT,
      "jade-event": "task.created",
      "jade-delivery": row!.deliveryId,
      authorization: "Bearer rx-token",
    });
    expect(verifySignature(h.secret, req.headers["jade-signature"], req.body)).toBe(true);
    // Ruling 51: the old header names carry identical values during the grace period.
    expect(LEGACY_HEADER_PREFIXES).toContain("steward-"); // rebrand:keep
    for (const old of LEGACY_HEADER_PREFIXES) {
      expect(req.headers[`${old}signature`]).toBe(req.headers["jade-signature"]);
      expect(req.headers[`${old}event`]).toBe("task.created");
      expect(req.headers[`${old}delivery`]).toBe(row!.deliveryId);
    }
    expect(JSON.parse(req.body)).toMatchObject({ id: row!.deliveryId, event: "task.created", task: { ref: t.ref } });
    expect(row).toMatchObject({ status: "delivered", attempts: 1, statusCode: 200, errorClass: null });
    expect(row!.latencyMs).toBeGreaterThanOrEqual(0);
    // Nothing more to send.
    expect(await pass()).toEqual([]);
  });

  it("retries with exponential backoff and jitter (fake clock), then fails after 24 h; one delivery id throughout", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const t0 = new Date("2026-12-09T10:00:00Z");
    vi.setSystemTime(t0);
    rx = receiver(() => new Response("nope", { status: 503 }));
    const h = await hook(["task.created"]);
    const p = await api.project("UNS");
    await api.task(p.id);
    const delays: number[] = [];
    for (let i = 0; i < 40; i++) {
      const before = (await outbox(h.id))[0]!;
      if (before.status !== "pending") break;
      // Not due a millisecond early.
      vi.setSystemTime(new Date(before.nextAttemptAt.getTime() - 1));
      if (i > 0) expect(await pass()).toEqual([]);
      vi.setSystemTime(before.nextAttemptAt);
      await pass();
      const after = (await outbox(h.id))[0]!;
      if (after.status === "pending") delays.push(after.nextAttemptAt.getTime() - before.nextAttemptAt.getTime());
    }
    const [row] = await outbox(h.id);
    expect(row).toMatchObject({ status: "failed", statusCode: 503, errorClass: "http_status" });
    expect(delays.slice(0, 5)).toEqual([BACKOFF_BASE_MS, 2 * BACKOFF_BASE_MS, 4 * BACKOFF_BASE_MS, 8 * BACKOFF_BASE_MS, 16 * BACKOFF_BASE_MS]);
    expect(Math.max(...delays)).toBe(BACKOFF_MAX_MS);
    expect(row!.attempts).toBe(delays.length + 1);
    expect(row!.lastAttemptAt!.getTime() - t0.getTime()).toBeLessThanOrEqual(GIVE_UP_AFTER_MS);
    expect(new Set(rx.sent.map((s) => s.headers["jade-delivery"]))).toEqual(new Set([row!.deliveryId]));
    // Jitter: ±25% around the base.
    expect(backoffMs(1, () => 0)).toBe(0.75 * BACKOFF_BASE_MS);
    expect(backoffMs(1, () => 1)).toBe(1.25 * BACKOFF_BASE_MS);
    expect(backoffMs(30, () => 0.5)).toBe(BACKOFF_MAX_MS);
  });

  it("a retry that then succeeds is delivered; a 3xx is not followed and counts as a failure", async () => {
    let n = 0;
    rx = receiver(() => (++n === 1 ? new Response(null, { status: 302, headers: { location: "https://elsewhere.example" } }) : new Response("ok")));
    const h = await hook(["task.created"]);
    const p = await api.project("UNS");
    await api.task(p.id);
    await pass();
    let [row] = await outbox(h.id);
    expect(row).toMatchObject({ status: "pending", attempts: 1, statusCode: 302, errorClass: "redirect" });
    await pass(deps({ now: () => row!.nextAttemptAt }));
    [row] = await outbox(h.id);
    expect(row).toMatchObject({ status: "delivered", attempts: 2, statusCode: 200, errorClass: null });
    expect(rx.sent).toHaveLength(2);
  });

  it("an attempt has a time limit; network errors are classed, never their messages", async () => {
    const hang: FetchFunction = () => new Promise(() => {});
    expect(await attempt(hang, "https://x.example", { headers: {}, body: "{}" }, 30)).toMatchObject({ ok: false, statusCode: null, errorClass: "timeout" });
    const refused: FetchFunction = async () => {
      throw Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }) });
    };
    expect(await attempt(refused, "https://x.example", { headers: {}, body: "{}" })).toMatchObject({ errorClass: "connection", permanent: false });
    const dns: FetchFunction = async () => {
      throw Object.assign(new Error("no address"), { code: "ENOTFOUND" });
    };
    expect(await attempt(dns, "https://x.example", { headers: {}, body: "{}" })).toMatchObject({ errorClass: "dns" });
  });

  it("deleting a hook or disabling it stops its deliveries", async () => {
    rx = receiver(() => new Response("no", { status: 500 }));
    const a = await hook(["task.created"]);
    const b = await hook(["task.created"]);
    const p = await api.project("UNS");
    await api.task(p.id);
    await pass(); // both fail once and wait for a retry
    expect(rx.sent).toHaveLength(2);
    expect((await api.del("owner", `/v1/webhooks/${a.id}`)).status).toBe(204);
    expect(await outbox(a.id)).toHaveLength(0);
    expect((await api.patch("owner", `/v1/webhooks/${b.id}`, { active: false })).status).toBe(200);
    expect(await outbox(b.id)).toMatchObject([{ status: "failed", errorClass: "disabled" }]);
    const later = new Date(Date.now() + 3600_000);
    expect(await pass(deps({ now: () => later }))).toEqual([]);
    expect(rx.sent).toHaveLength(2);
    // A hook disabled after it was leased sends nothing either.
    const c = await hook(["task.created"]);
    await api.task(p.id);
    const leased = await leaseHooks(api.h.db, 10, new Date());
    await api.h.db.update(webhooks).set({ active: false }).where(eq(webhooks.id, c.id));
    expect(await Promise.all(leased.map((l) => deliverLeased(deps(), webhookFetch(deps()), l)))).toEqual([null]);
    expect(rx.sent).toHaveLength(2);
  });

  it("one delivery in flight per hook: a leased hook is not leased again until its lease is given back", async () => {
    const h = await hook(["task.created"]);
    const p = await api.project("UNS");
    await api.task(p.id, "one");
    await api.task(p.id, "two");
    const now = new Date();
    const first = await leaseHooks(api.h.db, 10, now);
    expect(first.map((x) => x.id)).toEqual([h.id]);
    expect(await leaseHooks(api.h.db, 10, now)).toEqual([]);
    await deliverLeased(deps(), webhookFetch(deps()), first[0]!);
    expect((await leaseHooks(api.h.db, 10, new Date())).map((x) => x.id)).toEqual([h.id]);
    // A lease whose worker died expires.
    const stale = new Date(Date.now() + 61_000);
    expect((await leaseHooks(api.h.db, 10, stale)).map((x) => x.id)).toEqual([h.id]);
  });

  it("keeps the newest 50 finished deliveries per hook", async () => {
    const h = await hook(["task.created"]);
    const rows = Array.from({ length: LOG_KEEP + 7 }, (_, i) => ({
      workspaceId: api.workspaceId,
      webhookId: h.id,
      deliveryId: crypto.randomUUID(),
      event: "task.created",
      payload: { i },
      status: "delivered",
    }));
    await api.h.db.insert(webhookOutbox).values(rows);
    await api.h.db.insert(webhookOutbox).values({ workspaceId: api.workspaceId, webhookId: h.id, deliveryId: crypto.randomUUID(), event: "task.created", payload: {}, nextAttemptAt: new Date(Date.now() + 1e9) });
    await pruneLog(api.h.db, h.id);
    const left = await outbox(h.id);
    expect(left.filter((r) => r.status === "delivered")).toHaveLength(LOG_KEEP);
    expect(left.filter((r) => r.status === "pending")).toHaveLength(1);
    expect((left[0]!.payload as { i: number }).i).toBe(7);
    expect((await api.get("owner", `/v1/webhooks/${h.id}/deliveries`)).body.deliveries).toHaveLength(LOG_KEEP);
  });

  it("the loop delivers as changes arrive, and stop() waits for the delivery in flight", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    rx = receiver(async () => {
      await gate;
      return new Response("ok");
    });
    const h = await hook(["task.created"]);
    const p = await api.project("UNS");
    await api.task(p.id);
    const loop = startDeliveryLoop(deps(), { pollMs: 20 });
    await vi.waitFor(() => expect(rx.sent).toHaveLength(1));
    let stopped = false;
    const stopping = loop.stop().then(() => (stopped = true));
    await new Promise((r) => setTimeout(r, 50));
    expect(stopped).toBe(false);
    release();
    await stopping;
    expect(await outbox(h.id)).toMatchObject([{ status: "delivered" }]);
  });
});

describe("SSRF guard", () => {
  it("refuses private, metadata and non-https URLs at create (text and DNS)", async () => {
    const prod = await freshApi("production");
    for (const url of ["http://169.254.169.254/latest/meta-data", "https://10.0.0.5/x", "ftp://example.com/x", "https://user:pw@example.com/x", "https://api/x", "https://example.com/x#frag"]) {
      const r = await (url.startsWith("https://10.") ? prod : api).post("owner", "/v1/webhooks", { url, events: ["task.created"] });
      expect(r.status, url).toBe(400);
      expect(r.body.issues).toEqual(["url"]);
      expect(r.body.message).not.toContain(url);
    }
    expect((await prod.post("owner", "/v1/webhooks", { url: "http://hooks.example.com/x", events: ["task.created"] })).status).toBe(400);
    expect((await prod.post("owner", "/v1/webhooks", { url: "https://localhost/x", events: ["task.created"] })).status).toBe(400);
    resolver.fn = async () => [{ address: "10.1.2.3", family: 4 }];
    const viaDns = await prod.post("owner", "/v1/webhooks", { url: "https://rebind.example.com/x", events: ["task.created"] });
    expect(viaDns).toMatchObject({ status: 400, body: { issues: ["url"] } });
    expect(await prod.h.db.select().from(webhooks)).toHaveLength(0);
    // In dev and test a local receiver is fine.
    expect(checkWebhookUrl("http://127.0.0.1:4555/hook", "development")).toMatchObject({ ok: true });
    expect(checkWebhookUrl("http://127.0.0.1:4555/hook", "production")).toMatchObject({ ok: false });
  }, 30_000);

  it("refuses a private address at delivery (DNS changed since create), without sending, and in Send test", async () => {
    api = await freshApi("production");
    const h = await hook(["task.created"]);
    resolver.fn = async () => [{ address: "169.254.169.254", family: 4 }];
    const p = await api.project("UNS");
    await api.task(p.id);
    expect(await pass(deps({ nodeEnv: "production" }))).toEqual(["failed"]);
    expect(await outbox(h.id)).toMatchObject([{ status: "failed", errorClass: "blocked", statusCode: null, attempts: 1 }]);
    const test = await api.post("owner", `/v1/webhooks/${h.id}/test`);
    expect(test.body.delivery).toMatchObject({ status: "failed", errorClass: "blocked" });
    expect(rx.sent).toHaveLength(0);
  }, 30_000);
});

describe("routes", () => {
  it("owner only: members, viewers, agent keys and anonymous callers get nothing", async () => {
    const h = await hook();
    const p = await api.project("UNS");
    const { key } = await createAgentKey(api.h.db, api.workspaceId, { name: "Claude", projectIds: [p.id] }, { pepper: PEPPER, createdBy: api.ids.owner });
    const calls: [string, string, unknown?][] = [
      ["GET", "/v1/webhooks"],
      ["POST", "/v1/webhooks", { url: "https://x.example.com", events: ["task.created"] }],
      ["PATCH", `/v1/webhooks/${h.id}`, { active: false }],
      ["POST", `/v1/webhooks/${h.id}/rotate`, {}],
      ["POST", `/v1/webhooks/${h.id}/test`, {}],
      ["GET", `/v1/webhooks/${h.id}/deliveries`],
      ["DELETE", `/v1/webhooks/${h.id}`],
    ];
    for (const [method, path, body] of calls) {
      expect((await api.call("member", method, path, body)).status, `member ${method} ${path}`).toBe(403);
      expect((await api.call("viewer", method, path, body)).status, `viewer ${method} ${path}`).toBe(403);
      expect((await api.call("anon", method, path, body)).status, `anon ${method} ${path}`).toBe(401);
      const r = await api.req(path, { method, body, headers: { authorization: `Bearer ${key}` }, origin: null });
      expect(r.status, `agent ${method} ${path}`).toBe(403);
    }
    expect(await api.h.db.select().from(webhooks)).toHaveLength(1);
    expect(rx.sent).toHaveLength(0);
  });

  it("the secret is shown once at create and rotate; never listed, returned, stored in the clear, or logged", async () => {
    const logs: string[] = [];
    for (const m of ["log", "error", "warn", "info"] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void logs.push(a.map(String).join(" ")));
    const h = await hook(["task.created"], { header: { name: "X-Token", value: "hdr-value-123" } });
    expect(h.secret).toMatch(/^whsec_[A-Za-z0-9_-]{43}$/);
    expect(h.body.webhook).toMatchObject({ host: "hooks.example.com", headerName: "X-Token", active: true, lastDelivery: null });
    const p = await api.project("UNS");
    await api.task(p.id);
    rx = receiver(() => new Response("no", { status: 500 }));
    await pass(deps({ log: (l) => logs.push(l) }));
    await api.post("owner", `/v1/webhooks/${h.id}/test`);
    const texts = [
      JSON.stringify((await api.get("owner", "/v1/webhooks")).body),
      JSON.stringify((await api.patch("owner", `/v1/webhooks/${h.id}`, { events: ["task.created", "task.deleted"] })).body),
      JSON.stringify((await api.get("owner", `/v1/webhooks/${h.id}/deliveries`)).body),
      JSON.stringify(await api.h.db.select().from(webhooks)),
      JSON.stringify(await outbox()),
      logs.join("\n"),
    ];
    for (const t of texts) {
      expect(t).not.toContain(h.secret);
      expect(t).not.toContain(h.secret.slice(6));
      expect(t).not.toContain("hdr-value-123");
    }
    expect(logs.join("\n")).not.toContain("hooks.example.com");
    const rot = await api.post("owner", `/v1/webhooks/${h.id}/rotate`);
    expect(rot.headers.get("cache-control")).toBe("no-store");
    expect(rot.body.secret).toMatch(/^whsec_/);
    expect(rot.body.secret).not.toBe(h.secret);
    // The new secret signs from now on; the old one no longer verifies.
    rx = receiver();
    await api.post("owner", `/v1/webhooks/${h.id}/test`);
    const sig = rx.sent[0]!.headers["jade-signature"];
    expect(verifySignature(rot.body.secret, sig, rx.sent[0]!.body)).toBe(true);
    expect(verifySignature(h.secret, sig, rx.sent[0]!.body)).toBe(false);
  });

  it("Send test delivers a signed webhook.test now, logs it, and shows on the list", async () => {
    const h = await hook(["task.completed"]);
    const r = await api.post("owner", `/v1/webhooks/${h.id}/test`);
    expect(r.status).toBe(200);
    expect(r.body.delivery).toMatchObject({ event: "webhook.test", status: "delivered", attempts: 1, statusCode: 200, errorClass: null });
    expect(rx.sent).toHaveLength(1);
    const body = JSON.parse(rx.sent[0]!.body);
    expect(body).toMatchObject({ id: r.body.delivery.id, event: "webhook.test", task: null, actor: { type: "user", name: "Robin" } });
    expect(rx.sent[0]!.headers["jade-event"]).toBe("webhook.test");
    expect(verifySignature(h.secret, rx.sent[0]!.headers["jade-signature"], rx.sent[0]!.body)).toBe(true);
    const list = await api.get("owner", "/v1/webhooks");
    expect(list.body.webhooks[0].lastDelivery).toMatchObject({ status: "delivered", statusCode: 200, event: "webhook.test" });
    const log = await api.get("owner", `/v1/webhooks/${h.id}/deliveries`);
    expect(log.body.deliveries).toHaveLength(1);
    expect(Object.keys(log.body.deliveries[0]).sort()).toEqual(["attempts", "createdAt", "errorClass", "event", "id", "lastAttemptAt", "latencyMs", "nextAttemptAt", "status", "statusCode"]);
    // Ten a minute.
    for (let i = 0; i < 9; i++) await api.post("owner", `/v1/webhooks/${h.id}/test`);
    expect((await api.post("owner", `/v1/webhooks/${h.id}/test`)).status).toBe(429);
  });

  it("validates events, custom headers and ids; unknown or other-workspace hooks are 404", async () => {
    expect((await api.post("owner", "/v1/webhooks", { url: "https://x.example.com", events: [] })).status).toBe(400);
    expect((await api.post("owner", "/v1/webhooks", { url: "https://x.example.com", events: ["task.exploded"] })).status).toBe(400);
    const oldNames = LEGACY_HEADER_PREFIXES.flatMap((p) => [`${p}signature`, `${p}x`]);
    for (const name of ["Jade-Signature", ...oldNames, "Content-Type", "Host", "bad name", ""]) {
      const r = await api.post("owner", "/v1/webhooks", { url: "https://x.example.com", events: ["task.created"], header: { name, value: "v" } });
      expect(r.status, name).toBe(400);
    }
    expect((await api.post("owner", "/v1/webhooks", { url: "https://x.example.com", events: ["task.created"], header: { name: "X-A", value: "a\r\nb" } })).status).toBe(400);
    expect(headerProblem("Authorization", "Bearer x")).toBeNull();
    expect((await api.patch("owner", `/v1/webhooks/${crypto.randomUUID()}`, { active: false })).status).toBe(404);
    expect((await api.post("owner", "/v1/webhooks/not-a-uuid/test")).status).toBe(404);
    const h = await hook(["task.created"]);
    const removed = await api.patch("owner", `/v1/webhooks/${h.id}`, { header: null });
    expect(removed.body.webhook.headerName).toBeNull();
    const [row] = await api.h.db.select().from(webhooks).where(and(eq(webhooks.id, h.id)));
    expect(row!.headerCiphertext).toBeNull();
  });

  it("Send test respects a hook that is off: 409 disabled, nothing sent or logged; on again, it sends", async () => {
    const h = await hook(["task.completed"]);
    expect((await api.patch("owner", `/v1/webhooks/${h.id}`, { active: false })).status).toBe(200);
    const r = await api.post("owner", `/v1/webhooks/${h.id}/test`);
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ error: "conflict", code: "disabled" });
    expect(rx.sent).toHaveLength(0);
    expect(await outbox(h.id)).toHaveLength(0);
    await api.patch("owner", `/v1/webhooks/${h.id}`, { active: true });
    expect((await api.post("owner", `/v1/webhooks/${h.id}/test`)).status).toBe(200);
    expect(rx.sent).toHaveLength(1);
  });

  it("edits the URL, events and header in place: same hook, same secret", async () => {
    const h = await hook(["task.created"], { header: { name: "X-Token", value: "one" } });
    const r = await api.patch("owner", `/v1/webhooks/${h.id}`, { url: "https://other.example.com/in", events: ["task.deleted", "task.updated"], header: { name: "Authorization", value: "Bearer two" } });
    expect(r.status).toBe(200);
    expect(r.body.webhook).toMatchObject({ id: h.id, url: "https://other.example.com/in", host: "other.example.com", events: ["task.deleted", "task.updated"], headerName: "Authorization" });
    // Leaving header out keeps it.
    expect((await api.patch("owner", `/v1/webhooks/${h.id}`, { events: ["task.created"] })).body.webhook.headerName).toBe("Authorization");
    await api.post("owner", `/v1/webhooks/${h.id}/test`);
    expect(rx.sent[0]!.url).toBe("https://other.example.com/in");
    expect(rx.sent[0]!.headers.authorization).toBe("Bearer two");
    expect(verifySignature(h.secret, rx.sent[0]!.headers["jade-signature"], rx.sent[0]!.body)).toBe(true);
    expect((await api.patch("owner", `/v1/webhooks/${h.id}`, { url: "https://169.254.169.254/x" })).status).toBe(400);
    expect(await api.h.db.select().from(webhooks)).toHaveLength(1);
  });

  it("caps a workspace at 20 hooks, checked inside the create's transaction", async () => {
    for (let i = 0; i < MAX_HOOKS_PER_WORKSPACE - 1; i++) await hook(["task.created"]);
    const tries = await Promise.all([0, 1, 2].map(() => api.post("owner", "/v1/webhooks", { url: "https://hooks.example.com/x", events: ["task.created"] })));
    expect(tries.map((t) => t.status).sort()).toEqual([201, 400, 400]);
    expect(tries.find((t) => t.status === 400)!.body.message).toBe("A workspace can have up to 20 webhooks.");
    expect(await api.h.db.select().from(webhooks)).toHaveLength(MAX_HOOKS_PER_WORKSPACE);
  });
});
