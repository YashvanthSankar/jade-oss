import { type Actor, type CheckpointInput, type MemoryKind, Op } from "@jade/core";
import { eq } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { tasks } from "../db/schema.js";
import { applyOpsInTx, lockWorkspace } from "./engine.js";
import { notFound, OpsError } from "./errors.js";
import { findSimilar, liveStatusesFor, projectFor } from "./memoryQueries.js";
import { latestCheckpointRow } from "./noteOps.js";
import { resolveTaskId } from "./queries.js";
import { type MemoryEntry, noteJson, type TaskNote } from "./serialize.js";

/**
 * The memory and checkpoint actions agents (MCP, REST) and people (REST) call. Each runs in one transaction under
 * the workspace lock, so the duplicate check and the write can't race, and each is one change group (one Undo).
 */

export interface RememberInput {
  /** A project key such as ORB, or a project id. */
  project: string;
  kind: MemoryKind;
  text: string;
  /** A task ref (ORB-12) or id the entry came from, and links (a PR, a commit, a doc). */
  evidence?: { task?: string; urls?: string[] };
  /** Save even when a similar entry exists (it then shows as a possible duplicate for a person). */
  allowSimilar?: boolean;
  /** Path globs the entry is about (Notebook): the session brief ranks by them. */
  paths?: string[];
}

export type RememberResult =
  | { saved: true; entry: MemoryEntry; groupId: string; similar: (MemoryEntry & { score: number })[] }
  | { saved: false; entry: null; groupId: null; similar: (MemoryEntry & { score: number })[] };

/**
 * Saves one entry, unless a live entry in the project looks like the same idea (trigram similarity ≥ 0.6): then
 * nothing is saved and the look-alikes come back, so the agent supersedes the old one or skips. allowSimilar saves
 * anyway.
 */
export async function remember(db: Db, actor: Actor, input: RememberInput): Promise<RememberResult> {
  return db.transaction(async (tx) => {
    await lockWorkspace(tx, actor.workspaceId);
    const project = await projectFor(tx, actor, input.project);
    let taskId: string | undefined;
    if (input.evidence?.task) {
      try {
        taskId = await resolveTaskId(tx, actor, input.evidence.task);
      } catch (err) {
        if (err instanceof OpsError && err.code === "not_found") throw new OpsError("validation", "evidence task not found", [{ path: ["evidence", "task"] }]);
        throw err;
      }
    }
    // An agent's look-alike check (and what it gets back) covers active entries only: never a waiting rule's text.
    const similar = await findSimilar(tx, project.id, input.text.trim(), { statuses: liveStatusesFor(actor) });
    if (similar.length && !input.allowSimilar) return { saved: false, entry: null, groupId: null, similar };
    const evidence = taskId || input.evidence?.urls?.length ? { ...(taskId ? { taskId } : {}), ...(input.evidence?.urls?.length ? { urls: input.evidence.urls } : {}) } : undefined;
    const res = await applyOpsInTx(tx, actor, [validOp({ op: "memory.create", projectId: project.id, kind: input.kind, text: input.text, evidence, ...(input.paths?.length ? { paths: input.paths } : {}) })]);
    return { saved: true, entry: res.results[0] as MemoryEntry, groupId: res.groupId, similar };
  });
}

/** Parses one op with the public schema /v1/ops uses (trims text, checks lengths and links) before the engine. */
function validOp(op: Op): Op {
  const r = Op.safeParse(op);
  if (!r.success) throw new OpsError("validation", "invalid input", r.error.issues);
  return r.data;
}

/** Applies validated ops as one group, under the lock. */
export async function runOps(db: Db, actor: Actor, ops: Op[]) {
  const valid = ops.map(validOp);
  return db.transaction(async (tx) => {
    await lockWorkspace(tx, actor.workspaceId);
    return applyOpsInTx(tx, actor, valid);
  });
}

export interface CheckpointResult {
  note: TaskNote;
  groupId: string;
  /** The checkpoint this one continues from (the task's latest before it), or null. */
  previous: TaskNote | null;
  /** Decisions saved to project memory, and the ones skipped because a similar entry exists. */
  remembered: MemoryEntry[];
  skipped: { text: string; similar: MemoryEntry[] }[];
}

/**
 * Saves a checkpoint on a task (the latest wins; the timeline keeps them all). Its decisions are offered to project
 * memory as decision entries citing the task, in the same change group, except ones a live entry already says.
 */
export async function checkpointTask(db: Db, actor: Actor, idOrRef: string, input: CheckpointInput): Promise<CheckpointResult> {
  return db.transaction(async (tx) => {
    await lockWorkspace(tx, actor.workspaceId);
    const taskId = await resolveTaskId(tx, actor, idOrRef);
    const prevRow = await latestCheckpointRow(tx, taskId);
    const ops: Op[] = [validOp({ op: "task.checkpoint", taskId, ...input })];
    const skipped: CheckpointResult["skipped"] = [];
    const decisions = [...new Set((input.decisions ?? []).map((d) => d.trim()).filter(Boolean))];
    if (decisions.length) {
      const [t] = await tx.select({ projectId: tasks.projectId }).from(tasks).where(eq(tasks.id, taskId));
      if (!t) throw notFound("task");
      for (const text of decisions) {
        const similar = await findSimilar(tx, t.projectId, text, { statuses: liveStatusesFor(actor) });
        if (similar.length) skipped.push({ text, similar });
        else ops.push(validOp({ op: "memory.create", projectId: t.projectId, kind: "decision", text, evidence: { taskId } }));
      }
    }
    const res = await applyOpsInTx(tx, actor, ops);
    return {
      note: res.results[0] as TaskNote,
      groupId: res.groupId,
      previous: prevRow ? noteJson(prevRow) : null,
      remembered: res.results.slice(1) as MemoryEntry[],
      skipped,
    };
  });
}

/** Adds a note to a task's timeline. */
export async function addNote(db: Db, actor: Actor, idOrRef: string, text: string): Promise<{ note: TaskNote; groupId: string }> {
  return db.transaction(async (tx) => {
    await lockWorkspace(tx, actor.workspaceId);
    const taskId = await resolveTaskId(tx, actor, idOrRef);
    const res = await applyOpsInTx(tx, actor, [validOp({ op: "note.create", taskId, text })]);
    return { note: res.results[0] as TaskNote, groupId: res.groupId };
  });
}
