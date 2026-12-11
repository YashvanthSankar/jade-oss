import type { Actor, Project, Status, Task } from "@jade/core";
import { and, desc, eq, gt, inArray, isNotNull, isNull, notInArray, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client.js";
import { activity, agentKeys, projects, tasks, users } from "../db/schema.js";
import { visibleProjectIds } from "./access.js";
import { notFound } from "./errors.js";
import { toProject, toTask } from "./serialize.js";

/** Read-side queries. Everything is scoped to what the actor can see; writes go through applyOps only. */

export async function listProjects(db: Db, actor: Actor): Promise<Project[]> {
  const ids = await visibleProjectIds(db, actor);
  if (!ids.length) return [];
  const rows = await db.select().from(projects).where(inArray(projects.id, ids)).orderBy(projects.createdAt, projects.id);
  return rows.map(toProject);
}

export interface TaskFilter {
  projectKey?: string;
  status?: Status;
  includeDone?: boolean;
  /** "live" = not deleted (default); "trash" = deleted since `trashSince`. */
  scope?: "live" | "trash";
  trashSince?: Date;
}

export async function listTasks(db: Db, actor: Actor, f: TaskFilter = {}): Promise<Task[]> {
  const visible = await visibleProjectIds(db, actor);
  if (!visible.length) return [];
  const conds = [eq(tasks.workspaceId, actor.workspaceId), inArray(tasks.projectId, visible)];
  if (f.scope === "trash") conds.push(isNotNull(tasks.deletedAt), gt(tasks.deletedAt, f.trashSince ?? new Date(0)));
  else conds.push(isNull(tasks.deletedAt));
  if (f.projectKey) conds.push(eq(projects.key, f.projectKey.toUpperCase()));
  if (f.status) conds.push(eq(tasks.status, f.status));
  else if (!f.includeDone && f.scope !== "trash") conds.push(notInArray(tasks.status, ["done", "cancelled"]));
  const rows = await db
    .select({ t: tasks, key: projects.key })
    .from(tasks)
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .where(and(...conds))
    .orderBy(f.scope === "trash" ? desc(tasks.deletedAt) : sql`${tasks.sortOrder}, ${tasks.createdAt}, ${tasks.id}`);
  return rows.map((r) => toTask(r.t, r.key));
}

const REF = /^([A-Za-z][A-Za-z0-9]{1,4})-(\d{1,9})$/;

/** Resolves a uuid or a ref like "UNS-12" (any case) to a task id the actor can see (Trash included). */
export async function resolveTaskId(db: Db, actor: Actor, idOrRef: string): Promise<string> {
  if (z.uuid().safeParse(idOrRef).success) return idOrRef;
  const m = REF.exec(idOrRef);
  if (!m) throw notFound("task");
  const visible = await visibleProjectIds(db, actor);
  if (!visible.length) throw notFound("task");
  const [row] = await db
    .select({ id: tasks.id })
    .from(tasks)
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .where(
      and(
        eq(tasks.workspaceId, actor.workspaceId),
        inArray(tasks.projectId, visible),
        eq(projects.key, m[1]!.toUpperCase()),
        eq(tasks.number, Number(m[2])),
      ),
    );
  if (!row) throw notFound("task");
  return row.id;
}

/** One task by uuid or ref, if the actor can see its project (Trash included). Anything else is not_found. */
export async function getTask(db: Db, actor: Actor, idOrRef: string): Promise<Task> {
  const id = await resolveTaskId(db, actor, idOrRef);
  const [row] = await db
    .select({ t: tasks, p: projects })
    .from(tasks)
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .where(and(eq(tasks.id, id), eq(tasks.workspaceId, actor.workspaceId)));
  if (!row || !(await visibleProjectIds(db, actor)).includes(row.p.id)) throw notFound("task");
  return toTask(row.t, row.p.key);
}

export interface TaskActivityLine {
  id: number;
  groupId: string;
  actor: { type: "user" | "ai" | "agent"; id: string | null; name: string | null };
  action: "create" | "update" | "delete" | "restore";
  /** The fields this change wrote (create: none). */
  fields: string[];
  /** Old and new values of those fields; project ids are left out (the old one may be a project the reader can't see). */
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  createdAt: string;
  undoneAt: string | null;
  undoOf: string | null;
}

const HIDDEN_FIELDS = new Set(["projectId", "workspaceId"]);
const strip = (v: unknown): Record<string, unknown> | null => {
  if (!v || typeof v !== "object") return null;
  return Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([k]) => !HIDDEN_FIELDS.has(k)));
};

/** The latest changes to one task the actor can see, newest first, with who made them. */
export async function taskActivity(db: Db, actor: Actor, idOrRef: string, limit: number): Promise<TaskActivityLine[]> {
  const task = await getTask(db, actor, idOrRef);
  const rows = await db
    .select()
    .from(activity)
    .where(and(eq(activity.workspaceId, actor.workspaceId), eq(activity.entityType, "task"), eq(activity.entityId, task.id)))
    .orderBy(desc(activity.id))
    .limit(Math.max(1, Math.min(limit, 100)));
  const userIds = [...new Set(rows.filter((r) => r.actorType !== "agent" && r.actorId).map((r) => r.actorId!))];
  const keyIds = [...new Set(rows.filter((r) => r.actorType === "agent" && r.actorId).map((r) => r.actorId!))];
  const names = new Map<string, string>();
  if (userIds.length) {
    const us = await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, userIds.filter((u) => z.uuid().safeParse(u).success)));
    for (const u of us) names.set(u.id, u.name);
  }
  if (keyIds.length) {
    const ks = await db
      .select({ id: agentKeys.keyId, name: agentKeys.name })
      .from(agentKeys)
      .where(and(eq(agentKeys.workspaceId, actor.workspaceId), inArray(agentKeys.keyId, keyIds)));
    for (const k of ks) names.set(k.id, k.name);
  }
  return rows.map((r) => {
    const before = strip(r.before);
    const after = strip(r.after);
    return {
      id: r.id,
      groupId: r.groupId,
      actor: { type: r.actorType as TaskActivityLine["actor"]["type"], id: r.actorId, name: r.actorId ? (names.get(r.actorId) ?? null) : null },
      action: r.action as TaskActivityLine["action"],
      fields: r.action === "update" ? Object.keys(after ?? {}).filter((k) => k !== "updatedAt") : [],
      before: r.action === "update" ? before : null,
      after: r.action === "update" ? after : null,
      createdAt: r.createdAt.toISOString(),
      undoneAt: r.undoneAt ? r.undoneAt.toISOString() : null,
      undoOf: r.undoOf,
    };
  });
}
