import { type Actor, expiredNote, NOTE_TEXT_MAX, type Op, type ReportedUsage, type RunMeta, type Task } from "@jade/core";
import { and, asc, desc, eq, inArray, isNull, ne, notInArray, or, sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { agentRuns, projects, tasks } from "../db/schema.js";
import { assertMayWrite, requireTask, visibleProjectIds } from "./access.js";
import type { EngineOp } from "./engine.js";
import { applyOpsInTx, lockWorkspace } from "./engine.js";
import { conflict, forbidden } from "./errors.js";
import { resolveTaskId } from "./queries.js";
import { leaseLapsed, leaseMinutes, liveRun, type RunRow, setRun, startRun } from "./runs.js";
import { toTask } from "./serialize.js";
import { holderIsLive } from "./taskOps.js";

/**
 * Agents take tasks (Ruling 42). An agent sees the open tasks assigned to its key, asks for the next
 * one, claims it (assignee = this key, status in_progress) so no other agent takes it, and releases it
 * (unassigned, back to todo, with an optional note). Claims and releases go through the ops engine as
 * plain task updates, so they are logged, pushed live and undoable like any other change.
 */

export type AgentActor = Extract<Actor, { type: "agent" }>;

/** Only agent keys take tasks: a person assigns in the app instead. */
export function asAgent(actor: Actor): AgentActor {
  if (actor.type !== "agent") throw forbidden("only agent keys can claim or release tasks");
  return actor;
}

const CLOSED = ["done", "cancelled"] as const;
/** The order work is taken in: most urgent first, then the earliest due date, then the list's own order. */
const WORK_ORDER = [desc(tasks.priority), sql`${tasks.due} asc nulls last`, asc(tasks.sortOrder), asc(tasks.createdAt), asc(tasks.id)];

/** Open tasks (not done, cancelled or in the Trash) assigned to this key, in projects it can still reach. */
export async function myTasks(db: Db, actor: AgentActor): Promise<Task[]> {
  const visible = await visibleProjectIds(db, actor);
  if (!visible.length) return [];
  const rows = await db
    .select({ t: tasks, key: projects.key })
    .from(tasks)
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .where(
      and(
        eq(tasks.workspaceId, actor.workspaceId),
        inArray(tasks.projectId, visible),
        eq(tasks.assigneeAgentKeyId, actor.keyId),
        isNull(tasks.deletedAt),
        notInArray(tasks.status, [...CLOSED]),
      ),
    )
    .orderBy(...WORK_ORDER);
  return rows.map((r) => toTask(r.t, r.key));
}

export interface NextTask {
  task: Task | null;
  /** "assigned": given to this key; "unassigned": free to claim in one of its projects. */
  source: "assigned" | "unassigned" | null;
}

/**
 * The one task this agent should work on next. Tasks assigned to this key come first: one it already
 * has in progress, then to do or backlog (never blocked). With `includeUnassigned`, then a to-do task with no assignee at all
 * in one of its projects, or one whose claim by another agent has lapsed (Task 25: its lease passed with no request
 * from that agent; a live claim is never offered). Archived projects are skipped. Ordered by priority, due date,
 * list order.
 */
export async function nextTask(db: Db, actor: AgentActor, opts: { includeUnassigned?: boolean; now?: Date } = {}): Promise<NextTask> {
  const visible = await visibleProjectIds(db, actor);
  if (!visible.length) return { task: null, source: null };
  const base = [eq(tasks.workspaceId, actor.workspaceId), inArray(tasks.projectId, visible), isNull(tasks.deletedAt), isNull(projects.archivedAt)];
  const first = async (...conds: Parameters<typeof and>) => {
    const [r] = await db
      .select({ t: tasks, key: projects.key })
      .from(tasks)
      .innerJoin(projects, eq(projects.id, tasks.projectId))
      .where(and(...base, ...conds))
      // What this key already has in progress comes before anything new.
      .orderBy(sql`case when ${tasks.status} = 'in_progress' then 0 else 1 end`, ...WORK_ORDER)
      .limit(1);
    return r ? toTask(r.t, r.key) : null;
  };
  const mine = await first(eq(tasks.assigneeAgentKeyId, actor.keyId), inArray(tasks.status, ["in_progress", "todo", "backlog"]));
  if (mine) return { task: mine, source: "assigned" };
  if (!opts.includeUnassigned) return { task: null, source: null };
  const now = opts.now ?? new Date();
  // Another agent's claim whose lease lapsed: its live run, unpaused, lease passed (the worker frees it soon).
  const lapsed = sql`exists (select 1 from ${agentRuns} r where r.task_id = ${tasks.id} and r.agent_key_id = ${tasks.assigneeAgentKeyId}
    and r.ended_at is null and r.paused_at is null and r.lease_expires_at <= ${now.toISOString()}::timestamptz)`;
  const free = await first(
    isNull(tasks.assigneeUserId),
    or(
      and(isNull(tasks.assigneeAgentKeyId), eq(tasks.status, "todo")),
      and(ne(tasks.assigneeAgentKeyId, actor.keyId), eq(tasks.status, "in_progress"), lapsed),
    ),
  );
  return free ? { task: free, source: "unassigned" } : { task: null, source: null };
}

export interface TakeResult {
  task: Task;
  /** The change group to undo, or null when nothing changed (already claimed by this key). */
  groupId: string | null;
  /** The agent's run on the task (Task 25): started by this claim, or the one already live. */
  run?: RunRow;
}

/**
 * Claims a task for this key, atomically under the workspace lock: unassigned or already ours →
 * assigned to us and in progress. Another agent's → conflict "claimed"; a person's → conflict
 * "assigned_to_person"; done or cancelled → conflict "closed"; in the Trash → conflict "in_trash".
 * A holder whose key was revoked or can no longer reach the project counts as nobody (Ruling 46), and so does a
 * claim whose lease lapsed (Task 25): taking it over ends that run as expired, with the expiry line on the timeline.
 * Claiming a task this key already holds in progress changes nothing but renews its lease.
 * The claim starts the agent's run (Task 25) before the change, so the claim itself is part of the run (Undo run).
 */
export async function claimTask(db: Db, actor: AgentActor, idOrRef: string, opts: { meta?: RunMeta; now?: Date } = {}): Promise<TakeResult> {
  assertMayWrite(actor, "tasks");
  const now = opts.now ?? new Date();
  return db.transaction(async (tx) => {
    await lockWorkspace(tx, actor.workspaceId);
    const id = await resolveTaskId(tx, actor, idOrRef);
    const { task } = await requireTask(tx, actor, id, "write");
    if (task.deletedAt) throw conflict("in_trash", "task is in the Trash");
    if ((CLOSED as readonly string[]).includes(task.status)) throw conflict("closed", "task is already done or cancelled");
    if (task.assigneeUserId) throw conflict("assigned_to_person", "task is assigned to a person");
    const holder = task.assigneeAgentKeyId && task.assigneeAgentKeyId !== actor.keyId ? task.assigneeAgentKeyId : null;
    // A holder whose key was revoked, lost the project, or whose lease lapsed no longer holds it: the task is free.
    if (holder && (await holderIsLive(tx, actor.workspaceId, holder, task.projectId, task.id, now))) {
      throw conflict("claimed", "another agent has claimed this task");
    }
    const lapsedRun = holder ? await liveRun(tx, holder, task.id) : null;
    const unchanged = task.assigneeAgentKeyId === actor.keyId && task.status === "in_progress";
    const { run } = await startRun(tx, actor, task, now, opts.meta);
    const ops: EngineOp[] = [{ op: "task.update", id, patch: { assigneeAgentKeyId: actor.keyId, status: "in_progress" } }];
    if (lapsedRun && leaseLapsed(lapsedRun, now)) {
      ops.push({ op: "note.internal", taskId: id, kind: "system", text: expiredNote(lapsedRun.agentName, await leaseMinutes(tx, actor.workspaceId)), data: { type: "expired", runId: lapsedRun.id } });
    }
    const res = await applyOpsInTx(tx, actor, ops, { now });
    return { task: res.results[0] as Task, groupId: unchanged ? null : res.groupId, run };
  });
}

/**
 * Hands a claimed task back: unassigned and to do. A `note` (why, and what the next person should know) goes on the
 * task's timeline in the same change group (Task 24; it is no longer appended to the description). Only the key
 * holding the task can release it; anything else is conflict "not_claimed". A done or cancelled task is conflict
 * "closed".
 */
export async function releaseTask(db: Db, actor: AgentActor, idOrRef: string, opts: { note?: string } = {}): Promise<TakeResult> {
  assertMayWrite(actor, "tasks");
  const note = opts.note?.trim();
  return db.transaction(async (tx) => {
    await lockWorkspace(tx, actor.workspaceId);
    const id = await resolveTaskId(tx, actor, idOrRef);
    const { task } = await requireTask(tx, actor, id, "write");
    if (task.deletedAt) throw conflict("in_trash", "task is in the Trash");
    if (task.assigneeAgentKeyId !== actor.keyId) throw conflict("not_claimed", "this key does not hold the task");
    if ((CLOSED as readonly string[]).includes(task.status)) throw conflict("closed", "task is already done or cancelled");
    const ops: Op[] = [{ op: "task.update", id, patch: { assigneeAgentKeyId: null, status: "todo" } }];
    if (note) ops.push({ op: "note.create", taskId: id, text: note.slice(0, NOTE_TEXT_MAX) });
    const res = await applyOpsInTx(tx, actor, ops);
    return { task: res.results[0] as Task, groupId: res.groupId };
  });
}

/**
 * Marks a task done (MCP complete_task, POST /v1/tasks/:ref/complete). Its agent's run ends as done; `usage`, when
 * the agent reports it (tokens, cost), is kept on that run and shown in mission control. Never estimated.
 */
export async function completeTask(db: Db, actor: Actor, idOrRef: string, opts: { usage?: ReportedUsage } = {}): Promise<{ task: Task; groupId: string }> {
  assertMayWrite(actor, "tasks");
  return db.transaction(async (tx) => {
    await lockWorkspace(tx, actor.workspaceId);
    const id = await resolveTaskId(tx, actor, idOrRef);
    const res = await applyOpsInTx(tx, actor, [{ op: "task.update", id, patch: { status: "done" } }]);
    const usage = opts.usage && Object.keys(opts.usage).length ? opts.usage : null;
    if (usage && actor.type === "agent") {
      for (const runId of res.endedRuns ?? []) {
        const [r] = await tx.select({ key: agentRuns.agentKeyId }).from(agentRuns).where(eq(agentRuns.id, runId));
        if (r?.key === actor.keyId) await setRun(tx, runId, { usage });
      }
    }
    return { task: res.results[0] as Task, groupId: res.groupId };
  });
}
