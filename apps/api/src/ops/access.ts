import type { Actor } from "@jade/core";
import { and, eq, inArray, or } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { projectMembers, projects, tasks } from "../db/schema.js";
import { forbidden, notFound } from "./errors.js";
import type { ProjectRow, TaskRow } from "./serialize.js";

/**
 * Who can see and change what. Rules:
 * - everything is scoped to actor.workspaceId; anything else is not_found;
 * - a private project is visible only to the workspace owner and its project members;
 * - an agent sees only its projectIds, needs `tasks:write` for task writes, and never writes projects;
 * - viewers never write;
 * - invisible things are reported as not_found, never forbidden, so they don't leak.
 */

type HumanActor = Extract<Actor, { type: "user" | "ai" }>;
const isHuman = (a: Actor): a is HumanActor => a.type !== "agent";

/** The activity log's actor columns for this actor. */
export const actorColumns = (a: Actor) =>
  a.type === "agent" ? { actorType: "agent" as const, actorId: a.keyId } : { actorType: a.type, actorId: a.userId };

export async function canReadProject(db: Db, actor: Actor, p: Pick<ProjectRow, "id" | "workspaceId" | "private">): Promise<boolean> {
  if (p.workspaceId !== actor.workspaceId) return false;
  if (!isHuman(actor)) return actor.projectIds.includes(p.id);
  if (!p.private || actor.role === "owner") return true;
  const m = await db
    .select({ p: projectMembers.projectId })
    .from(projectMembers)
    .where(and(eq(projectMembers.projectId, p.id), eq(projectMembers.userId, actor.userId)));
  return m.length > 0;
}

/** Write rights once a project is known to be visible: tasks in it, or (humans only) the project itself. */
export function canWriteVisible(actor: Actor, target: "tasks" | "project"): boolean {
  if (isHuman(actor)) return actor.role !== "viewer";
  return target === "tasks" && actor.scopes.includes("tasks:write");
}

/** Throws forbidden when the actor may never write this kind of thing (checked before any lookup). */
export function assertMayWrite(actor: Actor, target: "tasks" | "project"): void {
  if (isHuman(actor) && actor.role === "viewer") throw forbidden("viewers cannot make changes");
  if (!isHuman(actor) && target === "project") throw forbidden("agent keys cannot change projects");
}

/** Ids of every project in the workspace the actor can see (archived included). */
export async function visibleProjectIds(db: Db, actor: Actor): Promise<string[]> {
  const inWs = eq(projects.workspaceId, actor.workspaceId);
  let where;
  if (!isHuman(actor)) {
    if (actor.projectIds.length === 0) return [];
    where = and(inWs, inArray(projects.id, actor.projectIds));
  } else if (actor.role === "owner") {
    where = inWs;
  } else {
    const mine = db.select({ id: projectMembers.projectId }).from(projectMembers).where(eq(projectMembers.userId, actor.userId));
    where = and(inWs, or(eq(projects.private, false), inArray(projects.id, mine)));
  }
  const rows = await db.select({ id: projects.id }).from(projects).where(where).orderBy(projects.createdAt, projects.id);
  return rows.map((r) => r.id);
}

/** Loads a project the actor can see, checking write rights when asked. */
export async function requireProject(db: Db, actor: Actor, id: string, mode: "read" | "tasks" | "project"): Promise<ProjectRow> {
  const [p] = await db.select().from(projects).where(and(eq(projects.id, id), eq(projects.workspaceId, actor.workspaceId)));
  if (!p || !(await canReadProject(db, actor, p))) throw notFound("project");
  if (mode !== "read" && !canWriteVisible(actor, mode)) throw forbidden();
  return p;
}

/** Loads a task (Trash included) whose project the actor can see, plus that project. */
export async function requireTask(db: Db, actor: Actor, id: string, mode: "read" | "write"): Promise<{ task: TaskRow; project: ProjectRow }> {
  const [task] = await db.select().from(tasks).where(and(eq(tasks.id, id), eq(tasks.workspaceId, actor.workspaceId)));
  if (!task) throw notFound("task");
  const [project] = await db.select().from(projects).where(eq(projects.id, task.projectId));
  if (!project || !(await canReadProject(db, actor, project))) throw notFound("task");
  if (mode === "write" && !canWriteVisible(actor, "tasks")) throw forbidden();
  return { task, project };
}
