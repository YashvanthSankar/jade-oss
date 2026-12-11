import type { Op, Task } from "@jade/core";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { nextTaskNumber } from "../db/client.js";
import { agentKeys, members, tasks } from "../db/schema.js";
import { keyAccess } from "../agents/keys.js";
import { assertMayWrite, requireProject, requireTask } from "./access.js";
import { type Ctx, logChange, TaskRevertSet } from "./context.js";
import { conflict, forbidden, OpsError } from "./errors.js";
import { claimLapsed, ensureRunForHolder, syncRunsAfterTaskChange } from "./runs.js";
import { changedFields, pick, type TaskJson, taskJson, toColumns, toTask } from "./serialize.js";

type OpOf<K extends Op["op"]> = Extract<Op, { op: K }>;
const isUuid = (v: unknown) => z.uuid().safeParse(v).success;

/** Walks up from the proposed parent; reaching the task itself would make a loop. */
async function assertNoCycle(tx: Ctx["tx"], selfId: string, parentId: string): Promise<void> {
  const seen = new Set<string>();
  for (let cur: string | null = parentId; cur && !seen.has(cur); ) {
    if (cur === selfId) throw new OpsError("validation", "a task cannot be placed under its own subtask", [{ path: ["parentId"] }]);
    seen.add(cur);
    const [row] = await tx.select({ p: tasks.parentId }).from(tasks).where(eq(tasks.id, cur));
    cur = row?.p ?? null;
  }
}

/**
 * Parent and assignees must exist in the actor's workspace (and the parent must be visible).
 * A new agent assignee must also be an active key that can reach `projectId` (Ruling 42); undo's
 * internal path only checks the workspace, so restoring an old assignment never fails on a revoked key.
 */
async function checkRefs(
  ctx: Ctx,
  fields: Record<string, unknown>,
  selfId: string | null,
  agentCheck: { projectId: string; current: string | null; mode: "public" | "internal" },
): Promise<void> {
  const { tx, actor } = ctx;
  const { parentId, assigneeUserId, assigneeAgentKeyId } = fields;
  if (typeof parentId === "string") {
    if (parentId === selfId) throw new OpsError("validation", "a task cannot be its own parent");
    await requireTask(tx, actor, parentId, "read");
    if (selfId) await assertNoCycle(tx, selfId, parentId);
  }
  if (typeof assigneeUserId === "string") {
    const ok =
      isUuid(assigneeUserId) &&
      (await tx
        .select({ u: members.userId })
        .from(members)
        .where(and(eq(members.workspaceId, actor.workspaceId), eq(members.userId, assigneeUserId)))).length > 0;
    if (!ok) throw new OpsError("validation", "assignee is not a member of this workspace");
  }
  if (typeof assigneeAgentKeyId === "string") {
    const bad = new OpsError("validation", "this agent can't take tasks in this project", [{ path: ["assigneeAgentKeyId"] }]);
    // An agent taking a task itself was verified on this request (active key, project in reach).
    const self = actor.type === "agent" && actor.keyId === assigneeAgentKeyId && actor.projectIds.includes(agentCheck.projectId);
    if (self) return;
    const [row] = await tx
      .select()
      .from(agentKeys)
      .where(and(eq(agentKeys.workspaceId, actor.workspaceId), eq(agentKeys.keyId, assigneeAgentKeyId)));
    if (!row) throw new OpsError("validation", "assignee agent key not found in this workspace", [{ path: ["assigneeAgentKeyId"] }]);
    if (agentCheck.mode === "internal" || assigneeAgentKeyId === agentCheck.current) return;
    const access = await keyAccess(tx, row);
    if (!access || !access.projectIds.includes(agentCheck.projectId) || !access.scopes.includes("tasks:write")) throw bad;
  }
}

/**
 * Whether the agent key holding a task still counts as holding it (Ruling 46): it exists, is not
 * revoked, can still reach the project, and can still write tasks (a key narrowed to read-only, or one
 * whose creator became a viewer, can't work on it). A holder that fails this is treated as nobody, so the
 * task is free to claim (and the app hides its "working" marker). With the task id (Task 25), a claim whose lease
 * has lapsed (no request from the key about the task for the workspace's lease, and not paused) holds nothing
 * either, even before the worker puts the task back in the queue.
 */
export async function holderIsLive(tx: Ctx["tx"], workspaceId: string, keyId: string, projectId: string, taskId?: string, now: Date = new Date()): Promise<boolean> {
  if (!(await agentReaches(tx, workspaceId, keyId)).has(projectId)) return false;
  return !(taskId && (await claimLapsed(tx, keyId, taskId, now)));
}

