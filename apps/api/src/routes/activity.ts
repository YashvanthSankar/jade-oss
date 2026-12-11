import { Hono } from "hono";
import { TRASH_DAYS } from "../jobs/purgeTrash.js";
import { requireActor } from "../auth/middleware.js";
import type { AppDeps, AppEnv } from "../auth/types.js";
import { changesPage, parseFeedInclude } from "../ops/changes.js";
import { applyOps } from "../ops/engine.js";
import { listTasks } from "../ops/queries.js";
import { undoGroup } from "../ops/undo.js";
import { assertNotPaused, opsTaskIds } from "../ops/runActions.js";
import { and, desc, eq, gte, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { activity, memoryEntries, projects } from "../db/schema.js";
import { visibleProjectIds } from "../ops/access.js";
import { memoryJson, toProject } from "../ops/serialize.js";
import { ChangesQuery, OpsBody, UndoBody } from "./bodies.js";
import { parseBody, parseQuery } from "./http.js";

export { TRASH_DAYS };

/** The change feed, batch ops, undo and Trash. */
export function activityRoutes(deps: AppDeps) {
  const { db } = deps;
  const now = deps.now ?? (() => new Date());
  const app = new Hono<AppEnv>();
  for (const p of ["/changes", "/trash", "/ops", "/undo/*"]) app.use(p, requireActor(deps));

  app.get("/changes", async (c) => {
    const actor = c.var.actor;
    const { since, limit, include } = parseQuery(c, ChangesQuery);
    return c.json(await changesPage(db, actor, since, limit, parseFeedInclude(include)));
  });

  app.post("/ops", async (c) => {
    const { ops } = await parseBody(c, OpsBody);
    // A paused run refuses its agent's changes to that task here too (Task 25).
    if (c.var.actor.type === "agent") await assertNotPaused(db, c.var.actor, opsTaskIds(ops as { op: string; id?: string; taskId?: string }[]));
    return c.json(await applyOps(db, c.var.actor, ops));
  });

  app.post("/undo/:groupId", async (c) => {
    const { force } = await parseBody(c, UndoBody, { optional: true });
    const actor = c.var.actor;
    if (actor.type === "agent" && /^[0-9a-f-]{36}$/i.test(c.req.param("groupId"))) {
      const rows = await db
        .select({ type: activity.entityType, id: activity.entityId, after: activity.after })
        .from(activity)
        .where(and(eq(activity.workspaceId, actor.workspaceId), eq(activity.groupId, c.req.param("groupId"))));
      const ids = rows.flatMap((r) => (r.type === "task" ? [r.id] : r.type === "note" && typeof (r.after as { taskId?: unknown } | null)?.taskId === "string" ? [(r.after as { taskId: string }).taskId] : []));
      await assertNotPaused(db, actor, ids);
    }
    const res = await undoGroup(db, c.var.actor, c.req.param("groupId"), { force: force === true });
    return c.json(res, res.ok ? 200 : 409);
  });

  /**
   * The Trash (Task 28): tasks deleted in the last TRASH_DAYS days (purged after that), plus projects and memory
   * entries archived in the same window, all in projects the caller can see. Archived projects and memory are never
   * purged; they are listed here so they can be found and brought back. A task comes back with POST
   * /v1/tasks/{id}/restore. A project or a memory entry comes back by undoing the change that archived it
   * (`restoreGroupId`, POST /v1/undo/{groupId}): that puts back exactly what was there before, so an agent's rule that a
   * person rejected returns to needs_review, never to an approved rule. `restoreGroupId` is null when that change was
   * already undone or isn't found. A memory entry's window counts from that change (`archivedAt`), not its last edit.
   */
  app.get("/trash", async (c) => {
    const actor = c.var.actor;
    const since = new Date(now().getTime() - TRASH_DAYS * 24 * 3600 * 1000);
    const trashed = await listTasks(db, actor, { scope: "trash", trashSince: since });
    const visible = await visibleProjectIds(db, actor);
    if (!visible.length) return c.json({ days: TRASH_DAYS, tasks: trashed, projects: [], memory: [] });

    /** The newest change not undone that archived each entity: one query (DISTINCT ON), not one per entity. */
    const archivedBy = async (entityType: "project" | "memory", ids: string[]) => {
      if (!ids.length) return new Map<string, { groupId: string; at: Date }>();
      const archivedNow =
        entityType === "project" ? sql`${activity.after}->>'archivedAt' is not null` : sql`${activity.after}->>'status' = 'archived'`;
      const rows = await db
        .selectDistinctOn([activity.entityId], { entityId: activity.entityId, groupId: activity.groupId, at: activity.createdAt })
        .from(activity)
        .where(and(eq(activity.workspaceId, actor.workspaceId), eq(activity.entityType, entityType), inArray(activity.entityId, ids), isNull(activity.undoneAt), archivedNow))
        .orderBy(activity.entityId, desc(activity.id));
      return new Map(rows.map((r) => [r.entityId, { groupId: r.groupId, at: r.at }]));
    };

    const archived = await db
      .select()
      .from(projects)
      .where(and(eq(projects.workspaceId, actor.workspaceId), inArray(projects.id, visible), isNotNull(projects.archivedAt), gte(projects.archivedAt, since)))
      .orderBy(desc(projects.archivedAt));
    const projectGroups = await archivedBy("project", archived.map((p) => p.id));
    const projectsOut = archived.map((p) => ({ ...toProject(p), restoreGroupId: projectGroups.get(p.id)?.groupId ?? null }));

    // An entry archived in the window was last updated in it too (an edit since only moves updatedAt later), so this
    // narrows the rows; the window itself is checked against the archive change below.
    const mem = await db
      .select({ m: memoryEntries, key: projects.key, name: projects.name })
      .from(memoryEntries)
      .innerJoin(projects, eq(projects.id, memoryEntries.projectId))
      .where(
        and(
          eq(memoryEntries.workspaceId, actor.workspaceId),
          inArray(memoryEntries.projectId, visible),
          eq(memoryEntries.status, "archived"),
          gte(memoryEntries.updatedAt, since),
        ),
      )
      .orderBy(desc(memoryEntries.updatedAt))
      .limit(500);
    const memoryGroups = await archivedBy("memory", mem.map((r) => r.m.id));
    const memory = mem
      .map((r) => {
        const g = memoryGroups.get(r.m.id);
        return {
          ...memoryJson(r.m),
          project: { id: r.m.projectId, key: r.key, name: r.name },
          archivedAt: (g?.at ?? r.m.updatedAt).toISOString(),
          restoreGroupId: g?.groupId ?? null,
        };
      })
      .filter((e) => Date.parse(e.archivedAt) >= since.getTime())
      .sort((x, y) => Date.parse(y.archivedAt) - Date.parse(x.archivedAt))
      .slice(0, 200);
    return c.json({ days: TRASH_DAYS, tasks: trashed, projects: projectsOut, memory });
  });
  return app;
}
