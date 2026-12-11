import { type CheckpointData, checkpointBody, type Op } from "@jade/core";
import { and, desc, eq, isNull } from "drizzle-orm";
import { taskNotes } from "../db/schema.js";
import { actorView } from "../webhooks/outbox.js";
import { assertMayWrite, requireTask } from "./access.js";
import { type Ctx, logChange, type NoteInternalOp } from "./context.js";
import { conflict, notFound } from "./errors.js";
import { guardSecret } from "./memoryOps.js";
import { noteJson, type NoteRow, type TaskNote } from "./serialize.js";
import { syncAnswerNote } from "./runs.js";
import { holderIsLive } from "./taskOps.js";

/**
 * The task timeline (Task 24): notes and checkpoints, written as ops (activity, feed, Undo) and never appended to
 * the description. A note is never edited; Undo hides it (deleted_at) and Redo brings it back.
 */

type OpOf<K extends Op["op"]> = Extract<Op, { op: K }>;

/** The task's latest checkpoint (not undone), or null. */
export async function latestCheckpointRow(tx: Ctx["tx"], taskId: string): Promise<NoteRow | null> {
  const [row] = await tx
    .select()
    .from(taskNotes)
    .where(and(eq(taskNotes.taskId, taskId), eq(taskNotes.kind, "checkpoint"), isNull(taskNotes.deletedAt)))
    .orderBy(desc(taskNotes.createdAt), desc(taskNotes.id))
    .limit(1);
  return row ?? null;
}

/** Jade itself, as the author of system lines (a claim expired, a task taken back or handed off). */
export const SYSTEM_AUTHOR = "Jade";

async function insertNote(ctx: Ctx, taskId: string, kind: "note" | "checkpoint" | "system", body: string, data: Record<string, unknown> | null): Promise<TaskNote> {
  const { tx, actor, now } = ctx;
  const system = kind === "system";
  const who = system ? { name: SYSTEM_AUTHOR } : await actorView(tx, actor);
  const [row] = await tx
    .insert(taskNotes)
    .values({
      workspaceId: actor.workspaceId,
      taskId,
      kind,
      body,
      data,
      authorType: system ? "system" : actor.type,
      authorUserId: system || actor.type === "agent" ? null : actor.userId,
      authorAgentKeyId: !system && actor.type === "agent" ? actor.keyId : null,
      authorName: who.name,
      createdAt: now,
    })
    .returning();
  const note = noteJson(row!);
  await logChange(ctx, "note", note.id, "create", null, note as unknown as Record<string, unknown>);
  return note;
}

/** A task the actor may write that is not in the Trash. */
async function writableTask(ctx: Ctx, taskId: string) {
  assertMayWrite(ctx.actor, "tasks");
  const { task } = await requireTask(ctx.tx, ctx.actor, taskId, "write");
  if (task.deletedAt) throw conflict("in_trash", "task is in the Trash");
  return task;
}

export async function createNote(ctx: Ctx, op: OpOf<"note.create">): Promise<TaskNote> {
  const task = await writableTask(ctx, op.taskId);
  guardSecret("text", op.text);
  return insertNote(ctx, task.id, "note", op.text, null);
}

/**
 * A line Jade writes (Task 25): a system line, or a person's answer to an agent's question, with its data. The text
 * is built by Jade from checked parts; what a person typed into it is still put through the secret guard.
 */
export async function createInternalNote(ctx: Ctx, op: NoteInternalOp): Promise<TaskNote> {
  const task = await writableTask(ctx, op.taskId);
  guardSecret("text", op.text);
  return insertNote(ctx, task.id, op.kind, op.text, op.data);
}

/** A structured checkpoint; it records the checkpoint it continues from (the task's latest one before it). */
export async function createCheckpoint(ctx: Ctx, op: OpOf<"task.checkpoint">): Promise<TaskNote> {
  const task = await writableTask(ctx, op.taskId);
  // An agent checkpoints only a task it holds, or one nobody holds: a checkpoint is the holder's word on where the
  // work stands. (A holder whose key was revoked or lost the project counts as nobody, as for claims.)
  if (ctx.actor.type === "agent" && task.assigneeAgentKeyId !== ctx.actor.keyId) {
    if (task.assigneeUserId) throw conflict("assigned_to_person", "a person is assigned to this task; only its holder can checkpoint it");
    if (task.assigneeAgentKeyId && (await holderIsLive(ctx.tx, ctx.actor.workspaceId, task.assigneeAgentKeyId, task.projectId, task.id, ctx.now))) {
      throw conflict("claimed", "another agent holds this task; only its holder can checkpoint it");
    }
  }
  const { done, next, files, blockers, decisions } = op;
  guardSecret("checkpoint", done, next, blockers, ...(files ?? []), ...(decisions ?? []));
  const previous = await latestCheckpointRow(ctx.tx, task.id);
  const data: CheckpointData = { done, next, previousId: previous?.id ?? null };
  if (files?.length) data.files = files;
  if (blockers) data.blockers = blockers;
  if (decisions?.length) data.decisions = decisions;
  return insertNote(ctx, task.id, "checkpoint", checkpointBody(data), data as unknown as Record<string, unknown>);
}

/** Undo only: hide a note again (delete) or bring it back (restore). Logs only a real change. */
export async function setNoteDeleted(ctx: Ctx, id: string, deleted: boolean): Promise<TaskNote> {
  const { tx, actor } = ctx;
  assertMayWrite(actor, "tasks");
  const [row] = await tx.select().from(taskNotes).where(and(eq(taskNotes.id, id), eq(taskNotes.workspaceId, actor.workspaceId)));
  if (!row) throw notFound("note");
  await requireTask(tx, actor, row.taskId, "write");
  if (Boolean(row.deletedAt) === deleted) return noteJson(row);
  // An answer to an agent's question (Task 25): undoing it takes the answer back from the run, or is refused once the
  // agent has read it; redo gives it back.
  const d = row.data as { type?: unknown; runId?: unknown } | null;
  if (row.kind === "note" && d?.type === "answer" && typeof d.runId === "string") await syncAnswerNote(ctx, d.runId, row, deleted);
  const [updated] = await tx
    .update(taskNotes)
    .set({ deletedAt: deleted ? ctx.now : null })
    .where(eq(taskNotes.id, id))
    .returning();
  const before = { deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null };
  const after = noteJson(updated!);
  await logChange(ctx, "note", id, deleted ? "delete" : "restore", before, { deletedAt: after.deletedAt });
  return after;
}