/** The projects an agent key can take tasks in right now: live, with tasks:write. Empty for anything else. */
async function agentReaches(tx: Ctx["tx"], workspaceId: string, keyId: string): Promise<Set<string>> {
  const [row] = await tx
    .select()
    .from(agentKeys)
    .where(and(eq(agentKeys.workspaceId, workspaceId), eq(agentKeys.keyId, keyId)));
  if (!row) return new Set();
  const access = await keyAccess(tx, row);
  return access?.scopes.includes("tasks:write") ? new Set(access.projectIds) : new Set();
}

/**
 * An agent key changes who holds a task only the way claim and release do (Ruling 42/46), whichever
 * route it writes through, undo included: take a task nobody (live) holds, or hand back its own. So a
 * PATCH or an undo can't take a task another agent claimed or one a person holds, and agents never
 * assign people.
 */
async function assertAgentAssigneeChange(ctx: Ctx, keyId: string, cur: TaskJson, set: Record<string, unknown>): Promise<void> {
  if ("assigneeUserId" in set && set.assigneeUserId !== cur.assigneeUserId) throw forbidden("agent keys can't assign tasks to people");
  if (!("assigneeAgentKeyId" in set) || set.assigneeAgentKeyId === cur.assigneeAgentKeyId) return;
  if (set.assigneeAgentKeyId === null && cur.assigneeAgentKeyId === keyId) return; // release
  if (set.assigneeAgentKeyId !== keyId) throw forbidden("an agent key can only take tasks for itself");
  if (cur.assigneeUserId) throw conflict("assigned_to_person", "task is assigned to a person");
  if (cur.assigneeAgentKeyId && (await holderIsLive(ctx.tx, ctx.actor.workspaceId, cur.assigneeAgentKeyId, cur.projectId, cur.id, ctx.now))) {
    throw conflict("claimed", "another agent has claimed this task");
  }
}

/**
 * A cross-project move (Task 16 follow-up). An agent can't carry off a task another live agent holds:
 * that would strand the holder (conflict "claimed", as a claim would get). And whoever moves it, an agent
 * assignee that can't take tasks in the target project is cleared in the same change, so it is logged
 * and undone with the move. Mutates `set`.
 */
async function moveKeepsReachableAgent(ctx: Ctx, cur: TaskJson, set: Record<string, unknown>, targetId: string): Promise<void> {
  const { actor } = ctx;
  const holder = cur.assigneeAgentKeyId;
  if (actor.type === "agent" && holder && holder !== actor.keyId && !("assigneeAgentKeyId" in set)) {
    if (await holderIsLive(ctx.tx, actor.workspaceId, holder, cur.projectId, cur.id, ctx.now)) throw conflict("claimed", "another agent has claimed this task");
  }
  if ("assigneeAgentKeyId" in set || typeof set.assigneeUserId === "string") return; // checkRefs judges a new one
  if (!holder) return;
  // An agent moving its own task: the request already proved it reaches the target.
  if (actor.type === "agent" && actor.keyId === holder && actor.projectIds.includes(targetId) && actor.scopes.includes("tasks:write")) return;
  if (!(await agentReaches(ctx.tx, actor.workspaceId, holder)).has(targetId)) set.assigneeAgentKeyId = null;
}

/**
 * A task has at most one assignee (Ruling 46): setting a person clears the agent and setting an agent
 * clears the person. Naming both at once is invalid. Mutates `set`.
 */
function oneAssignee(set: Record<string, unknown>): void {
  const user = typeof set.assigneeUserId === "string";
  const agent = typeof set.assigneeAgentKeyId === "string";
  if (user && agent) throw new OpsError("validation", "a task has one assignee: a person or an agent", [{ path: ["assigneeAgentKeyId"] }]);
  if (user) set.assigneeAgentKeyId = null;
  if (agent) set.assigneeUserId = null;
}

