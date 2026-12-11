import { type Actor, Op } from "@jade/core";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client.js";
import type { Ctx, NoteInternalOp, NoteUndoOp, RevertOp } from "./context.js";
import { mapDbError, OpsError } from "./errors.js";
import { archiveMemory, createMemory, keepMemory, revertMemory, supersedeMemory, updateMemory } from "./memoryOps.js";
import { createCheckpoint, createInternalNote, createNote, setNoteDeleted } from "./noteOps.js";
import { archiveProject, createProject, revertProject, updateProject } from "./projectOps.js";
import type { Entity } from "./serialize.js";
import { createTask, deleteTask, moveTask, restoreTask, revertTask, updateTask } from "./taskOps.js";
import { enqueueWebhooks } from "../webhooks/outbox.js";
import { assertWritable } from "../billing/gate.js";

export type { Entity } from "./serialize.js";
export type EngineOp = Op | RevertOp | NoteUndoOp | NoteInternalOp;
export interface ApplyResult {
  groupId: string;
  /** One entity per op, in op order: the task (with `ref`), project, memory entry or note as it is after the op. */
  results: Entity[];
  /** Agent runs this group ended (a completion, a release, a person reassigning the task), in order (Task 25). */
  endedRuns?: string[];
}

export const MAX_OPS = 200;
const Ops = z.array(Op).max(MAX_OPS);

/**
 * Serialises all writes to one workspace. Taken as the first statement of every ops transaction, so
 * activity ids for a workspace commit in id order and a `changes?since` reader never skips a row.
 */
export async function lockWorkspace(tx: Db, workspaceId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${workspaceId}::text))`);
}

/**
 * lockWorkspace for a write to the workspace's data: the lock, then the billing gate (Task 27: on Free only owners
 * write, 402). Every write transaction that doesn't go through applyOpsInTx (run actions, undo) starts with this.
 */
export async function lockForWrite(tx: Db, actor: Actor): Promise<void> {
  await lockWorkspace(tx, actor.workspaceId);
  await assertWritable(tx, actor);
}

/** Projects a list of ops makes active: new ones, and archived ones an undo brings back (Free's limit counts them). */
const newProjects = (ops: EngineOp[]) =>
  ops.filter((o) => o.op === "project.create" || (o.op === "revert" && o.entity === "project" && (o.set as Record<string, unknown>).archivedAt === null)).length;

/**
 * Applies ops as one change group in one transaction: all or nothing. Every entity change writes one
 * activity row with only the changed fields, plus a webhook outbox row per subscribed hook and event (same
 * transaction, so at-least-once and never for a change that rolled back); the group then NOTIFYs `jade` with
 * `<workspaceId>:<lastActivityId>` (sent on commit). Throws OpsError.
 */
export async function applyOps(db: Db, actor: Actor, ops: Op[], opts: { undoOf?: string } = {}): Promise<ApplyResult> {
  const parsed = Ops.safeParse(ops);
  if (!parsed.success) throw new OpsError("validation", "invalid ops", parsed.error.issues);
  return db.transaction(async (tx) => {
    await lockWorkspace(tx, actor.workspaceId);
    const { groupId, results } = await applyOpsInTx(tx, actor, parsed.data, opts);
    return { groupId, results };
  });
}

/**
 * applyOps inside a transaction that already holds the workspace lock. Ops must be validated. Every change passes the
 * billing gate (on Free, only owners write and a 4th active project is refused) unless `system`: Jade's own
 * housekeeping in the worker (an expired claim going back to the queue) keeps the workspace's state honest whatever
 * its plan.
 */
export async function applyOpsInTx(
  tx: Db,
  actor: Actor,
  ops: EngineOp[],
  opts: { undoOf?: string; noRun?: boolean; noRunRestore?: boolean; now?: Date; system?: boolean } = {},
): Promise<ApplyResult> {
  if (!opts.system) await assertWritable(tx, actor, { newProjects: newProjects(ops) });
  const ctx: Ctx = {
    tx,
    actor,
    groupId: crypto.randomUUID(),
    undoOf: opts.undoOf ?? null,
    now: opts.now ?? new Date(),
    lastActivityId: null,
    taskChanges: [],
    noteChanges: [],
    memoryChanges: [],
    runCache: new Map(),
    noRun: opts.noRun,
    noRunRestore: opts.noRunRestore,
    endedRuns: [],
  };
  const results: Entity[] = [];
  for (const op of ops) {
    try {
      results.push(await runOp(ctx, op));
    } catch (err) {
      throw mapDbError(err);
    }
  }
  // Webhook deliveries go into the outbox in this same transaction: they exist exactly when the change does.
  try {
    await enqueueWebhooks(tx, actor, ctx.taskChanges, ctx.now, ctx.noteChanges, ctx.memoryChanges);
  } catch (err) {
    throw mapDbError(err);
  }
  if (ctx.lastActivityId !== null) {
    await tx.execute(sql`select pg_notify('jade', ${`${actor.workspaceId}:${ctx.lastActivityId}`})`);
  }
  return { groupId: ctx.groupId, results, endedRuns: ctx.endedRuns };
}

function runOp(ctx: Ctx, op: EngineOp): Promise<Entity> {
  switch (op.op) {
    case "project.create":
      return createProject(ctx, op);
    case "project.update":
      return updateProject(ctx, op);
    case "project.archive":
      return archiveProject(ctx, op.id);
    case "task.create":
      return createTask(ctx, op);
    case "task.update":
      return updateTask(ctx, op);
    case "task.move":
      return moveTask(ctx, op);
    case "task.delete":
      return deleteTask(ctx, op.id);
    case "task.restore":
      return restoreTask(ctx, op.id);
    case "memory.create":
      return createMemory(ctx, op);
    case "memory.update":
      return updateMemory(ctx, op);
    case "memory.keep":
      return keepMemory(ctx, op);
    case "memory.archive":
      return archiveMemory(ctx, op);
    case "memory.supersede":
      return supersedeMemory(ctx, op);
    case "note.create":
      return createNote(ctx, op);
    case "task.checkpoint":
      return createCheckpoint(ctx, op);
    case "note.delete":
      return setNoteDeleted(ctx, op.id, true);
    case "note.restore":
      return setNoteDeleted(ctx, op.id, false);
    case "note.internal":
      return createInternalNote(ctx, op);
    case "revert":
      if (op.entity === "memory") return revertMemory(ctx, op.id, op.set);
      return op.entity === "task" ? revertTask(ctx, op.id, op.set) : revertProject(ctx, op.id, op.set);
  }
}
