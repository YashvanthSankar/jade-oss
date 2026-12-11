import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, isNull, ne } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { Scope } from "@jade/core";
import { DEFAULT_SCOPES, createAgentKey, keyAccess } from "../agents/keys.js";
import { requireActor } from "../auth/middleware.js";
import type { AppDeps, AppEnv } from "../auth/types.js";
import type { Db } from "../db/client.js";
import { activity, agentKeys, agentRuns, projects, tasks, users } from "../db/schema.js";
import { endRun } from "../ops/runs.js";
import { visibleProjectIds } from "../ops/access.js";
import { lockWorkspace } from "../ops/engine.js";
import { assertKeyAllowed, assertWritable } from "../billing/gate.js";
import { conflict, forbidden, notFound, OpsError } from "../ops/errors.js";
import { asAgent, myTasks, nextTask } from "../ops/agentTasks.js";
import { resumePacket } from "../ops/memoryQueries.js";
import { NextTaskQuery } from "./bodies.js";
import { parseBody, parseQuery } from "./http.js";

/**
 * A key reaches either a list of projects (projectIds) or, with allProjects true, every project its creator can see,
 * including ones made later (Task 17b). One or the other, never both.
 */
export const CreateBody = z
  .object({
    name: z.string().trim().min(1).max(100),
    projectIds: z.array(z.uuid()).max(200).optional(),
    allProjects: z.boolean().optional(),
    scopes: z.array(Scope).min(1).max(3).optional(),
  })
  .refine((b) => (b.allProjects ? !b.projectIds?.length : (b.projectIds?.length ?? 0) > 0), {
    message: "give projectIds, or allProjects: true (not both)",
    path: ["projectIds"],
  });

/**
 * PATCH /v1/agents/:keyId (Ruling 47): any of name, projects and scopes. At least one field; projectIds and
 * scopes replace the key's lists. allProjects: true turns the key into one for all projects (its list is dropped);
 * allProjects: false turns it back, and then needs projectIds.
 */
export const PatchBody = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    projectIds: z.array(z.uuid()).min(1).max(200).optional(),
    allProjects: z.boolean().optional(),
    scopes: z.array(Scope).min(1).max(3).optional(),
  })
  .strict()
  .refine((b) => b.name !== undefined || b.projectIds !== undefined || b.allProjects !== undefined || b.scopes !== undefined, { message: "nothing to change" })
  .refine((b) => !(b.allProjects === true && b.projectIds !== undefined), { message: "give projectIds, or allProjects: true (not both)", path: ["projectIds"] });

type KeyRow = typeof agentKeys.$inferSelect;
/** A project a key can reach right now, by id and its readable key ("ORB"). */
export interface ReachableProject {
  id: string;
  key: string;
}

/**
 * What a key looks like to the app. Never the key, the secret or the hash. `canSee` is what the key reaches
 * right now (its projects, or all its creator's for an allProjects key, narrowed by its creator's current standing;
 * empty once revoked), with project keys, limited to projects the reader can see. `projectIds` too lists only what
 * the reader can see (a member never learns a private project's id); `hiddenProjectCount` counts the rest.
 */
const view = (k: KeyRow, canSee: ReachableProject[], visible: Set<string>) => ({
  keyId: k.keyId,
  name: k.name,
  projectIds: k.projectIds.filter((id) => visible.has(id)),
  hiddenProjectCount: k.projectIds.filter((id) => !visible.has(id)).length,
  allProjects: k.allProjects,
  canSee,
  scopes: k.scopes,
  createdBy: k.createdBy,
  createdAt: k.createdAt,
  lastUsedAt: k.lastUsedAt,
  revokedAt: k.revokedAt,
});

/** Each key's effective projects (keyAccess), as {id, key}, in the key's own order, only those `visible` holds. */
async function reachable(db: Db, workspaceId: string, rows: KeyRow[], visible: Set<string>): Promise<Map<string, ReachableProject[]>> {
  const keys = new Map(
    (await db.select({ id: projects.id, key: projects.key }).from(projects).where(eq(projects.workspaceId, workspaceId))).map((p) => [p.id, p.key]),
  );
  const out = new Map<string, ReachableProject[]>();
  for (const r of rows) {
    const access = await keyAccess(db, r);
    const ids = (access?.projectIds ?? []).filter((id) => visible.has(id) && keys.has(id));
    out.set(r.keyId, ids.map((id) => ({ id, key: keys.get(id)! })));
  }
  return out;
}

