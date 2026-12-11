import {
  type Actor,
  CLAIM_CYCLE_WINDOW_MS,
  CLAIM_CYCLES,
  clientLabel,
  LEASE_DEFAULT_MINUTES,
  minutesText,
  type RunMeta,
  type RunOutcome,
} from "@jade/core";
import { and, count, eq, gt, isNull, max, sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { activity, agentKeys, agentRunEvents, agentRuns, users, workspaces } from "../db/schema.js";
import { actorColumns } from "./access.js";
import type { Ctx } from "./context.js";
import { conflict } from "./errors.js";
import type { TaskJson } from "./serialize.js";

/**
 * Agent runs (Task 25, spec Part B): the lifecycle, inside the caller's transaction (which holds the workspace
 * lock). A run starts on a claim and ends when the task is completed, released, cancelled, deleted, reassigned,
 * taken back, handed off, or its claim lease lapses. Every change to a run writes one activity row (entity "run",
 * its own change group, never undoable) so it reaches the change feed and the WebSocket like any change.
 */

export type RunRow = typeof agentRuns.$inferSelect;
export type EventKind = (typeof agentRunEvents.$inferInsert)["kind"];
/** Who did something to a run: a person, the agent, or Jade itself (a lease expiry). */
export interface RunBy {
  type: "user" | "agent" | "system";
  id: string | null;
  name: string;
}

/** The workspace's claim lease, in minutes (owner setting; 2 hours by default). */
export async function leaseMinutes(tx: Db, workspaceId: string): Promise<number> {
  const [w] = await tx.select({ m: workspaces.claimLeaseMinutes }).from(workspaces).where(eq(workspaces.id, workspaceId));
  return w?.m ?? LEASE_DEFAULT_MINUTES;
}

export const leaseUntil = (now: Date, minutes: number) => new Date(now.getTime() + minutes * 60_000);

/** The key's live run on a task, if any. */
export async function liveRun(tx: Db, keyId: string, taskId: string): Promise<RunRow | null> {
  const [r] = await tx
    .select()
    .from(agentRuns)
    .where(and(eq(agentRuns.agentKeyId, keyId), eq(agentRuns.taskId, taskId), isNull(agentRuns.endedAt)));
  return r ?? null;
}

/** A live, unpaused run whose claim lease has passed: its claim no longer holds the task. */
export const leaseLapsed = (r: Pick<RunRow, "endedAt" | "pausedAt" | "leaseExpiresAt">, now: Date) =>
  !r.endedAt && !r.pausedAt && r.leaseExpiresAt.getTime() <= now.getTime();

/** True when this key's claim on the task has lapsed (its live run's lease passed and nobody paused it). */
export async function claimLapsed(tx: Db, keyId: string, taskId: string, now: Date): Promise<boolean> {
  const r = await liveRun(tx, keyId, taskId);
  return !!r && leaseLapsed(r, now);
}

/**
 * One activity row for a run change, in a change group of its own (a run is never undone), then a NOTIFY so open
 * tabs hear of it. Inside an ops group (`ctx`) the group's own NOTIFY covers it. The caller holds the workspace lock.
 */
export async function logRun(tx: Db, actor: Actor, run: RunRow, action: "create" | "update", ctx?: Ctx): Promise<void> {
  const [row] = await tx
    .insert(activity)
    .values({
      workspaceId: run.workspaceId,
      groupId: crypto.randomUUID(),
      ...actorColumns(actor),
      entityType: "run",
      entityId: run.id,
      action,
      before: null,
      after: { state: run.state, outcome: run.outcome, taskId: run.taskId },
    })
    .returning({ id: activity.id });
  if (ctx) ctx.lastActivityId = Math.max(ctx.lastActivityId ?? 0, row!.id);
  else await tx.execute(sql`select pg_notify('jade', ${`${run.workspaceId}:${row!.id}`})`);
}

export async function addEvent(tx: Db, run: Pick<RunRow, "id" | "workspaceId" | "taskId">, kind: EventKind, by: RunBy, body: string | null, data: Record<string, unknown> | null, at: Date): Promise<void> {
  await tx.insert(agentRunEvents).values({
    workspaceId: run.workspaceId,
    runId: run.id,
    taskId: run.taskId,
    kind,
    body,
    data,
    actorType: by.type,
    actorId: by.id,
    actorName: by.name,
    createdAt: at,
  });
}

/** Who an actor is, by name, for run events. */
export async function byOf(tx: Db, actor: Actor): Promise<RunBy> {
  if (actor.type === "agent") {
    const [k] = await tx.select({ name: agentKeys.name }).from(agentKeys).where(eq(agentKeys.keyId, actor.keyId));
    return { type: "agent", id: actor.keyId, name: k?.name ?? "Agent" };
  }
  const [u] = await tx.select({ name: users.name }).from(users).where(eq(users.id, actor.userId));
  return { type: "user", id: actor.userId, name: actor.type === "ai" ? "Ask Jade" : (u?.name ?? "Someone") };
}

export const SYSTEM_BY: RunBy = { type: "system", id: null, name: "Jade" };

/** The run columns an agent's self-description sets (client as people know it, repo, branch). */
export const metaSet = (meta: RunMeta) => ({
  ...(meta.client ? { client: clientLabel(meta.client) } : {}),
  ...(meta.repo ? { repo: meta.repo } : {}),
  ...(meta.branch ? { branch: meta.branch } : {}),
});

/** Updates a run and returns the new row. */
export async function setRun(tx: Db, id: string, set: Partial<typeof agentRuns.$inferInsert>): Promise<RunRow> {
  const [r] = await tx.update(agentRuns).set(set).where(eq(agentRuns.id, id)).returning();
  return r!;
}

/**
 * Starts the agent's run on a task it just claimed, or renews the live one (a repeat claim). `meta` is what the
 * agent says about itself; the client defaults to the MCP client the key last connected with. A third claim of
 * the same task within an hour, each earlier one released, flags the run as looping.
 */
export async function startRun(
  tx: Db,
  actor: Extract<Actor, { type: "agent" }>,
  task: { id: string },
  now: Date,
  meta: RunMeta = {},
): Promise<{ run: RunRow; started: boolean }> {
  const lease = await leaseMinutes(tx, actor.workspaceId);
  const meta_ = metaSet(meta);
  const cur = await liveRun(tx, actor.keyId, task.id);
  if (cur) {
    const run = await setRun(tx, cur.id, { lastSeenAt: now, ...(cur.pausedAt ? {} : { leaseExpiresAt: leaseUntil(now, lease) }), ...meta_ });
    if (Object.keys(meta_).length) await logRun(tx, actor, run, "update");
    return { run, started: false };
  }
  const [k] = await tx.select({ name: agentKeys.name, lastClient: agentKeys.lastClient }).from(agentKeys).where(eq(agentKeys.keyId, actor.keyId));
  const name = k?.name ?? "Agent";
  const [created] = await tx
    .insert(agentRuns)
    .values({
      workspaceId: actor.workspaceId,
      agentKeyId: actor.keyId,
      agentName: name,
      taskId: task.id,
      client: k?.lastClient ?? null,
      ...meta_,
      state: "working",
      startedAt: now,
      lastSeenAt: now,
      leaseExpiresAt: leaseUntil(now, lease),
    })
    .returning();
  let run = created!;
  const by: RunBy = { type: "agent", id: actor.keyId, name };
  await addEvent(tx, run, "claim", by, null, { client: run.client, repo: run.repo, branch: run.branch }, now);
  // claim → release → claim, again and again: flag it (deterministic, from this key's runs on this task). Releases
  // before a person last cleared a loop flag on this task and key don't count.
  const [cleared] = await tx
    .select({ at: max(agentRunEvents.createdAt) })
    .from(agentRunEvents)
    .innerJoin(agentRuns, eq(agentRuns.id, agentRunEvents.runId))
    .where(and(eq(agentRunEvents.taskId, task.id), eq(agentRuns.agentKeyId, actor.keyId), eq(agentRunEvents.kind, "loop"), sql`${agentRunEvents.data} ->> 'cleared' = 'true'`));
  const windowStart = new Date(Math.max(now.getTime() - CLAIM_CYCLE_WINDOW_MS, cleared?.at ? cleared.at.getTime() : 0));
  const [cycles] = await tx
    .select({ n: count() })
    .from(agentRuns)
    .where(and(eq(agentRuns.agentKeyId, actor.keyId), eq(agentRuns.taskId, task.id), eq(agentRuns.outcome, "released"), gt(agentRuns.endedAt, windowStart)));
  if ((cycles?.n ?? 0) >= CLAIM_CYCLES - 1) {
    const reason = `Claimed this task ${(cycles?.n ?? 0) + 1} times in ${minutesText(CLAIM_CYCLE_WINDOW_MS / 60_000)}, releasing it each time.`;
    run = await setRun(tx, run.id, { loopFlag: { kind: "claim_cycle", reason, at: now.toISOString() } });
    await addEvent(tx, run, "loop", SYSTEM_BY, reason, { kind: "claim_cycle" }, now);
  }
  await logRun(tx, actor, run, "create");
  return { run, started: true };
}

/** Ends a run with an outcome (and an "end" event unless the caller wrote a more specific one). */
export async function endRun(
  tx: Db,
  actor: Actor,
  run: RunRow,
  outcome: RunOutcome,
  now: Date,
  opts: { by?: RunBy; event?: boolean; ctx?: Ctx; set?: Partial<typeof agentRuns.$inferInsert> } = {},
): Promise<RunRow> {
  const ended = await setRun(tx, run.id, { state: "ended", endedAt: now, outcome, ...opts.set });
  if (opts.event !== false) await addEvent(tx, ended, "end", opts.by ?? (await byOf(tx, actor)), null, { outcome }, now);
  await logRun(tx, actor, ended, "update", opts.ctx);
  opts.ctx?.endedRuns.push(ended.id);
  return ended;
}

/**
 * After a task change (inside its ops group): a live run of the agent that held the task ends when the task is
 * done (done), cancelled or put in the Trash (cancelled), or no longer that agent's (released by the agent itself,
 * undone, expired when its lease had lapsed, else reassigned by a person). Callers that end a run with a more
 * specific outcome (take back, hand off, lease expiry) end it before the change, so nothing is left here.
 */
export async function syncRunsAfterTaskChange(ctx: Ctx, cur: TaskJson, after: TaskJson): Promise<void> {
  const holder = cur.assigneeAgentKeyId;
  if (!holder) return;
  const lost = after.assigneeAgentKeyId !== holder;
  const closed = after.status === "done" || after.status === "cancelled" || !!after.deletedAt;
  if (!lost && !closed) return;
  const run = await liveRun(ctx.tx, holder, cur.id);
  if (!run) return;
  const now = ctx.now;
  let outcome: RunOutcome;
  if (after.status === "done" && !lost) outcome = "done";
  else if (closed && !lost) outcome = "cancelled";
  else if (ctx.undoOf) outcome = "undone";
  else if (ctx.actor.type === "agent" && ctx.actor.keyId === holder) outcome = after.status === "done" ? "done" : "released";
  else if (leaseLapsed(run, now)) outcome = "expired";
  else outcome = "reassigned";
  await endRun(ctx.tx, ctx.actor, run, outcome, now, { ctx });
}

/**
 * Undo (or Redo) of a person's answer note (review fix 3). Undo: if the agent hasn't read the answer yet, the run's
 * answer is cleared and it waits on the person again; once the agent has read it, the Undo is refused (conflict
 * `answer_seen`): it can't be taken back, only corrected. Redo: the answer is given again, if the same question still
 * waits. An ended run is left as it is.
 */
export async function syncAnswerNote(ctx: Ctx, runId: string, note: { body: string; data: unknown; authorUserId: string | null }, deleted: boolean): Promise<void> {
  const [run] = await ctx.tx.select().from(agentRuns).where(eq(agentRuns.id, runId));
  if (!run || run.endedAt) return;
  const data = (note.data ?? {}) as { question?: string; answer?: string };
  if (deleted) {
    if (!run.answer || run.question !== (data.question ?? run.question)) return;
    if (run.answerSeenAt) throw conflict("answer_seen", "the agent has already read this answer, so it can't be taken back; send a correction instead");
    const next = await setRun(ctx.tx, run.id, { answer: null, answeredAt: null, answeredBy: null, state: run.state === "paused" ? "paused" : "waiting_on_you" });
    await logRun(ctx.tx, ctx.actor, next, "update", ctx);
    return;
  }
  if (run.answer || !run.question || run.question !== data.question) return;
  const answer = data.answer ?? note.body.split("\nA: ").slice(1).join("\nA: ");
  if (!answer) return;
  const next = await setRun(ctx.tx, run.id, { answer, answeredAt: ctx.now, answeredBy: note.authorUserId, answerSeenAt: null, state: run.state === "paused" ? "paused" : "working" });
  await logRun(ctx.tx, ctx.actor, next, "update", ctx);
}

/**
 * Every agent-held in_progress task has a live run, so its claim has a lease (review fix 1). A claim starts one; this
 * covers every other change that makes an agent the in_progress holder: an Undo of a take back, a hand off, a
 * completion or an expiry, a person setting it, an agent creating a task for itself in progress. The run starts with a
 * fresh lease; if the agent never calls about the task, the claim expires like any other.
 */
export async function ensureRunForHolder(ctx: Ctx, cur: TaskJson | null, after: TaskJson): Promise<void> {
  if (ctx.noRunRestore) return;
  if (cur && cur.assigneeAgentKeyId === after.assigneeAgentKeyId && cur.status === "in_progress" && !cur.deletedAt) return;
  await restoreRun(ctx.tx, ctx.actor, after, ctx.now, ctx);
}

/**
 * Starts a live run for the agent holding `task` in progress, if it has none (a fresh lease). The run's first event is
 * a `claim` with `data.restored` (the timeline says the task was given back to the agent, not that someone claimed
 * it). Returns the run, or null when nothing was needed.
 */
export async function restoreRun(
  tx: Db,
  actor: Actor,
  task: Pick<TaskJson, "id" | "workspaceId" | "assigneeAgentKeyId" | "status" | "deletedAt">,
  now: Date,
  ctx?: Ctx,
): Promise<RunRow | null> {
  const holder = task.assigneeAgentKeyId;
  if (!holder || task.status !== "in_progress" || task.deletedAt) return null;
  if (await liveRun(tx, holder, task.id)) return null;
  const [k] = await tx.select({ name: agentKeys.name, lastClient: agentKeys.lastClient, revokedAt: agentKeys.revokedAt }).from(agentKeys).where(eq(agentKeys.keyId, holder));
  if (!k || k.revokedAt) return null;
  const [run] = await tx
    .insert(agentRuns)
    .values({
      workspaceId: task.workspaceId,
      agentKeyId: holder,
      agentName: k.name,
      taskId: task.id,
      client: k.lastClient ?? null,
      state: "working",
      startedAt: now,
      lastSeenAt: now,
      leaseExpiresAt: leaseUntil(now, await leaseMinutes(tx, task.workspaceId)),
    })
    .returning();
  await addEvent(tx, run!, "claim", await byOf(tx, actor), null, { restored: true, client: run!.client, repo: null, branch: null }, now);
  await logRun(tx, actor, run!, "create", ctx);
  if (ctx) ctx.runCache.delete(task.id);
  return run!;
}