export async function createTask(ctx: Ctx, op: OpOf<"task.create">): Promise<Task> {
  const { tx, actor } = ctx;
  assertMayWrite(actor, "tasks");
  const project = await requireProject(tx, actor, op.projectId, "tasks");
  const fields: Record<string, unknown> = { ...op };
  delete fields.op;
  delete fields.projectId;
  if (project.archivedAt) throw conflict("archived", "project is archived");
  // An agent may create a task for itself or for nobody, never for a person or another agent.
  if (actor.type === "agent") {
    if (fields.assigneeUserId != null) throw forbidden("agent keys can't assign tasks to people");
    if (fields.assigneeAgentKeyId != null && fields.assigneeAgentKeyId !== actor.keyId) throw forbidden("an agent key can only take tasks for itself");
  }
  oneAssignee(fields);
  await checkRefs(ctx, fields, null, { projectId: project.id, current: null, mode: "public" });
  const number = await nextTaskNumber(tx, project.id);
  const [row] = await tx
    .insert(tasks)
    .values({ ...(toColumns(fields) as Partial<typeof tasks.$inferInsert>), title: op.title, workspaceId: actor.workspaceId, projectId: project.id, number })
    .returning();
  // A task an agent creates for itself in progress gets its run first, so the create belongs to that run.
  await ensureRunForHolder(ctx, null, taskJson(row!));
  await logChange(ctx, "task", row!.id, "create", null, taskJson(row!));
  return toTask(row!, project.key);
}

/**
 * The one path for changing an existing task. `next` gets the current task (JSON-shaped) and returns
 * the fields to set. Moving to another project takes a new number there unless `number` is given (undo).
 * Writes nothing, and logs nothing, when no field actually changes.
 */
async function changeTask(
  ctx: Ctx,
  id: string,
  action: "update" | "delete" | "restore",
  next: (cur: TaskJson) => Record<string, unknown>,
  /** "public" ops obey the Trash and archive rules; undo's internal revert path does not. */
  mode: "public" | "internal" = "public",
): Promise<Task> {
  const { tx, actor } = ctx;
  assertMayWrite(actor, "tasks");
  const { task, project } = await requireTask(tx, actor, id, "write");
  const cur = taskJson(task);
  if (mode === "public" && action === "update" && task.deletedAt) throw conflict("in_trash", "task is in the Trash");
  const set = Object.fromEntries(Object.entries(next(cur)).filter(([, v]) => v !== undefined));
  let target = project;
  const crossProject = typeof set.projectId === "string" && set.projectId !== task.projectId;
  if (crossProject) {
    target = await requireProject(tx, actor, set.projectId as string, "tasks");
    if (mode === "public" && target.archivedAt) throw conflict("archived", "project is archived");
    set.number ??= await nextTaskNumber(tx, target.id);
  }
  if (actor.type === "agent") await assertAgentAssigneeChange(ctx, actor.keyId, cur, set);
  if (crossProject && mode === "public") await moveKeepsReachableAgent(ctx, cur, set, target.id);
  oneAssignee(set);
  await checkRefs(ctx, set, id, { projectId: target.id, current: task.assigneeAgentKeyId, mode });
  const changed = changedFields(cur, set);
  // A cross-project move always logs `number`, even if equal on both sides (INB-1 → NEW-1), so undo
  // restores the exact old number instead of taking a new one.
  if (crossProject && !changed.includes("number")) changed.push("number");
  if (!changed.length) return toTask(task, project.key);
  const [row] = await tx
    .update(tasks)
    .set({ ...(toColumns(pick(set, changed)) as Partial<typeof tasks.$inferInsert>), updatedAt: ctx.now })
    .where(eq(tasks.id, id))
    .returning();
  const after = taskJson(row!);
  // A change that makes an agent the in-progress holder starts its run first, so the change belongs to that run.
  await ensureRunForHolder(ctx, cur, after);
  await logChange(ctx, "task", id, action, pick(cur, changed), pick(after, changed));
  // A run ends when its task is done, cancelled, in the Trash or no longer its agent's (Task 25).
  await syncRunsAfterTaskChange(ctx, cur, after);
  return toTask(row!, target.key);
}

export const updateTask = (ctx: Ctx, op: OpOf<"task.update">) => changeTask(ctx, op.id, "update", () => op.patch);

export const moveTask = (ctx: Ctx, op: OpOf<"task.move">) =>
  changeTask(ctx, op.id, "update", () => ({ status: op.status, sortOrder: op.sortOrder, projectId: op.projectId }));

export const deleteTask = (ctx: Ctx, id: string) =>
  changeTask(ctx, id, "delete", (cur) => (cur.deletedAt ? {} : { deletedAt: ctx.now.toISOString() }));

export const restoreTask = (ctx: Ctx, id: string) => changeTask(ctx, id, "restore", () => ({ deletedAt: null }));

/** Undo only: write logged `before` values back. */
export function revertTask(ctx: Ctx, id: string, set: Record<string, unknown>): Promise<Task> {
  const parsed = TaskRevertSet.safeParse(set);
  if (!parsed.success) throw new OpsError("validation", "cannot revert these fields", parsed.error.issues);
  return changeTask(ctx, id, "update", () => parsed.data, "internal");
}
