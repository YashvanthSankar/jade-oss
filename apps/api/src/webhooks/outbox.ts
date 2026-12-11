import type { Actor } from "@jade/core";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { agentKeys, memoryEntries, projects, tasks, users, webhookOutbox, webhooks, workspaces } from "../db/schema.js";
import type { MemoryChange, NoteChange, TaskChange } from "../ops/context.js";
import { memoryJson, toTask } from "../ops/serialize.js";
import { eventsFor, memoryEventsFor, type WebhookPayload } from "./events.js";

/** The NOTIFY channel that wakes the worker's delivery loop when the outbox gets rows. */
export const WEBHOOK_CHANNEL = "jade_webhooks";

type Tx = Pick<Db, "select" | "insert" | "execute">;

/** Who made a change, as a hook sees it: a person, Ask Jade (for a person), or an agent key, with a name. */
export async function actorView(tx: Pick<Db, "select">, actor: Actor): Promise<WebhookPayload["actor"]> {
  if (actor.type === "agent") {
    const [k] = await tx.select({ name: agentKeys.name }).from(agentKeys).where(eq(agentKeys.keyId, actor.keyId));
    return { type: "agent", id: actor.keyId, name: k?.name ?? "Agent" };
  }
  if (actor.type === "ai") return { type: "ai", id: actor.userId, name: "Ask Jade" };
  const [u] = await tx.select({ name: users.name }).from(users).where(eq(users.id, actor.userId));
  return { type: "user", id: actor.userId, name: u?.name ?? "Someone" };
}

export async function workspaceView(tx: Pick<Db, "select">, workspaceId: string): Promise<WebhookPayload["workspace"]> {
  const [w] = await tx.select({ id: workspaces.id, name: workspaces.name }).from(workspaces).where(eq(workspaces.id, workspaceId));
  return { id: workspaceId, name: w?.name ?? "" };
}

/**
 * Writes the webhook outbox for one change group, inside the group's transaction (so a change that rolls
 * back leaves no delivery, and one that commits always has its deliveries: at-least-once). One row per
 * (active hook, event it subscribes to, task change). The payload is fixed now: the task as it stands at the
 * end of the group, with its ref and project, and the changed fields for updates. Memory entry changes (Task 28) work
 * the same way, with the entry as it stands at the end of the group. Writes nothing (and costs one indexed query) when
 * the workspace has no active hooks.
 */
export async function enqueueWebhooks(tx: Tx, actor: Actor, changes: TaskChange[], now: Date, notes: NoteChange[] = [], memory: MemoryChange[] = []): Promise<number> {
  if (!changes.length && !notes.length && !memory.length) return 0;
  const hooks = await tx
    .select({ id: webhooks.id, events: webhooks.events })
    .from(webhooks)
    .where(and(eq(webhooks.workspaceId, actor.workspaceId), eq(webhooks.active, true)));
  if (!hooks.length) return 0;
  const wanted = changes.map((c) => ({ c, events: eventsFor(c).filter((e) => hooks.some((h) => h.events.includes(e))) })).filter((x) => x.events.length);
  const noteHooks = hooks.filter((h) => h.events.includes("task.note_added"));
  const wantedNotes = noteHooks.length ? notes : [];
  const wantedMemory = memory.map((c) => ({ c, events: memoryEventsFor(c).filter((e) => hooks.some((h) => h.events.includes(e))) })).filter((x) => x.events.length);
  if (!wanted.length && !wantedNotes.length && !wantedMemory.length) return 0;

  const ids = [...new Set([...wanted.map((x) => x.c.taskId), ...wantedNotes.map((n) => n.taskId)])];
  const rows = ids.length
    ? await tx
        .select({ t: tasks, key: projects.key, name: projects.name })
        .from(tasks)
        .innerJoin(projects, eq(projects.id, tasks.projectId))
        .where(inArray(tasks.id, ids))
    : [];
  const byId = new Map(rows.map((r) => [r.t.id, { ...toTask(r.t, r.key), project: { id: r.t.projectId, key: r.key, name: r.name } }]));
  const workspace = await workspaceView(tx, actor.workspaceId);
  const who = await actorView(tx, actor);
  const createdAt = now.toISOString();

  const values: (typeof webhookOutbox.$inferInsert)[] = [];
  for (const { c, events } of wanted) {
    const task = byId.get(c.taskId);
    if (!task) continue; // not possible inside the transaction that just wrote it; never send a half payload
    const changed = c.action === "update" || c.action === "restore" ? { changes: { before: c.before ?? {}, after: c.after } } : {};
    for (const event of events) {
      for (const h of hooks.filter((x) => x.events.includes(event))) {
        const deliveryId = crypto.randomUUID();
        const payload: WebhookPayload = { id: deliveryId, event, createdAt, workspace, actor: who, task, ...changed };
        values.push({ workspaceId: actor.workspaceId, webhookId: h.id, deliveryId, event, payload, nextAttemptAt: now, createdAt: now });
      }
    }
  }
  for (const { taskId, note: n } of wantedNotes) {
    const task = byId.get(taskId);
    if (!task) continue;
    const author = n.author as NonNullable<WebhookPayload["note"]>["author"];
    const note: WebhookPayload["note"] = { id: String(n.id), kind: n.kind as "note", body: String(n.body), author: { type: author.type, id: author.id, name: author.name }, createdAt: String(n.createdAt) };
    for (const h of noteHooks) {
      const deliveryId = crypto.randomUUID();
      const payload: WebhookPayload = { id: deliveryId, event: "task.note_added", createdAt, workspace, actor: who, task, note };
      values.push({ workspaceId: actor.workspaceId, webhookId: h.id, deliveryId, event: "task.note_added", payload, nextAttemptAt: now, createdAt: now });
    }
  }
  if (wantedMemory.length) {
    const entryIds = [...new Set(wantedMemory.map((x) => x.c.entryId))];
    const entries = await tx
      .select({ m: memoryEntries, key: projects.key, name: projects.name })
      .from(memoryEntries)
      .innerJoin(projects, eq(projects.id, memoryEntries.projectId))
      .where(inArray(memoryEntries.id, entryIds));
    const entryById = new Map(entries.map((r) => [r.m.id, { ...memoryJson(r.m), project: { id: r.m.projectId, key: r.key, name: r.name } }]));
    for (const { c, events } of wantedMemory) {
      const entry = entryById.get(c.entryId);
      if (!entry) continue;
      const changed = c.action === "create" ? {} : { changes: { before: c.before ?? {}, after: c.after } };
      for (const event of events) {
        for (const h of hooks.filter((x) => x.events.includes(event))) {
          const deliveryId = crypto.randomUUID();
          const payload: WebhookPayload = { id: deliveryId, event, createdAt, workspace, actor: who, task: null, memory: entry as unknown as WebhookPayload["memory"], ...changed };
          values.push({ workspaceId: actor.workspaceId, webhookId: h.id, deliveryId, event, payload, nextAttemptAt: now, createdAt: now });
        }
      }
    }
  }
  if (!values.length) return 0;
  // In chunks: one statement has at most 65535 parameters (200 ops × 20 hooks × 2 events would pass that).
  for (let i = 0; i < values.length; i += 1000) await tx.insert(webhookOutbox).values(values.slice(i, i + 1000));
  await tx.execute(sql`select pg_notify(${WEBHOOK_CHANNEL}, '')`);
  return values.length;
}