/** Sets that hold the same members, in any order. */
const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && new Set([...a, ...b]).size === new Set(a).size;

/** How many of a key's latest writes GET /v1/agents returns (the Agents page and the sidebar card). */
export const RECENT_PER_KEY = 3;

export interface AgentAction {
  at: Date;
  action: string;
  entityType: string;
  /** Fields the change touched, and the task status after it when that changed. */
  fields: string[];
  status: string | null;
  /** Only for a task the reader can see (its current ref and title). */
  ref: string | null;
  title: string | null;
}

/**
 * Each key's latest writes, newest first. A task in a project the reader can't see (it went private
 * since) keeps its verb and time but loses its ref and title.
 */
async function recentActions(db: Db, workspaceId: string, keyIds: string[], visible: Set<string>): Promise<Map<string, AgentAction[]>> {
  const out = new Map<string, AgentAction[]>();
  const rows = (
    await Promise.all(
      keyIds.map((keyId) =>
        db
          .select()
          .from(activity)
          // Run bookkeeping rows (Task 25) aren't writes of the agent's own.
          .where(and(eq(activity.workspaceId, workspaceId), eq(activity.actorType, "agent"), eq(activity.actorId, keyId), ne(activity.entityType, "run")))
          .orderBy(desc(activity.id))
          .limit(RECENT_PER_KEY),
      ),
    )
  ).flat();
  const taskIds = [...new Set(rows.filter((r) => r.entityType === "task").map((r) => r.entityId))];
  const info = new Map<string, { ref: string; title: string }>();
  if (taskIds.length) {
    const ts = await db
      .select({ id: tasks.id, number: tasks.number, title: tasks.title, key: projects.key, projectId: tasks.projectId })
      .from(tasks)
      .innerJoin(projects, eq(projects.id, tasks.projectId))
      .where(inArray(tasks.id, taskIds));
    for (const t of ts) if (visible.has(t.projectId)) info.set(t.id, { ref: `${t.key}-${t.number}`, title: t.title });
  }
  for (const r of rows) {
    const after = (r.after ?? {}) as Record<string, unknown>;
    const t = r.entityType === "task" ? info.get(r.entityId) : undefined;
    const list = out.get(r.actorId!) ?? [];
    list.push({
      at: r.createdAt,
      action: r.action,
      entityType: r.entityType,
      fields: Object.keys(after),
      status: typeof after.status === "string" ? after.status : null,
      ref: t?.ref ?? null,
      title: t?.title ?? null,
    });
    out.set(r.actorId!, list);
  }
  return out;
}

/** How many key edits GET /v1/agents/:keyId/history returns, newest first. */
export const HISTORY_LIMIT = 100;

/** One field of a key edit, as the History list shows it. Project ids become project keys the reader can see. */
export type KeyFieldChange =
  | { field: "name"; before: string; after: string }
  | { field: "allProjects"; before: boolean; after: boolean }
  | { field: "scopes"; before: string[]; after: string[] }
  | { field: "projects"; before: string[]; after: string[]; hiddenBefore: number; hiddenAfter: number };

/** An edit's before/after (as logged in activity) in the reader's terms. Unknown fields are left out. */
export function keyEditChanges(before: Record<string, unknown>, after: Record<string, unknown>, keyOf: (id: string) => string | undefined): KeyFieldChange[] {
  const out: KeyFieldChange[] = [];
  const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  if ("name" in after) out.push({ field: "name", before: String(before.name ?? ""), after: String(after.name ?? "") });
  if ("allProjects" in after) out.push({ field: "allProjects", before: before.allProjects === true, after: after.allProjects === true });
  if ("projectIds" in after) {
    const split = (ids: string[]) => {
      const keys = ids.map(keyOf).filter((k): k is string => !!k);
      return { keys, hidden: ids.length - keys.length };
    };
    const b = split(strs(before.projectIds));
    const a = split(strs(after.projectIds));
    out.push({ field: "projects", before: b.keys, after: a.keys, hiddenBefore: b.hidden, hiddenAfter: a.hidden });
  }
  if ("scopes" in after) out.push({ field: "scopes", before: strs(before.scopes), after: strs(after.scopes) });
  return out;
}

