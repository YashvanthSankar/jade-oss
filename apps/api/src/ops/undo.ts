import type { Actor, Op } from "@jade/core";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { undoAnswerDecisions } from "./notebook.js";
import type { Db } from "../db/client.js";
import { activity, memoryEntries, taskNotes } from "../db/schema.js";
import { assertMayWrite, requireProject, requireTask } from "./access.js";
import type { NoteUndoOp, RevertOp } from "./context.js";
import { applyOpsInTx, lockForWrite } from "./engine.js";
import { assertWritable } from "../billing/gate.js";
import { forbidden, notFound, OpsError } from "./errors.js";
import { memoryJson, noteJson, sameValue, taskJson, toProject } from "./serialize.js";

export interface Conflict {
  entityId: string;
  field: string;
  current: unknown;
  expected: unknown;
}
export type UndoResult = { ok: true; groupId: string } | { ok: false; conflicts: Conflict[] };

type ActivityRow = typeof activity.$inferSelect;
type Fields = Record<string, unknown>;

/** Fields of a create's `after` that legitimately differ later, or never change, so are not compared. */
const CREATE_SKIP = new Set(["id", "number", "createdAt", "updatedAt", "reviewAfter", "confirmedAt"]);
/** Entity types a change group may hold to be undoable (an agent key's edit, say, is not). */
const UNDOABLE = new Set(["task", "project", "memory", "note"]);

/** The entity's current JSON shape, if the actor may write it: invisible → not_found, read-only → forbidden. */
async function loadWritable(tx: Db, actor: Actor, row: ActivityRow): Promise<Fields> {
  if (row.entityType === "memory") {
    assertMayWrite(actor, "tasks");
    const [m] = await tx.select().from(memoryEntries).where(and(eq(memoryEntries.id, row.entityId), eq(memoryEntries.workspaceId, actor.workspaceId)));
    if (!m) throw notFound("change group");
    await requireProject(tx, actor, m.projectId, "tasks");
    return memoryJson(m) as unknown as Fields;
  }
  if (row.entityType === "note") {
    assertMayWrite(actor, "tasks");
    const [n] = await tx.select().from(taskNotes).where(and(eq(taskNotes.id, row.entityId), eq(taskNotes.workspaceId, actor.workspaceId)));
    if (!n) throw notFound("change group");
    await requireTask(tx, actor, n.taskId, "write");
    return noteJson(n) as unknown as Fields;
  }
  if (row.entityType === "task") {
    assertMayWrite(actor, "tasks");
    return taskJson((await requireTask(tx, actor, row.entityId, "write")).task);
  }
  if (actor.type === "agent") {
    // agents can't write projects; report visible ones as forbidden and the rest as not_found
    await requireProject(tx, actor, row.entityId, "read");
    throw forbidden("agent keys cannot change projects");
  }
  assertMayWrite(actor, "project");
  return toProject(await requireProject(tx, actor, row.entityId, "project"));
}

/**
 * For each field the group last wrote on each entity, the current value must still equal what the
 * group wrote. Rows are newest first, so an earlier write of the same field in the group is skipped.
 */
export function findConflicts(rowsNewestFirst: ActivityRow[], current: Map<string, Fields>): Conflict[] {
  const seen = new Set<string>();
  const conflicts: Conflict[] = [];
  for (const row of rowsNewestFirst) {
    const after = (row.after ?? {}) as Fields;
    const cur = current.get(row.entityId)!;
    for (const field of Object.keys(after)) {
      if (row.action === "create" && CREATE_SKIP.has(field)) continue;
      const k = `${row.entityId}\u0000${field}`;
      if (seen.has(k)) continue;
      seen.add(k);
      if (!sameValue(cur[field], after[field])) conflicts.push({ entityId: row.entityId, field, current: cur[field], expected: after[field] });
    }
  }
  return conflicts;
}

