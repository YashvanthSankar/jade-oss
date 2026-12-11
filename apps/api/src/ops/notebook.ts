import {
  type Actor,
  type BlockBody,
  type BlockKind,
  type BlockSection,
  commentsForAgent,
  type NotebookEvent,
  oneLine,
  type StepState,
} from "@jade/core";
import { and, asc, desc, eq, inArray, isNull, notExists, or, sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { activity, agentKeys, blockVersions, briefDeliveries, commentDeliveries, decisions, memoryEntries, notebookEvents, pageBlocks, pageComments, projects, taskNotes, tasks } from "../db/schema.js";
import { actorView } from "../webhooks/outbox.js";
import { actorColumns, requireProject, requireTask } from "./access.js";
import { applyOpsInTx, lockForWrite, lockWorkspace } from "./engine.js";
import { conflict, forbidden, notFound, OpsError } from "./errors.js";
import { guardSecret } from "./memoryOps.js";
import { projectFor } from "./memoryQueries.js";
import { resolveTaskId } from "./queries.js";
import { gateAgent } from "./runActions.js";
import { liveRun } from "./runs.js";
import { type MemoryEntry, memoryJson, type ProjectRow, type TaskRow } from "./serialize.js";

/**
 * The Notebook's records (N1): blocks, decisions, comments, events, and their history. Pages are views over these
 * plus tasks, checkpoints, runs and memory (pageQueries.ts). Rules:
 * - everything follows project access: reading needs the project (or the task's project) visible; writing needs task
 *   write rights there (people who aren't viewers; agent keys with tasks:write and the project in reach);
 * - agents may edit text people wrote (founder decision): every create, edit, delete and restore of a block or a
 *   decision writes a block_versions row (who, when, before, after), and any version can be restored;
 * - an edit names the version it read; a stale version is refused with conflict "version" (optimistic locking);
 * - an agent's call about a task renews its claim and is refused while a person paused its run (as for tasks);
 * - text that looks like a key or token is refused (the secret guard);
 * - people's comments reach agents only as quoted, attributed, capped data (commentsForAgent), once per key.
 * Every write is one transaction under the workspace lock and logs one activity row (entity "page", never undone by
 * /v1/undo: page history restores instead) so open tabs hear of it over the WebSocket.
 */

type AgentActor = Extract<Actor, { type: "agent" }>;
export type BlockRow = typeof pageBlocks.$inferSelect;
export type DecisionRow = typeof decisions.$inferSelect;
export type CommentRow = typeof pageComments.$inferSelect;

/** Which page: a task (ref or id) or a project (key or id). */
export interface PageRef {
  task?: string;
  project?: string;
}
export interface Target {
  project: ProjectRow;
  task: TaskRow | null;
  /** The task's ref (ORB-12), or null for a project page. */
  ref: string | null;
}

export interface Author {
  type: "user" | "ai" | "agent";
  id: string | null;
  name: string;
}

/** Options every write may carry: the agent's session (the plugin's Claude Code session id). */
export interface WriteOpts {
  sessionId?: string | null;
  now?: Date;
}

/* ---------- serialisation ---------- */

export interface PageBlock {
  id: string;
  projectId: string;
  taskId: string | null;
  pageKind: "task" | "project";
  section: BlockSection;
  kind: BlockKind;
  body: BlockBody;
  position: number;
  version: number;
  author: Author;
  editedBy: { type: string; name: string } | null;
  runId: string | null;
  sessionId: string | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface Decision {
  id: string;
  projectId: string;
  taskId: string | null;
  number: number;
  /** "D3" on a task; "P3" for a project-wide decision. */
  label: string;
  statement: string;
  why: string | null;
  step: number | null;
  origin: "manual" | "answer" | "checkpoint";
  author: Author;
  runId: string | null;
  sessionId: string | null;
  promotedMemoryId: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
}

export interface PageComment {
  id: string;
  projectId: string;
  taskId: string | null;
  blockId: string | null;
  parentId: string | null;
  anchor: { section?: string; step?: number; quote?: string };
  body: string;
  author: Author;
  runId: string | null;
  createdAt: string;
  editedAt: string | null;
  resolvedAt: string | null;
  deletedAt: string | null;
  /** Agent keys this comment was given to (the "Read by" receipts), oldest first. */
  readBy: { agentKeyId: string; name: string; at: string; via: string }[];
}

const iso = (d: Date | null) => (d ? d.toISOString() : null);
const authorOf = (r: { authorType: string; authorUserId: string | null; authorAgentKeyId: string | null; authorName: string }): Author => ({
  type: r.authorType as Author["type"],
  id: r.authorType === "agent" ? r.authorAgentKeyId : r.authorUserId,
  name: r.authorName,
});

export const blockJson = (r: BlockRow): PageBlock => ({
  id: r.id,
  projectId: r.projectId,
  taskId: r.taskId,
  pageKind: r.pageKind as PageBlock["pageKind"],
  section: r.section as BlockSection,
  kind: r.kind as BlockKind,
  body: r.body as BlockBody,
  position: r.position,
  version: r.version,
  author: authorOf(r),
  editedBy: r.editedByType && r.editedByName ? { type: r.editedByType, name: r.editedByName } : null,
  runId: r.runId,
  sessionId: r.sessionId,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
  deletedAt: iso(r.deletedAt),
});

export const decisionJson = (r: DecisionRow): Decision => ({
  id: r.id,
  projectId: r.projectId,
  taskId: r.taskId,
  number: r.number,
  label: `${r.taskId ? "D" : "P"}${r.number}`,
  statement: r.statement,
  why: r.why,
  step: r.step,
  origin: r.origin as Decision["origin"],
  author: authorOf(r),
  runId: r.runId,
  sessionId: r.sessionId,
  promotedMemoryId: r.promotedMemoryId,
  version: r.version,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
  deletedAt: iso(r.deletedAt),
});

export const commentJson = (r: CommentRow, readBy: PageComment["readBy"] = []): PageComment => ({
  id: r.id,
  projectId: r.projectId,
  taskId: r.taskId,
  blockId: r.blockId,
  parentId: r.parentId,
  anchor: r.anchor ?? {},
  body: r.body,
  author: authorOf(r),
  runId: r.runId,
  createdAt: r.createdAt.toISOString(),
  editedAt: iso(r.editedAt),
  resolvedAt: iso(r.resolvedAt),
  deletedAt: iso(r.deletedAt),
  readBy,
});

/** What a version row keeps of a block or a decision. */
const blockSnap = (r: BlockRow) => ({ section: r.section, kind: r.kind, body: r.body, position: r.position, deletedAt: iso(r.deletedAt) });
const decisionSnap = (r: DecisionRow) => ({ statement: r.statement, why: r.why, step: r.step, deletedAt: iso(r.deletedAt) });

/* ---------- access ---------- */

/**
 * Resolves the page, checking access: read needs it visible; write needs task-write rights there and a live task
 * (not in Trash) or project (not archived). Invisible things are not_found.
 */
export async function pageTarget(db: Db, actor: Actor, page: PageRef, mode: "read" | "write"): Promise<Target> {
  if (page.task) {
    const id = await resolveTaskId(db, actor, page.task);
    const { task, project } = await requireTask(db, actor, id, mode);
    if (mode === "write" && task.deletedAt) throw conflict("in_trash", "the task is in Trash");
    return { project, task, ref: `${project.key}-${task.number}` };
  }
  if (!page.project) throw notFound("page");
  const p = await projectFor(db, actor, page.project);
  const project = await requireProject(db, actor, p.id, mode === "write" ? "tasks" : "read");
  if (mode === "write" && project.archivedAt) throw conflict("archived", "project is archived");
  return { project, task: null, ref: null };
}

/** An agent's call about a task renews its claim and is refused while its run is paused (Task 25's gate). */
export async function gateFor(db: Db, actor: Actor, page: PageRef, now: Date): Promise<void> {
  if (actor.type !== "agent" || !page.task) return;
  const t = await pageTarget(db, actor, { task: page.task }, "read").catch(() => null);
  if (t?.task && t.ref) await gateAgent(db, actor, { id: t.task.id, ref: t.ref }, now);
}

async function runIdFor(tx: Db, actor: Actor, taskId: string | null): Promise<string | null> {
  if (actor.type !== "agent" || !taskId) return null;
  return (await liveRun(tx, actor.keyId, taskId))?.id ?? null;
}

/** One activity row (entity "page") so the change feed and open tabs hear of a notebook change. Caller holds the lock. */
export async function logPage(tx: Db, actor: Actor, rec: { id: string; kind: string; projectId: string; taskId: string | null }, action: "create" | "update" | "delete" | "restore"): Promise<void> {
  const [row] = await tx
    .insert(activity)
    .values({
      workspaceId: actor.workspaceId,
      groupId: crypto.randomUUID(),
      ...actorColumns(actor),
      entityType: "page",
      entityId: rec.id,
      action,
      before: null,
      after: { kind: rec.kind, projectId: rec.projectId, taskId: rec.taskId },
    })
    .returning({ id: activity.id });
  await tx.execute(sql`select pg_notify('jade', ${`${actor.workspaceId}:${row!.id}`})`);
}

async function writeVersion(
  tx: Db,
  actor: Actor,
  who: Author,
  ent: { type: "block" | "decision"; id: string; projectId: string; taskId: string | null; version: number },
  action: "create" | "update" | "delete" | "restore",
  before: unknown,
  after: unknown,
  runId: string | null,
  sessionId: string | null,
): Promise<void> {
  await tx.insert(blockVersions).values({
    workspaceId: actor.workspaceId,
    projectId: ent.projectId,
    taskId: ent.taskId,
    entityType: ent.type,
    entityId: ent.id,
    version: ent.version,
    action,
    before: before ?? null,
    after: after ?? null,
    authorType: who.type,
    authorId: who.id,
    authorName: who.name,
    runId,
    sessionId,
  });
}

const authorCols = (actor: Actor, who: Author) => ({
  authorType: who.type,
  authorUserId: actor.type === "agent" ? null : actor.userId,
  authorAgentKeyId: actor.type === "agent" ? actor.keyId : null,
  authorName: who.name,
});

/** Opens a write: the lock and the billing gate, then the page with write rights, the author and the agent's run. */
async function begin(tx: Db, actor: Actor, page: PageRef) {
  await lockForWrite(tx, actor);
  const target = await pageTarget(tx, actor, page, "write");
  const who = (await actorView(tx, actor)) as Author;
  const runId = await runIdFor(tx, actor, target.task?.id ?? null);
  return { target, who, runId };
}

/* ---------- blocks ---------- */

/** The block, if its page is visible (else not_found); with write rights checked when asked. */
async function loadBlock(tx: Db, actor: Actor, id: string, mode: "read" | "write"): Promise<{ row: BlockRow; target: Target }> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound("block");
  const [row] = await tx.select().from(pageBlocks).where(and(eq(pageBlocks.id, id), eq(pageBlocks.workspaceId, actor.workspaceId)));
  if (!row) throw notFound("block");
  try {
    const target = await pageTarget(tx, actor, row.taskId ? { task: row.taskId } : { project: row.projectId }, mode);
    return { row, target };
  } catch (err) {
    if (err instanceof OpsError && err.code === "not_found") throw notFound("block");
    throw err;
  }
}

const checkBody = (body: BlockBody) => guardSecret("text", body.text, body.url);

export async function createBlock(db: Db, actor: Actor, page: PageRef, input: { section: BlockSection; kind: BlockKind; body: BlockBody; position?: number }, opts: WriteOpts = {}): Promise<PageBlock> {
  checkBody(input.body);
  return db.transaction(async (tx) => {
    const { target, who, runId } = await begin(tx, actor, page);
    return insertBlock(tx, actor, target, who, runId, input, opts);
  });
}

export async function insertBlock(tx: Db, actor: Actor, target: Target, who: Author, runId: string | null, input: { section: BlockSection; kind: BlockKind; body: BlockBody; position?: number }, opts: WriteOpts): Promise<PageBlock> {
  const now = opts.now ?? new Date();
  let position = input.position;
  if (position === undefined) {
    const [m] = await tx
      .select({ p: sql<number | null>`max(${pageBlocks.position})` })
      .from(pageBlocks)
      .where(and(pageScope(target), eq(pageBlocks.section, input.section), isNull(pageBlocks.deletedAt)));
    position = Number(m?.p ?? 0) + 1;
  }
  const [row] = await tx
    .insert(pageBlocks)
    .values({
      workspaceId: actor.workspaceId,
      projectId: target.project.id,
      taskId: target.task?.id ?? null,
      pageKind: target.task ? "task" : "project",
      section: input.section,
      kind: input.kind,
      body: input.body,
      position,
      ...authorCols(actor, who),
      runId,
      sessionId: opts.sessionId ?? null,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  await writeVersion(tx, actor, who, { type: "block", id: row!.id, projectId: row!.projectId, taskId: row!.taskId, version: 1 }, "create", null, blockSnap(row!), runId, opts.sessionId ?? null);
  await logPage(tx, actor, { id: row!.id, kind: "block", projectId: row!.projectId, taskId: row!.taskId }, "create");
  return blockJson(row!);
}

const pageScope = (t: Target) => (t.task ? eq(pageBlocks.taskId, t.task.id) : and(eq(pageBlocks.projectId, t.project.id), isNull(pageBlocks.taskId)));

/** Writes a block's new state with the next version and its history row. `expected` is the version the caller read. */
export async function changeBlock(
  tx: Db,
  actor: Actor,
  row: BlockRow,
  set: Partial<Pick<BlockRow, "section" | "kind" | "body" | "position" | "deletedAt">>,
  action: "update" | "delete" | "restore",
  opts: WriteOpts & { expected?: number },
): Promise<PageBlock> {
  if (opts.expected !== undefined && opts.expected !== row.version) throw conflict("version", `the block changed since version ${opts.expected} (now ${row.version}); reload it`);
  const who = (await actorView(tx, actor)) as Author;
  const runId = await runIdFor(tx, actor, row.taskId);
  const now = opts.now ?? new Date();
  const [next] = await tx
    .update(pageBlocks)
    .set({ ...set, version: row.version + 1, updatedAt: now, editedByType: who.type, editedByName: who.name })
    .where(and(eq(pageBlocks.id, row.id), eq(pageBlocks.version, row.version)))
    .returning();
  if (!next) throw conflict("version", "the block changed meanwhile; reload it");
  await writeVersion(tx, actor, who, { type: "block", id: row.id, projectId: row.projectId, taskId: row.taskId, version: next.version }, action, blockSnap(row), blockSnap(next), runId, opts.sessionId ?? null);
  await logPage(tx, actor, { id: row.id, kind: "block", projectId: row.projectId, taskId: row.taskId }, action === "restore" ? "restore" : action === "delete" ? "delete" : "update");
  return blockJson(next);
}

export async function updateBlock(db: Db, actor: Actor, id: string, patch: { body?: BlockBody; section?: BlockSection; position?: number; version: number }, opts: WriteOpts = {}): Promise<PageBlock> {
  if (patch.body) checkBody(patch.body);
  return db.transaction(async (tx) => {
    await lockForWrite(tx, actor);
    const { row } = await loadBlock(tx, actor, id, "write");
    if (row.deletedAt) throw conflict("deleted", "the block was deleted; restore it from its history");
    const set: Partial<BlockRow> = {};
    if (patch.body) set.body = patch.body;
    if (patch.section) set.section = patch.section;
    if (patch.position !== undefined) set.position = patch.position;
    return changeBlock(tx, actor, row, set, "update", { ...opts, expected: patch.version });
  });
}

export async function deleteBlock(db: Db, actor: Actor, id: string, opts: WriteOpts = {}): Promise<PageBlock> {
  return db.transaction(async (tx) => {
    await lockForWrite(tx, actor);
    const { row } = await loadBlock(tx, actor, id, "write");
    if (row.deletedAt) return blockJson(row);
    return changeBlock(tx, actor, row, { deletedAt: opts.now ?? new Date() }, "delete", opts);
  });
}

/** Puts a block back as it was right after `version` (an edit, or the delete undone): a new version, attributed to the actor. */
export async function restoreBlock(db: Db, actor: Actor, id: string, version: number, opts: WriteOpts = {}): Promise<PageBlock> {
  return db.transaction(async (tx) => {
    await lockForWrite(tx, actor);
    const { row } = await loadBlock(tx, actor, id, "write");
    const snap = await versionSnap(tx, "block", id, version);
    const s = snap as ReturnType<typeof blockSnap>;
    return changeBlock(tx, actor, row, { section: s.section, kind: s.kind, body: s.body, position: s.position, deletedAt: null }, "restore", opts);
  });
}

/** The state a version left the record in. A delete's own version has nothing to restore: pick the one before it. */
async function versionSnap(tx: Db, type: "block" | "decision", id: string, version: number): Promise<Record<string, unknown>> {
  const [v] = await tx
    .select()
    .from(blockVersions)
    .where(and(eq(blockVersions.entityType, type), eq(blockVersions.entityId, id), eq(blockVersions.version, version)));
  if (!v) throw notFound("version");
  const after = v.after as Record<string, unknown> | null;
  if (!after || after.deletedAt) throw new OpsError("validation", "that version is a delete; restore the version before it", [{ path: ["version"] }]);
  return after;
}

export interface VersionView {
  id: number;
  entityType: "block" | "decision";
  entityId: string;
  version: number;
  action: "create" | "update" | "delete" | "restore";
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  author: Author;
  runId: string | null;
  sessionId: string | null;
  createdAt: string;
}
const versionJson = (v: typeof blockVersions.$inferSelect): VersionView => ({
  id: v.id,
  entityType: v.entityType as VersionView["entityType"],
  entityId: v.entityId,
  version: v.version,
  action: v.action as VersionView["action"],
  before: (v.before as Record<string, unknown> | null) ?? null,
  after: (v.after as Record<string, unknown> | null) ?? null,
  author: { type: v.authorType as Author["type"], id: v.authorId, name: v.authorName },
  runId: v.runId,
  sessionId: v.sessionId,
  createdAt: v.createdAt.toISOString(),
});

/** One block's or decision's history, newest first. */
export async function entityHistory(db: Db, actor: Actor, type: "block" | "decision", id: string): Promise<VersionView[]> {
  if (type === "block") await loadBlock(db, actor, id, "read");
  else await loadDecision(db, actor, id, "read");
  const rows = await db
    .select()
    .from(blockVersions)
    .where(and(eq(blockVersions.workspaceId, actor.workspaceId), eq(blockVersions.entityType, type), eq(blockVersions.entityId, id)))
    .orderBy(desc(blockVersions.version));
  return rows.map(versionJson);
}

/** A page's history (blocks and decisions on it), newest first, at most `limit`. */
export async function pageHistory(db: Db, actor: Actor, page: PageRef, limit = 200): Promise<{ target: Target; versions: VersionView[] }> {
  const target = await pageTarget(db, actor, page, "read");
  const where = target.task
    ? and(eq(blockVersions.workspaceId, actor.workspaceId), eq(blockVersions.taskId, target.task.id))
    : and(eq(blockVersions.workspaceId, actor.workspaceId), eq(blockVersions.projectId, target.project.id), isNull(blockVersions.taskId));
  const rows = await db.select().from(blockVersions).where(where).orderBy(desc(blockVersions.id)).limit(Math.max(1, Math.min(limit, 500)));
  return { target, versions: rows.map(versionJson) };
}

/* ---------- plan steps and notes ---------- */

/** The task's plan steps (blocks of kind step in the plan section), in order. */
export async function planSteps(db: Db, taskId: string): Promise<BlockRow[]> {
  return db
    .select()
    .from(pageBlocks)
    .where(and(eq(pageBlocks.taskId, taskId), eq(pageBlocks.section, "plan"), eq(pageBlocks.kind, "step"), isNull(pageBlocks.deletedAt)))
    .orderBy(asc(pageBlocks.position), asc(pageBlocks.createdAt), asc(pageBlocks.id));
}

export interface PlanInput {
  /** Replace the plan with these steps (kept in place where the text is the same at that position: states survive). */
  steps?: string[];
  /** Set step n (1-based) to `state`. */
  step?: number;
  state?: StepState;
  /** The step being worked on is done; the next to-do step starts. */
  advance?: boolean;
}

/**
 * Sets or moves the task's plan. Every step change is a versioned block edit, so a person sees who ticked what and
 * can restore it. Returns the plan as it is after.
 */
export async function setPlan(db: Db, actor: Actor, taskRef: string, input: PlanInput, opts: WriteOpts = {}): Promise<{ target: Target; plan: PageBlock[] }> {
  for (const s of input.steps ?? []) guardSecret("text", s);
  return db.transaction(async (tx) => {
    const { target, who, runId } = await begin(tx, actor, { task: taskRef });
    if (!target.task) throw notFound("task");
    let steps = await planSteps(tx, target.task.id);
    if (input.steps) {
      const want = input.steps.map((s) => s.trim()).filter(Boolean);
      for (let i = 0; i < want.length; i++) {
        const cur = steps[i];
        if (!cur) await insertBlock(tx, actor, target, who, runId, { section: "plan", kind: "step", body: { text: want[i]!, state: "todo" } }, opts);
        else if (cur.body.text !== want[i] || cur.position !== i + 1) await changeBlock(tx, actor, cur, { body: { ...cur.body, text: want[i]! }, position: i + 1 }, "update", opts);
      }
      for (const extra of steps.slice(want.length)) await changeBlock(tx, actor, extra, { deletedAt: opts.now ?? new Date() }, "delete", opts);
      steps = await planSteps(tx, target.task.id);
    }
    const setState = async (row: BlockRow, state: StepState) => {
      if (row.body.state !== state) await changeBlock(tx, actor, row, { body: { ...row.body, state } }, "update", opts);
    };
    if (input.step !== undefined) {
      const row = steps[input.step - 1];
      if (!row) throw new OpsError("validation", `the plan has ${steps.length} steps`, [{ path: ["step"] }]);
      await setState(row, input.state ?? "done");
    } else if (input.advance) {
      const doing = steps.findIndex((s) => s.body.state === "doing");
      if (doing >= 0) await setState(steps[doing]!, "done");
      const next = steps.findIndex((s, i) => i > doing && (s.body.state ?? "todo") === "todo");
      if (next >= 0) await setState(steps[next]!, "doing");
    }
    return { target, plan: (await planSteps(tx, target.task.id)).map(blockJson) };
  });
}

/**
 * Writes a note on a page: the summary (one per page: replaced, versioned), or a new note, architecture, overview or
 * handoff block.
 */
export async function writeNote(db: Db, actor: Actor, page: PageRef, text: string, section: BlockSection = "note", opts: WriteOpts = {}): Promise<{ target: Target; block: PageBlock }> {
  guardSecret("text", text);
  if (section === "plan") throw new OpsError("validation", "use the plan for steps", [{ path: ["section"] }]);
  return db.transaction(async (tx) => {
    const { target, who, runId } = await begin(tx, actor, page);
    if (section === "summary") {
      const [cur] = await tx
        .select()
        .from(pageBlocks)
        .where(and(pageScope(target), eq(pageBlocks.section, "summary"), isNull(pageBlocks.deletedAt)))
        .orderBy(asc(pageBlocks.position))
        .limit(1);
      if (cur) {
        if (cur.body.text === text) return { target, block: blockJson(cur) };
        return { target, block: await changeBlock(tx, actor, cur, { body: { ...cur.body, text } }, "update", opts) };
      }
    }
    return { target, block: await insertBlock(tx, actor, target, who, runId, { section, kind: "text", body: { text } }, opts) };
  });
}

/* ---------- decisions ---------- */

async function loadDecision(tx: Db, actor: Actor, id: string, mode: "read" | "write"): Promise<{ row: DecisionRow; target: Target }> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound("decision");
  const [row] = await tx.select().from(decisions).where(and(eq(decisions.id, id), eq(decisions.workspaceId, actor.workspaceId)));
  if (!row) throw notFound("decision");
  try {
    return { row, target: await pageTarget(tx, actor, row.taskId ? { task: row.taskId } : { project: row.projectId }, mode) };
  } catch (err) {
    if (err instanceof OpsError && err.code === "not_found") throw notFound("decision");
    throw err;
  }
}

export interface DecisionInput {
  statement: string;
  why?: string | null;
  step?: number | null;
}

/** Inserts a decision on the target with the next number (per task, or per project for project-wide ones). Caller holds the lock. */
export async function insertDecision(
  tx: Db,
  actor: Actor,
  target: Target,
  who: Author,
  input: DecisionInput,
  meta: { origin?: "manual" | "answer" | "checkpoint"; runId: string | null; sessionId?: string | null; now?: Date; groupId?: string | null },
): Promise<Decision> {
  guardSecret("text", input.statement, input.why);
  const now = meta.now ?? new Date();
  const scope = target.task ? eq(decisions.taskId, target.task.id) : and(eq(decisions.projectId, target.project.id), isNull(decisions.taskId));
  const [m] = await tx.select({ n: sql<number | null>`max(${decisions.number})` }).from(decisions).where(scope);
  const [row] = await tx
    .insert(decisions)
    .values({
      workspaceId: actor.workspaceId,
      projectId: target.project.id,
      taskId: target.task?.id ?? null,
      number: Number(m?.n ?? 0) + 1,
      statement: input.statement,
      why: input.why?.trim() ? input.why.trim() : null,
      step: input.step ?? null,
      origin: meta.origin ?? "manual",
      groupId: meta.groupId ?? null,
      runId: meta.runId,
      sessionId: meta.sessionId ?? null,
      ...authorCols(actor, who),
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  await writeVersion(tx, actor, who, { type: "decision", id: row!.id, projectId: row!.projectId, taskId: row!.taskId, version: 1 }, "create", null, decisionSnap(row!), meta.runId, meta.sessionId ?? null);
  await logPage(tx, actor, { id: row!.id, kind: "decision", projectId: row!.projectId, taskId: row!.taskId }, "create");
  return decisionJson(row!);
}

export async function createDecision(db: Db, actor: Actor, page: PageRef, input: DecisionInput, opts: WriteOpts = {}): Promise<{ target: Target; decision: Decision }> {
  guardSecret("text", input.statement, input.why);
  return db.transaction(async (tx) => {
    const { target, who, runId } = await begin(tx, actor, page);
    return { target, decision: await insertDecision(tx, actor, target, who, input, { runId, sessionId: opts.sessionId, now: opts.now }) };
  });
}

export async function changeDecision(
  tx: Db,
  actor: Actor,
  row: DecisionRow,
  set: Partial<Pick<DecisionRow, "statement" | "why" | "step" | "deletedAt" | "promotedMemoryId">>,
  action: "update" | "delete" | "restore",
  opts: WriteOpts & { expected?: number },
): Promise<Decision> {
  if (opts.expected !== undefined && opts.expected !== row.version) throw conflict("version", `the decision changed since version ${opts.expected} (now ${row.version}); reload it`);
  const who = (await actorView(tx, actor)) as Author;
  const runId = await runIdFor(tx, actor, row.taskId);
  const [next] = await tx
    .update(decisions)
    .set({ ...set, version: row.version + 1, updatedAt: opts.now ?? new Date() })
    .where(and(eq(decisions.id, row.id), eq(decisions.version, row.version)))
    .returning();
  if (!next) throw conflict("version", "the decision changed meanwhile; reload it");
  await writeVersion(tx, actor, who, { type: "decision", id: row.id, projectId: row.projectId, taskId: row.taskId, version: next.version }, action, decisionSnap(row), decisionSnap(next), runId, opts.sessionId ?? null);
  await logPage(tx, actor, { id: row.id, kind: "decision", projectId: row.projectId, taskId: row.taskId }, action);
  return decisionJson(next);
}

export async function updateDecision(db: Db, actor: Actor, id: string, patch: { statement?: string; why?: string | null; step?: number | null; version: number }, opts: WriteOpts = {}): Promise<Decision> {
  guardSecret("text", patch.statement, patch.why);
  return db.transaction(async (tx) => {
    await lockForWrite(tx, actor);
    const { row } = await loadDecision(tx, actor, id, "write");
    if (row.deletedAt) throw conflict("deleted", "the decision was deleted; restore it from its history");
    const set: Partial<DecisionRow> = {};
    if (patch.statement !== undefined) set.statement = patch.statement;
    if (patch.why !== undefined) set.why = patch.why?.trim() ? patch.why.trim() : null;
    if (patch.step !== undefined) set.step = patch.step;
    return changeDecision(tx, actor, row, set, "update", { ...opts, expected: patch.version });
  });
}

export async function deleteDecision(db: Db, actor: Actor, id: string, opts: WriteOpts = {}): Promise<Decision> {
  return db.transaction(async (tx) => {
    await lockForWrite(tx, actor);
    const { row } = await loadDecision(tx, actor, id, "write");
    if (row.deletedAt) return decisionJson(row);
    return changeDecision(tx, actor, row, { deletedAt: opts.now ?? new Date() }, "delete", opts);
  });
}

export async function restoreDecision(db: Db, actor: Actor, id: string, version: number, opts: WriteOpts = {}): Promise<Decision> {
  return db.transaction(async (tx) => {
    await lockForWrite(tx, actor);
    const { row } = await loadDecision(tx, actor, id, "write");
    const s = (await versionSnap(tx, "decision", id, version)) as ReturnType<typeof decisionSnap>;
    return changeDecision(tx, actor, row, { statement: s.statement, why: s.why, step: s.step, deletedAt: null }, "restore", opts);
  });
}

/**
 * Makes a decision a project rule: a memory entry (kind rule) with the decision's words and why, linked both ways. A
 * person's rule is live at once; an agent's waits for a person (the memory rules). Idempotent while the rule exists.
 */
export async function promoteDecision(db: Db, actor: Actor, id: string): Promise<{ decision: Decision; entry: MemoryEntry; groupId: string | null }> {
  return db.transaction(async (tx) => {
    await lockForWrite(tx, actor);
    const { row, target } = await loadDecision(tx, actor, id, "write");
    if (row.deletedAt) throw conflict("deleted", "the decision was deleted");
    if (row.promotedMemoryId) {
      const [m] = await tx.select().from(memoryEntries).where(eq(memoryEntries.id, row.promotedMemoryId));
      if (m && (m.status === "active" || m.status === "needs_review")) {
        return { decision: decisionJson(row), entry: memoryJson(m), groupId: null };
      }
    }
    const why = row.why ? ` Why: ${oneLine(row.why)}` : "";
    const full = `${oneLine(row.statement)}${why}`;
    const text = full.length > 500 ? `${full.slice(0, 499)}…` : full;
    const res = await applyOpsInTx(tx, actor, [{ op: "memory.create", projectId: target.project.id, kind: "rule", text, ...(row.taskId ? { evidence: { taskId: row.taskId } } : {}) }]);
    const entry = res.results[0] as MemoryEntry;
    const decision = await changeDecision(tx, actor, row, { promotedMemoryId: entry.id }, "update", {});
    return { decision, entry, groupId: res.groupId };
  });
}

/* ---------- comments ---------- */

async function readByOf(db: Db, ids: string[]): Promise<Map<string, PageComment["readBy"]>> {
  const out = new Map<string, PageComment["readBy"]>();
  if (!ids.length) return out;
  const rows = await db.select().from(commentDeliveries).where(inArray(commentDeliveries.commentId, ids)).orderBy(asc(commentDeliveries.deliveredAt));
  for (const r of rows) out.set(r.commentId, [...(out.get(r.commentId) ?? []), { agentKeyId: r.agentKeyId, name: r.agentName, at: r.deliveredAt.toISOString(), via: r.via }]);
  return out;
}

/** A page's comments (not deleted), oldest first, with read receipts. */
export async function listComments(db: Db, target: Target): Promise<PageComment[]> {
  const where = target.task ? eq(pageComments.taskId, target.task.id) : and(eq(pageComments.projectId, target.project.id), isNull(pageComments.taskId));
  const rows = await db.select().from(pageComments).where(and(where, isNull(pageComments.deletedAt))).orderBy(asc(pageComments.createdAt), asc(pageComments.id)).limit(500);
  const reads = await readByOf(db, rows.map((r) => r.id));
  return rows.map((r) => commentJson(r, reads.get(r.id) ?? []));
}

export interface CommentInput {
  body: string;
  blockId?: string;
  parentId?: string;
  anchor?: { section?: string; step?: number; quote?: string };
}

export async function createComment(db: Db, actor: Actor, page: PageRef, input: CommentInput, opts: WriteOpts = {}): Promise<{ target: Target; comment: PageComment }> {
  guardSecret("text", input.body, input.anchor?.quote);
  return db.transaction(async (tx) => {
    const { target, who, runId } = await begin(tx, actor, page);
    const scope = target.task ? eq(pageBlocks.taskId, target.task.id) : and(eq(pageBlocks.projectId, target.project.id), isNull(pageBlocks.taskId));
    if (input.blockId) {
      const [b] = await tx.select({ id: pageBlocks.id }).from(pageBlocks).where(and(eq(pageBlocks.id, input.blockId), scope));
      if (!b) throw new OpsError("validation", "the block is not on this page", [{ path: ["blockId"] }]);
    }
    if (input.parentId) {
      const pscope = target.task ? eq(pageComments.taskId, target.task.id) : and(eq(pageComments.projectId, target.project.id), isNull(pageComments.taskId));
      const [p] = await tx.select({ id: pageComments.id }).from(pageComments).where(and(eq(pageComments.id, input.parentId), pscope));
      if (!p) throw new OpsError("validation", "the comment replied to is not on this page", [{ path: ["parentId"] }]);
    }
    const now = opts.now ?? new Date();
    const [row] = await tx
      .insert(pageComments)
      .values({
        workspaceId: actor.workspaceId,
        projectId: target.project.id,
        taskId: target.task?.id ?? null,
        blockId: input.blockId ?? null,
        parentId: input.parentId ?? null,
        anchor: input.anchor ?? {},
        body: input.body,
        ...authorCols(actor, who),
        runId,
        createdAt: now,
      })
      .returning();
    await logPage(tx, actor, { id: row!.id, kind: "comment", projectId: row!.projectId, taskId: row!.taskId }, "create");
    return { target, comment: commentJson(row!) };
  });
}

async function loadComment(tx: Db, actor: Actor, id: string, mode: "read" | "write"): Promise<CommentRow> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound("comment");
  const [row] = await tx.select().from(pageComments).where(and(eq(pageComments.id, id), eq(pageComments.workspaceId, actor.workspaceId), isNull(pageComments.deletedAt)));
  if (!row) throw notFound("comment");
  try {
    await pageTarget(tx, actor, row.taskId ? { task: row.taskId } : { project: row.projectId }, mode);
  } catch (err) {
    if (err instanceof OpsError && err.code === "not_found") throw notFound("comment");
    throw err;
  }
  return row;
}

const isAuthor = (actor: Actor, r: CommentRow) => (actor.type === "agent" ? r.authorAgentKeyId === actor.keyId : r.authorType !== "agent" && r.authorUserId === actor.userId);

/** Only the comment's author edits its words. */
export async function editComment(db: Db, actor: Actor, id: string, body: string): Promise<PageComment> {
  guardSecret("text", body);
  return db.transaction(async (tx) => {
    await lockForWrite(tx, actor);
    const row = await loadComment(tx, actor, id, "write");
    if (!isAuthor(actor, row)) throw forbidden("only its author can edit a comment");
    const [next] = await tx.update(pageComments).set({ body, editedAt: new Date() }).where(eq(pageComments.id, id)).returning();
    await logPage(tx, actor, { id, kind: "comment", projectId: row.projectId, taskId: row.taskId }, "update");
    return commentJson(next!, (await readByOf(tx, [id])).get(id) ?? []);
  });
}

/** People resolve (or reopen) a thread. A resolved comment is no longer delivered to agents. */
export async function resolveComment(db: Db, actor: Actor, id: string, resolved: boolean): Promise<PageComment> {
  if (actor.type === "agent") throw forbidden("people resolve comments");
  return db.transaction(async (tx) => {
    await lockForWrite(tx, actor);
    const row = await loadComment(tx, actor, id, "write");
    const [next] = await tx
      .update(pageComments)
      .set(resolved ? { resolvedAt: new Date(), resolvedBy: actor.userId } : { resolvedAt: null, resolvedBy: null })
      .where(eq(pageComments.id, id))
      .returning();
    await logPage(tx, actor, { id, kind: "comment", projectId: row.projectId, taskId: row.taskId }, "update");
    return commentJson(next!, (await readByOf(tx, [id])).get(id) ?? []);
  });
}

/** The author, or the workspace owner, deletes a comment. */
export async function deleteComment(db: Db, actor: Actor, id: string): Promise<{ id: string; deleted: true }> {
  return db.transaction(async (tx) => {
    await lockForWrite(tx, actor);
    const row = await loadComment(tx, actor, id, "write");
    const owner = actor.type !== "agent" && actor.role === "owner";
    if (!isAuthor(actor, row) && !owner) throw forbidden("only its author or the workspace owner can delete a comment");
    await tx.update(pageComments).set({ deletedAt: new Date() }).where(eq(pageComments.id, id));
    await logPage(tx, actor, { id, kind: "comment", projectId: row.projectId, taskId: row.taskId }, "delete");
    return { id, deleted: true as const };
  });
}

/* ---------- comment delivery to agents ---------- */

/** People's comments are delivered for 30 days; after that they stay on the page only. */
export const COMMENT_DELIVERY_DAYS = 30;

export interface CommentForAgent {
  id: string;
  author: string;
  body: string;
  at: string;
  where: string | null;
}

const whereOf = (anchor: CommentRow["anchor"]): string | null => (anchor?.step ? `step ${anchor.step}` : anchor?.section ? `the ${anchor.section}` : null);

/**
 * People's comments on the task's page (and its project's page) this key hasn't been given yet: not resolved, not
 * deleted, from the last 30 days, oldest first, at most `limit`.
 */
export async function pendingComments(db: Db, actor: AgentActor, task: { id: string; projectId: string }, now: Date, limit = 20): Promise<CommentForAgent[]> {
  const since = new Date(now.getTime() - COMMENT_DELIVERY_DAYS * 86_400_000);
  const rows = await db
    .select()
    .from(pageComments)
    .where(
      and(
        eq(pageComments.workspaceId, actor.workspaceId),
        or(eq(pageComments.taskId, task.id), and(eq(pageComments.projectId, task.projectId), isNull(pageComments.taskId))),
        eq(pageComments.authorType, "user"),
        isNull(pageComments.deletedAt),
        isNull(pageComments.resolvedAt),
        sql`${pageComments.createdAt} >= ${since.toISOString()}::timestamptz`,
        notExists(
          db
            .select({ x: sql`1` })
            .from(commentDeliveries)
            .where(and(eq(commentDeliveries.commentId, pageComments.id), eq(commentDeliveries.agentKeyId, actor.keyId))),
        ),
      ),
    )
    .orderBy(asc(pageComments.createdAt), asc(pageComments.id))
    .limit(limit);
  return rows.map((r) => ({ id: r.id, author: r.authorName, body: r.body, at: r.createdAt.toISOString(), where: whereOf(r.anchor) }));
}

/** Records that this key was given these comments (the "Read by" receipt), once per key. */
export async function markDelivered(db: Db, actor: AgentActor, task: { id: string; projectId: string }, ids: string[], via: "brief" | "mcp" | "rest", now: Date): Promise<void> {
  if (!ids.length) return;
  await db.transaction(async (tx) => {
    await lockWorkspace(tx, actor.workspaceId);
    const [k] = await tx.select({ name: agentKeys.name }).from(agentKeys).where(eq(agentKeys.keyId, actor.keyId));
    const runId = await runIdFor(tx, actor, task.id);
    const inserted = await tx
      .insert(commentDeliveries)
      .values(ids.map((commentId) => ({ commentId, agentKeyId: actor.keyId, agentName: k?.name ?? "Agent", runId, via, deliveredAt: now })))
      .onConflictDoNothing()
      .returning({ id: commentDeliveries.commentId });
    if (inserted.length) await logPage(tx, actor, { id: task.id, kind: "read", projectId: task.projectId, taskId: task.id }, "update");
  });
}

/**
 * Gives an agent the people's comments it hasn't seen on a task (and its project), marks them read, and returns them
 * with the quoted block to append to a reply. People and tasks the key can't see get nothing.
 */
export async function deliverComments(db: Db, actor: Actor, taskIdOrRef: string, via: "mcp" | "rest", now: Date): Promise<{ comments: CommentForAgent[]; text: string | null }> {
  if (actor.type !== "agent") return { comments: [], text: null };
  const id = await resolveTaskId(db, actor, taskIdOrRef).catch(() => null);
  if (!id) return { comments: [], text: null };
  const [t] = await db.select({ id: tasks.id, projectId: tasks.projectId, number: tasks.number, key: projects.key }).from(tasks).innerJoin(projects, eq(projects.id, tasks.projectId)).where(eq(tasks.id, id));
  if (!t) return { comments: [], text: null };
  const comments = await pendingComments(db, actor, t, now);
  await markDelivered(db, actor, t, comments.map((c) => c.id), via, now);
  return { comments, text: commentsForAgent(`${t.key}-${t.number}`, comments, now.toISOString()) };
}

/* ---------- events ---------- */

export interface EventsInput {
  page: PageRef;
  sessionId?: string | null;
  client?: string | null;
  events: NotebookEvent[];
}

/**
 * Agent events (the plugin's hooks, jadectl): progress lines, files touched, failures, presence, on a task or a
 * project. Agent keys only, with write rights there. One activity row per call, so open pages update live.
 */
/** The same failure text on one task counts once in this window; one key reports at most this many failures a day per task. */
export const FAILURE_DEDUPE_DAYS = 14;
export const FAILURES_PER_DAY = 20;

export async function postEvents(db: Db, actor: Actor, input: EventsInput, now: Date): Promise<{ target: Target; accepted: number; dropped: number }> {
  if (actor.type !== "agent") throw forbidden("events come from agent keys");
  for (const e of input.events) guardSecret("text", e.text, ...(e.files ?? []).map((f) => f.path));
  return db.transaction(async (tx) => {
    const { target, who, runId } = await begin(tx, actor, input.page);
    const rows = input.events.map((e) => {
      const at = e.at ? new Date(Math.min(Date.parse(e.at), now.getTime())) : now;
      return {
        workspaceId: actor.workspaceId,
        projectId: target.project.id,
        taskId: target.task?.id ?? null,
        runId,
        agentKeyId: actor.keyId,
        actorName: who.name,
        sessionId: input.sessionId ?? null,
        client: input.client ? oneLine(input.client).slice(0, 60) : null,
        kind: e.kind,
        body: e.text ? oneLine(e.text) : null,
        data: e.files?.length ? { files: e.files } : null,
        createdAt: at,
      };
    });
    // Failures feed every brief for 14 days: the same text on the same task (or project page) counts once in that
    // window, and one key reports at most 20 a day per task, so a looping hook can't flood the brief.
    const keep: typeof rows = [];
    let dropped = 0;
    const scope = target.task ? eq(notebookEvents.taskId, target.task.id) : and(eq(notebookEvents.projectId, target.project.id), isNull(notebookEvents.taskId));
    const failures = rows.filter((r) => r.kind === "failure");
    if (failures.length) {
      const since14 = new Date(now.getTime() - FAILURE_DEDUPE_DAYS * 86_400_000).toISOString();
      const since1 = new Date(now.getTime() - 86_400_000).toISOString();
      const seen = new Set(
        (await tx.select({ body: notebookEvents.body }).from(notebookEvents).where(and(scope, eq(notebookEvents.kind, "failure"), sql`${notebookEvents.createdAt} >= ${since14}::timestamptz`))).map((r) => r.body),
      );
      const [c] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(notebookEvents)
        .where(and(scope, eq(notebookEvents.kind, "failure"), eq(notebookEvents.agentKeyId, actor.keyId), sql`${notebookEvents.createdAt} >= ${since1}::timestamptz`));
      let today = Number(c?.n ?? 0);
      for (const r of rows) {
        if (r.kind !== "failure") keep.push(r);
        else if (seen.has(r.body) || today >= FAILURES_PER_DAY) dropped++;
        else {
          seen.add(r.body);
          today++;
          keep.push(r);
        }
      }
    } else keep.push(...rows);
    if (keep.length) await tx.insert(notebookEvents).values(keep);
    if (keep.length) await logPage(tx, actor, { id: target.task?.id ?? target.project.id, kind: "events", projectId: target.project.id, taskId: target.task?.id ?? null }, "create");
    return { target, accepted: keep.length, dropped };
  });
}

/** The worker's retention: presence older than a day, every other event older than 30 days, briefs older than 180. */
export async function pruneNotebook(db: Db, now: Date): Promise<number> {
  const day = 86_400_000;
  const a = await db
    .delete(notebookEvents)
    .where(or(and(eq(notebookEvents.kind, "presence"), sql`${notebookEvents.createdAt} < ${new Date(now.getTime() - day).toISOString()}::timestamptz`), sql`${notebookEvents.createdAt} < ${new Date(now.getTime() - 30 * day).toISOString()}::timestamptz`))
    .returning({ id: notebookEvents.id });
  const b = await db.delete(briefDeliveries).where(sql`${briefDeliveries.createdAt} < ${new Date(now.getTime() - 180 * day).toISOString()}::timestamptz`).returning({ id: briefDeliveries.id });
  return a.length + b.length;
}

/** The gate for an agent's call about a record by id (a block, decision or comment on a task page): renew, or refuse while paused. */
export async function gateRecord(db: Db, actor: Actor, kind: "block" | "decision" | "comment", id: string, now: Date): Promise<void> {
  if (actor.type !== "agent" || !/^[0-9a-f-]{36}$/i.test(id)) return;
  const table = kind === "block" ? pageBlocks : kind === "decision" ? decisions : pageComments;
  const [r] = await db.select({ taskId: table.taskId }).from(table).where(and(eq(table.id, id), eq(table.workspaceId, actor.workspaceId)));
  if (r?.taskId) await gateFor(db, actor, { task: r.taskId }, now);
}

/**
 * Undo (and redo) of an answer (POST /v1/undo/:groupId on the answer's note, or undoing that undo): the decision the
 * answer made follows its note: hidden while the note is undone, back when it is redone. Versioned like any decision
 * change. Caller holds the lock, after the undo was applied.
 */
export async function undoAnswerDecisions(tx: Db, actor: Actor, groupId: string): Promise<void> {
  // The group the answer was first written in: follow undo_of back (undo of an undo of …), a few steps at most.
  let root = groupId;
  for (let i = 0; i < 20; i++) {
    const [r] = await tx.select({ undoOf: activity.undoOf }).from(activity).where(and(eq(activity.workspaceId, actor.workspaceId), eq(activity.groupId, root))).limit(1);
    if (!r?.undoOf) break;
    root = r.undoOf;
  }
  const ds = await tx.select().from(decisions).where(and(eq(decisions.workspaceId, actor.workspaceId), eq(decisions.groupId, root)));
  if (!ds.length) return;
  const notes = await tx
    .select({ id: taskNotes.id, deletedAt: taskNotes.deletedAt })
    .from(activity)
    .innerJoin(taskNotes, eq(sql`${taskNotes.id}::text`, activity.entityId))
    .where(and(eq(activity.workspaceId, actor.workspaceId), eq(activity.groupId, root), eq(activity.entityType, "note")));
  const answerLive = notes.some((n) => !n.deletedAt);
  for (const d of ds) {
    if (answerLive && d.deletedAt) await changeDecision(tx, actor, d, { deletedAt: null }, "restore", {});
    if (!answerLive && !d.deletedAt) await changeDecision(tx, actor, d, { deletedAt: new Date() }, "delete", {});
  }
}