/** Key management. People only (agents get 403): owners see and revoke every key, members their own, viewers none. */
export function agentRoutes(deps: AppDeps) {
  const { db, env } = deps;
  const now = deps.now ?? (() => new Date());
  const app = new Hono<AppEnv>();
  app.use("*", requireActor(deps, { userOnly: true }));

  const person = (a: AppEnv["Variables"]["actor"]) => {
    if (a.type !== "user" || a.role === "viewer") throw forbidden("viewers cannot manage agent keys");
    return a;
  };

  app.post("/", async (c) => {
    const actor = person(c.var.actor);
    const body = await parseBody(c, CreateBody);
    const allProjects = body.allProjects === true;
    const projectIds = allProjects ? [] : [...new Set(body.projectIds)];
    const visible = new Set(await visibleProjectIds(db, actor));
    if (projectIds.some((id) => !visible.has(id))) throw notFound("project");
    const scopes = body.scopes ? [...new Set(body.scopes)] : DEFAULT_SCOPES;
    // Billing (Task 27), under the workspace lock so two creates can't both pass: on Free only owners make keys, and
    // at most 2 active ones (402 plan_limit names the limit).
    const { key, keyId } = await db.transaction(async (tx) => {
      await lockWorkspace(tx, actor.workspaceId);
      await assertWritable(tx, actor);
      await assertKeyAllowed(tx, actor.workspaceId);
      return createAgentKey(tx, actor.workspaceId, { name: body.name, projectIds, allProjects, scopes }, { pepper: env.AGENT_KEY_PEPPER, now, createdBy: actor.userId });
    });
    const [row] = await db.select().from(agentKeys).where(eq(agentKeys.keyId, keyId));
    const canSee = (await reachable(db, actor.workspaceId, [row!], visible)).get(keyId) ?? [];
    c.header("Cache-Control", "no-store");
    return c.json({ key, agent: { ...view(row!, canSee, visible), recent: [] } }, 201);
  });

  app.get("/", async (c) => {
    const actor = person(c.var.actor);
    const mine = actor.role === "owner" ? undefined : eq(agentKeys.createdBy, actor.userId);
    const rows = await db
      .select()
      .from(agentKeys)
      .where(and(eq(agentKeys.workspaceId, actor.workspaceId), mine))
      .orderBy(agentKeys.createdAt, agentKeys.keyId);
    const visible = new Set(await visibleProjectIds(db, actor));
    const recent = await recentActions(db, actor.workspaceId, rows.map((r) => r.keyId), visible);
    const canSee = await reachable(db, actor.workspaceId, rows, visible);
    return c.json({ agents: rows.map((r) => ({ ...view(r, canSee.get(r.keyId) ?? [], visible), recent: recent.get(r.keyId) ?? [] })) });
  });

  /**
   * Agents a person can give a task to (the drawer's assignee picker): every active key in the
   * workspace that can write tasks, with the projects it can reach right now, limited to projects this
   * person can see. Read-only keys can't take work, so they are left out. Names and ids only. Viewers get
   * the list too (for names), though they can't assign.
   */
  app.get("/assignable", async (c) => {
    const actor = c.var.actor;
    const rows = await db
      .select()
      .from(agentKeys)
      .where(and(eq(agentKeys.workspaceId, actor.workspaceId), isNull(agentKeys.revokedAt)))
      .orderBy(agentKeys.createdAt, agentKeys.keyId);
    const visible = new Set(await visibleProjectIds(db, actor));
    const agents = [];
    for (const r of rows) {
      const access = await keyAccess(db, r);
      if (!access?.scopes.includes("tasks:write")) continue;
      const projectIds = access.projectIds.filter((id) => visible.has(id));
      if (projectIds.length) agents.push({ keyId: r.keyId, name: r.name, projectIds });
    }
    return c.json({ agents });
  });

  /**
   * Edit a key (Ruling 47): its name, projects (a list, or all projects) or scopes. The owner may edit any key, a
   * member only their own (anyone else's is 404, as for revoke); viewers and agent keys get 403. Every project in the
   * new list must be visible to the editor (else 404). The key keeps its secret, and its creator: what it reaches is
   * still capped by the creator's standing. Keys are checked on every request, so the change applies on the agent's
   * next one. Logged in activity as entity "agent_key" (who changed which key's name, projects or scopes; never a
   * secret).
   */
  app.patch("/:keyId", async (c) => {
    const actor = person(c.var.actor);
    const keyId = c.req.param("keyId");
    const body = await parseBody(c, PatchBody);
    const nextProjects = body.projectIds ? [...new Set(body.projectIds)] : undefined;
    const nextScopes = body.scopes ? [...new Set(body.scopes)] : undefined;
    const { row, visible } = await db.transaction(async (tx) => {
      await lockWorkspace(tx, actor.workspaceId);
      // What the editor can see, read under the lock: a project made private a moment ago can't be added.
      const visible = new Set(await visibleProjectIds(tx, actor));
      const [k] = await tx.select().from(agentKeys).where(and(eq(agentKeys.keyId, keyId), eq(agentKeys.workspaceId, actor.workspaceId))).for("update");
      if (!k || (actor.role !== "owner" && k.createdBy !== actor.userId)) throw notFound("agent key");
      if (k.revokedAt) throw conflict("revoked", "a revoked key can't be edited");
      if (nextProjects?.some((id) => !visible.has(id))) throw notFound("project");
      // A new list means a list key, unless allProjects says otherwise (true with a list is refused by PatchBody).
      const all = body.allProjects ?? (nextProjects ? false : k.allProjects);
      // A key for all projects keeps no list; one that stops being so needs a list of its own.
      const list = all ? [] : (nextProjects ?? (k.allProjects ? [] : k.projectIds));
      if (!all && list.length === 0) throw new OpsError("validation", "pick at least one project", [{ path: ["projectIds"], message: "pick at least one project" }]);
      const before: Record<string, unknown> = {};
      const after: Record<string, unknown> = {};
      if (body.name !== undefined && body.name !== k.name) [before.name, after.name] = [k.name, body.name];
      if (all !== k.allProjects) [before.allProjects, after.allProjects] = [k.allProjects, all];
      if (!sameSet(list, k.projectIds)) [before.projectIds, after.projectIds] = [k.projectIds, list];
      if (nextScopes && !sameSet(nextScopes, k.scopes)) [before.scopes, after.scopes] = [k.scopes, nextScopes];
      if (!Object.keys(after).length) return { row: k, visible };
      const [updated] = await tx.update(agentKeys).set(after as Partial<KeyRow>).where(eq(agentKeys.keyId, keyId)).returning();
      await tx.insert(activity).values({
        workspaceId: actor.workspaceId,
        groupId: randomUUID(),
        actorType: "user",
        actorId: actor.userId,
        entityType: "agent_key",
        entityId: keyId,
        action: "update",
        before,
        after,
      });
      return { row: updated!, visible };
    });
    const canSee = (await reachable(db, actor.workspaceId, [row], visible)).get(keyId) ?? [];
    const recent = await recentActions(db, actor.workspaceId, [keyId], visible);
    return c.json({ agent: { ...view(row, canSee, visible), recent: recent.get(keyId) ?? [] } });
  });

  /**
   * A key's edit history (Task 28): who changed its name, projects or scopes, and when, newest first, from the
   * activity rows PATCH writes. With the key's creation and revocation for context. Same reach as editing: the owner
   * sees any key, a member their own (anyone else's is 404). Projects the reader can't see are counted, not named.
   * Read-only; a key's edits can't be undone.
   */
  app.get("/:keyId/history", async (c) => {
    const actor = person(c.var.actor);
    const keyId = c.req.param("keyId");
    const [k] = await db.select().from(agentKeys).where(and(eq(agentKeys.keyId, keyId), eq(agentKeys.workspaceId, actor.workspaceId)));
    if (!k || (actor.role !== "owner" && k.createdBy !== actor.userId)) throw notFound("agent key");
    const visible = new Set(await visibleProjectIds(db, actor));
    const keys = new Map(
      (await db.select({ id: projects.id, key: projects.key }).from(projects).where(eq(projects.workspaceId, actor.workspaceId))).map((p) => [p.id, p.key]),
    );
    const keyOf = (id: string) => (visible.has(id) ? keys.get(id) : undefined);
    const rows = await db
      .select({ at: activity.createdAt, actorType: activity.actorType, actorId: activity.actorId, before: activity.before, after: activity.after })
      .from(activity)
      .where(and(eq(activity.workspaceId, actor.workspaceId), eq(activity.entityType, "agent_key"), eq(activity.entityId, keyId)))
      .orderBy(desc(activity.id))
      .limit(HISTORY_LIMIT);
    const people = [...new Set([...rows.map((r) => r.actorId), k.createdBy].filter((x): x is string => !!x))];
    const names = new Map(
      people.length ? (await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, people))).map((u) => [u.id, u.name]) : [],
    );
    const who = (id: string | null) => ({ type: "user" as const, id, name: (id && names.get(id)) || "Someone" });
    return c.json({
      keyId,
      created: { at: k.createdAt, by: k.createdBy ? who(k.createdBy) : null },
      revokedAt: k.revokedAt,
      edits: rows.map((r) => ({
        at: r.at,
        by: who(r.actorId),
        changes: keyEditChanges((r.before ?? {}) as Record<string, unknown>, (r.after ?? {}) as Record<string, unknown>, keyOf),
      })),
    });
  });

  app.delete("/:keyId", async (c) => {
    const actor = person(c.var.actor);
    const keyId = c.req.param("keyId");
    const [k] = await db.select().from(agentKeys).where(and(eq(agentKeys.keyId, keyId), eq(agentKeys.workspaceId, actor.workspaceId)));
    if (!k || (actor.role !== "owner" && k.createdBy !== actor.userId)) throw notFound("agent key");
    await db.transaction(async (tx) => {
      await lockWorkspace(tx, actor.workspaceId);
      await tx.update(agentKeys).set({ revokedAt: now() }).where(and(eq(agentKeys.keyId, keyId), isNull(agentKeys.revokedAt)));
      // Its live runs end with it (Task 25): a revoked key holds nothing, so mission control stops showing it at work.
      for (const run of await tx.select().from(agentRuns).where(and(eq(agentRuns.agentKeyId, keyId), isNull(agentRuns.endedAt)))) {
        await endRun(tx, actor, run, "revoked", now());
      }
    });
    return c.body(null, 204);
  });
  return app;
}

/** The calling agent's own work (Ruling 42): agent keys only, mounted at /v1/agents/me before agentRoutes. */
export function agentSelfRoutes(deps: AppDeps) {
  const { db } = deps;
  const now = deps.now ?? (() => new Date());
  const app = new Hono<AppEnv>();
  app.use("*", requireActor(deps));
  /** Open tasks assigned to this key, most urgent first (MCP my_tasks). */
  app.get("/tasks", async (c) => c.json({ tasks: await myTasks(db, asAgent(c.var.actor)) }));
  /**
   * The one task to do next (MCP next_task); ?includeUnassigned=true also offers free to-do tasks. Like the MCP
   * tool it comes with the task's last checkpoint, latest notes and the project's memory pack (Task 24).
   */
  app.get("/next", async (c) => {
    const actor = asAgent(c.var.actor);
    const q = parseQuery(c, NextTaskQuery);
    const next = await nextTask(db, actor, { includeUnassigned: q.includeUnassigned === "true" });
    if (!next.task) return c.json({ ...next, checkpoint: null, notes: [], memory: null });
    const p = await resumePacket(db, actor, next.task.id, now());
    return c.json({ ...next, checkpoint: p.checkpoint, notes: p.notes, memory: p.memory });
  });
  return app;
}
