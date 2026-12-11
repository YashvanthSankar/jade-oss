import type { Actor } from "@jade/core";
import { MemoryEvidence, MemoryKind, MemoryStatus, ProjectPatch, TaskPatch } from "@jade/core";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client.js";
import { activity, agentRuns } from "../db/schema.js";
import { actorColumns } from "./access.js";

/** State shared by the ops of one applyOps call (one transaction, one activity group). */
export interface Ctx {
  tx: Db;
  actor: Actor;
  groupId: string;
  undoOf: string | null;
  now: Date;
  lastActivityId: number | null;
  /** Every task change logged in this group, in order: the webhook outbox is written from these (Ruling 43). */
  taskChanges: TaskChange[];
  /** Notes and checkpoints added to task timelines in this group (webhook event task.note_added). */
  noteChanges: NoteChange[];
  /** Every memory entry change logged in this group (webhook events memory.*, Task 28). */
  memoryChanges: MemoryChange[];
  /**
   * Agent writes are tagged with the agent's run (Task 25): its live run on the task the change is about, else its
   * most recently seen live run. Cached per task for the group. `noRun` turns tagging off (a lease expiry).
   */
  runCache: Map<string, string | null>;
  noRun?: boolean;
  /** Undo run applies several groups in a row: no run is restored between them, only once at the end (rereview fix 1). */
  noRunRestore?: boolean;
  /** Runs this group ended (complete, release, a person reassigning), in order. */
  endedRuns: string[];
}

/** A note, checkpoint or system line added to a task's timeline, as the webhook outbox reads it. */
export interface NoteChange {
  taskId: string;
  note: Record<string, unknown>;
}

/** One logged memory entry change (the activity row's content), as the webhook outbox reads it. */
export interface MemoryChange {
  entryId: string;
  action: Action;
  before: Record<string, unknown> | null;
  after: Record<string, unknown>;
}

/** One logged task change (the activity row's content), as the webhook outbox reads it. */
export interface TaskChange {
  taskId: string;
  action: Action;
  before: Record<string, unknown> | null;
  after: Record<string, unknown>;
}

/**
 * Internal op used only by undo: write `set` (JSON-shaped field values, as stored in activity.before)
 * back onto an entity. Never accepted from callers of applyOps.
 */
export interface RevertOp {
  op: "revert";
  entity: "task" | "project" | "memory";
  id: string;
  set: Record<string, unknown>;
}

/** Internal ops used only by undo: hide a note again, or bring it back (a note is never edited). */
export interface NoteUndoOp {
  op: "note.delete" | "note.restore";
  id: string;
}

/**
 * Internal op (Task 25): a timeline line Jade writes itself: a system line (claim expired, taken back, handed off),
 * or a person's answer to an agent's question, with structured `data`. Never accepted from callers of applyOps.
 */
export interface NoteInternalOp {
  op: "note.internal";
  taskId: string;
  kind: "note" | "system";
  text: string;
  data: Record<string, unknown> | null;
}

export const TaskRevertSet = TaskPatch.extend({
  sortOrder: z.number(),
  projectId: z.uuid(),
  number: z.number().int().min(1),
})
  .partial()
  .strict();
export const ProjectRevertSet = ProjectPatch.extend({ archivedAt: z.string().nullable() }).partial().strict();
/** The memory fields an undo may write back (as logged in activity.before). */
export const MemoryRevertSet = z
  .object({
    kind: MemoryKind,
    text: z.string().min(1).max(500),
    status: MemoryStatus,
    statusReason: z.string().nullable(),
    evidence: MemoryEvidence,
    confirmedAt: z.string().nullable(),
    reviewAfter: z.string().nullable(),
    supersededBy: z.uuid().nullable(),
    paths: z.array(z.string()),
  })
  .partial()
  .strict();

export type EntityType = "task" | "project" | "memory" | "note" | "run";
export type Action = "create" | "update" | "delete" | "restore";

/** Writes one activity row for one entity change. */
export async function logChange(
  ctx: Ctx,
  entityType: EntityType,
  entityId: string,
  action: Action,
  before: Record<string, unknown> | null,
  after: Record<string, unknown>,
): Promise<void> {
  const runId = entityType === "run" ? null : await runIdFor(ctx, entityType, entityId, action, after);
  const [row] = await ctx.tx
    .insert(activity)
    .values({
      workspaceId: ctx.actor.workspaceId,
      groupId: ctx.groupId,
      ...actorColumns(ctx.actor),
      entityType,
      entityId,
      action,
      before,
      after,
      undoOf: ctx.undoOf,
      runId,
    })
    .returning({ id: activity.id });
  ctx.lastActivityId = row!.id;
  if (entityType === "task") ctx.taskChanges.push({ taskId: entityId, action, before, after });
  if (entityType === "note" && action === "create" && typeof after.taskId === "string") ctx.noteChanges.push({ taskId: after.taskId, note: after });
  if (entityType === "memory") ctx.memoryChanges.push({ entryId: entityId, action, before, after });
}

/** The task a change is about, when it has one: the task itself, a note's task, a memory entry's evidence task. */
function taskOf(entityType: EntityType, entityId: string, action: Action, after: Record<string, unknown>): string | null {
  // A task the agent creates is about no existing task: it belongs to the agent's only live run, if there is one.
  if (entityType === "task") return action === "create" ? null : entityId;
  if (entityType === "note") return typeof after.taskId === "string" ? after.taskId : null;
  if (entityType === "memory") {
    const ev = after.evidence as { taskId?: unknown } | undefined;
    return typeof ev?.taskId === "string" ? ev.taskId : null;
  }
  return null;
}

/**
 * The run an agent's change belongs to. A change about a task belongs to the agent's live run on that task, or to
 * none. A change about no task (a task it created, a memory entry with no task) belongs to the agent's only live
 * run; with two or more it is ambiguous and belongs to none. Null for people and Ask Jade.
 */
async function runIdFor(ctx: Ctx, entityType: EntityType, entityId: string, action: Action, after: Record<string, unknown>): Promise<string | null> {
  const { actor } = ctx;
  if (actor.type !== "agent" || ctx.noRun) return null;
  const taskId = taskOf(entityType, entityId, action, after);
  const live = and(eq(agentRuns.agentKeyId, actor.keyId), isNull(agentRuns.endedAt));
  // A task the agent creates for itself in progress has its own run (started just before): the create belongs to it.
  if (entityType === "task" && action === "create") {
    const [own] = await ctx.tx.select({ id: agentRuns.id }).from(agentRuns).where(and(live, eq(agentRuns.taskId, entityId)));
    if (own) return own.id;
  }
  const cacheKey = taskId ?? "";
  if (ctx.runCache.has(cacheKey)) return ctx.runCache.get(cacheKey)!;
  let id: string | null = null;
  if (taskId) {
    const [r] = await ctx.tx.select({ id: agentRuns.id }).from(agentRuns).where(and(live, eq(agentRuns.taskId, taskId)));
    id = r?.id ?? null;
  } else {
    const rs = await ctx.tx.select({ id: agentRuns.id }).from(agentRuns).where(live).limit(2);
    id = rs.length === 1 ? rs[0]!.id : null;
  }
  ctx.runCache.set(cacheKey, id);
  return id;
}