function inverseOf(row: ActivityRow): Op | RevertOp | NoteUndoOp {
  const id = row.entityId;
  if (row.entityType === "note") return { op: row.action === "delete" ? "note.restore" : "note.delete", id };
  switch (row.action) {
    case "create":
      if (row.entityType === "memory") return { op: "revert", entity: "memory", id, set: { status: "archived" } };
      return row.entityType === "task" ? { op: "task.delete", id } : { op: "project.archive", id };
    case "delete":
      return { op: "task.restore", id };
    case "restore":
      return { op: "task.delete", id };
    default:
      return { op: "revert", entity: row.entityType as "task" | "project" | "memory", id, set: (row.before ?? {}) as Fields };
  }
}

/**
 * Undoes one change group by running its inverse ops through the ops engine (logged with
 * undoOf = groupId, pushed live like any change), then marks the group undone, all in one transaction.
 * Undoing an undo's group is a redo. If any field the group wrote has changed since, returns the
 * conflicts and changes nothing, unless `force`.
 * Users and the AI need write access to every entity in the group; an agent may undo only its own groups.
 */
export async function undoGroup(db: Db, actor: Actor, groupId: string, opts: { force?: boolean } = {}): Promise<UndoResult> {
  if (!z.uuid().safeParse(groupId).success) throw notFound("change group");
  // Force overwrites what others changed since; an agent key must not overrule people or other agents.
  if (opts.force && actor.type === "agent") throw forbidden("agent keys can't force an undo");
  return db.transaction(async (tx) => {
    await lockForWrite(tx, actor);
    return undoGroupInTx(tx, actor, groupId, opts);
  });
}

/** undoGroup inside a transaction that already holds the workspace lock (Undo run undoes several groups in one). */
export async function undoGroupInTx(tx: Db, actor: Actor, groupId: string, opts: { force?: boolean; noRunRestore?: boolean } = {}): Promise<UndoResult> {
  // Undo is a write too (Task 27): refused for someone read-only before conflicts are even looked at.
  await assertWritable(tx, actor);
  const rows = await tx
    .select()
    .from(activity)
    .where(and(eq(activity.workspaceId, actor.workspaceId), eq(activity.groupId, groupId)))
    .orderBy(desc(activity.id));
  // Only task, project, memory and note changes can be undone; other logged changes (an agent key's edit) can't.
  if (!rows.length || rows.some((r) => !UNDOABLE.has(r.entityType))) throw notFound("change group");

  const current = new Map<string, Fields>();
  for (const row of rows) if (!current.has(row.entityId)) current.set(row.entityId, await loadWritable(tx, actor, row));
  if (actor.type === "agent" && rows.some((r) => r.actorType !== "agent" || r.actorId !== actor.keyId)) {
    throw forbidden("an agent key can undo only its own changes");
  }
  // A group with a line Jade wrote (a claim expiry, Task 25) is Jade's, even when logged under the agent's key: the
  // agent whose claim expired can't take the task back by undoing it. People can.
  if (actor.type === "agent" && rows.some((r) => r.entityType === "note" && (r.after as { kind?: unknown } | null)?.kind === "system")) {
    throw forbidden("this change includes a note Jade wrote when a claim expired; a person can undo it");
  }
  if (rows.some((r) => r.undoneAt)) throw new OpsError("already_undone", "this change was already undone");

  const conflicts = findConflicts(rows, current);
  if (conflicts.length && !opts.force) return { ok: false, conflicts };

  const res = await applyOpsInTx(tx, actor, rows.map(inverseOf), { undoOf: groupId, noRunRestore: opts.noRunRestore });
  // The Notebook: a decision an answer made goes with the answer (and comes back on redo).
  await undoAnswerDecisions(tx, actor, groupId);
  await tx
    .update(activity)
    .set({ undoneAt: new Date() })
    .where(and(eq(activity.workspaceId, actor.workspaceId), eq(activity.groupId, groupId)));
  return { ok: true, groupId: res.groupId };
}
