import type { Actor, Project, Task } from "@jade/core";
import { and, asc, eq, gt, gte, inArray, isNull, max, or, sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { activity, agentRuns, memoryEntries, projectMembers, projects, taskNotes, tasks } from "../db/schema.js";
import { runViews, type RunView } from "./runQueries.js";
import { historyCutoff } from "../billing/gate.js";
import { visibleProjectIds } from "./access.js";
import { type MemoryEntry, memoryJson, noteJson, type TaskNote, toProject, toTask } from "./serialize.js";

export interface ActivityEntry {
  id: number;
  groupId: string;
  actorType: "user" | "ai" | "agent";
  actorId: string | null;
  entityType: "task" | "project" | "memory" | "note" | "run";
  entityId: string;
  action: "create" | "update" | "delete" | "restore";
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  createdAt: string;
  undoneAt: string | null;
  undoOf: string | null;
}

type Row = typeof activity.$inferSelect;
export type Change = ActivityEntry & { gone?: true; resync?: true };

/**
 * What a reader asks for besides tasks and projects. Memory entries and timeline notes (Task 24) are sent only to
 * readers that ask for them (`include=memory,notes`; the web app does): a client written before them would take
 * an unknown row for a project.
 */
export interface FeedInclude {
  memory?: boolean;
  notes?: boolean;
  /** Agent runs (Task 25): mission control and the drawer's run timeline. */
  runs?: boolean;
}
/** Everything: the cursor (bootstrap) counts every row, whatever a reader later asks for. */
const ALL: FeedInclude = { memory: true, notes: true, runs: true };

/** Parses `include=memory,notes,runs` (any order; unknown words ignored). */
export function parseFeedInclude(v: unknown): FeedInclude {
  const words = (Array.isArray(v) ? v : typeof v === "string" ? v.split(",") : []).map((w) => String(w).trim());
  return { memory: words.includes("memory"), notes: words.includes("notes"), runs: words.includes("runs") };
}

/**
 * Which activity rows the actor may be told about: rows about a visible project, about a task whose
 * current project is visible, or (tombstones) about a task whose project before the change was visible;
 * memory entries and notes, when asked for, follow their project and task.
 */
async function feedFilter(db: Db, actor: Actor, include: FeedInclude = ALL) {
  const visible = await visibleProjectIds(db, actor);
  if (!visible.length) return null;
  const visibleTaskIds = db
    .select({ id: sql<string>`${tasks.id}::text` })
    .from(tasks)
    .where(and(eq(tasks.workspaceId, actor.workspaceId), inArray(tasks.projectId, visible)));
  // Memory entries and notes (Task 24) follow their project and task.
  const visibleMemoryIds = db
    .select({ id: sql<string>`${memoryEntries.id}::text` })
    .from(memoryEntries)
    .where(and(eq(memoryEntries.workspaceId, actor.workspaceId), inArray(memoryEntries.projectId, visible)));
  const visibleNoteIds = db
    .select({ id: sql<string>`${taskNotes.id}::text` })
    .from(taskNotes)
    .innerJoin(tasks, eq(tasks.id, taskNotes.taskId))
    .where(and(eq(taskNotes.workspaceId, actor.workspaceId), inArray(tasks.projectId, visible)));
  // Runs (Task 25) follow their task.
  // On Free (Task 27), runs that ended more than 7 days ago are out of view here too (kept, never deleted).
  const runCutoff = await historyCutoff(db, actor.workspaceId, new Date());
  const visibleRunIds = db
    .select({ id: sql<string>`${agentRuns.id}::text` })
    .from(agentRuns)
    .innerJoin(tasks, eq(tasks.id, agentRuns.taskId))
    .where(
      and(
        eq(agentRuns.workspaceId, actor.workspaceId),
        inArray(tasks.projectId, visible),
        ...(runCutoff ? [or(isNull(agentRuns.endedAt), gte(agentRuns.endedAt, runCutoff))] : []),
      ),
    );
  const where = or(
    and(eq(activity.entityType, "project"), inArray(activity.entityId, visible)),
    ...(include.runs ? [and(eq(activity.entityType, "run"), inArray(activity.entityId, visibleRunIds))] : []),
    ...(include.memory ? [and(eq(activity.entityType, "memory"), inArray(activity.entityId, visibleMemoryIds))] : []),
    ...(include.notes ? [and(eq(activity.entityType, "note"), inArray(activity.entityId, visibleNoteIds))] : []),
    and(eq(activity.entityType, "task"), inArray(activity.entityId, visibleTaskIds)),
    and(eq(activity.entityType, "task"), inArray(sql<string>`${activity.before} ->> 'projectId'`, visible)),
    // a project that was public before this change may have just left a human's view (private flip)
    ...(actor.type === "agent" ? [] : [and(eq(activity.entityType, "project"), sql`${activity.before} ->> 'private' = 'false'`)]),
  );
  return { visible, where: and(eq(activity.workspaceId, actor.workspaceId), where) };
}

/** The highest activity id the actor can see, or 0. */
export async function maxVisibleActivityId(db: Db, actor: Actor): Promise<number> {
  const f = await feedFilter(db, actor);
  if (!f) return 0;
  const [r] = await db.select({ m: max(activity.id) }).from(activity).where(f.where);
  return r?.m ?? 0;
}

/**
 * Activity rows after `sinceId` that the actor can see, ordered by id. A task row whose task is no
 * longer visible but was before the change comes back as a tombstone (`gone: true`, no before/after).
 * Ids commit in order per workspace, so paging by the last id never skips.
 */
export async function activitySince(db: Db, actor: Actor, sinceId: number, limit: number, include: FeedInclude = ALL): Promise<Change[]> {
  const f = await feedFilter(db, actor, include);
  if (!f) return [];
  const rows = await db
    .select()
    .from(activity)
    .where(and(gt(activity.id, sinceId), f.where))
    .orderBy(asc(activity.id))
    .limit(Math.max(1, Math.min(limit, 1000)));
  const taskIds = [...new Set(rows.filter((r) => r.entityType === "task").map((r) => r.entityId))];
  const stillVisible = new Set<string>();
  if (taskIds.length) {
    const ok = await db
      .select({ id: tasks.id })
      .from(tasks)
      .where(and(eq(tasks.workspaceId, actor.workspaceId), inArray(tasks.id, taskIds), inArray(tasks.projectId, f.visible)));
    for (const t of ok) stillVisible.add(t.id);
  }
  // A project row whose project the actor can no longer see is a tombstone; one that just became
  // visible (it was private before, and the actor is neither owner nor project member) asks for a resync.
  const flipped = rows.filter((r) => r.entityType === "project" && (r.before as { private?: unknown } | null)?.private === true);
  let members = new Set<string>();
  if (flipped.length && actor.type !== "agent" && actor.role !== "owner") {
    const m = await db
      .select({ p: projectMembers.projectId })
      .from(projectMembers)
      .where(and(eq(projectMembers.userId, actor.userId), inArray(projectMembers.projectId, flipped.map((r) => r.entityId))));
    members = new Set(m.map((x) => x.p));
  }
  const visibleSet = new Set(f.visible);
  return rows.map((r) => {
    if (r.entityType === "memory" || r.entityType === "note" || r.entityType === "run") return entry(r);
    if (r.entityType === "task") return stillVisible.has(r.entityId) ? entry(r) : tombstone(r);
    if (!visibleSet.has(r.entityId)) return tombstone(r);
    const resync = flipped.includes(r) && actor.type !== "agent" && actor.role !== "owner" && !members.has(r.entityId);
    return resync ? { ...entry(r), resync: true as const } : entry(r);
  });
}

/** The CURRENT state of the entities named by `rows`, limited to what the actor can see right now. */
export async function loadChangeEntities(db: Db, actor: Actor, rows: Pick<Change, "entityType" | "entityId" | "gone">[]) {
  const visible = await visibleProjectIds(db, actor);
  const live = rows.filter((r) => !r.gone);
  const taskIds = [...new Set(live.filter((r) => r.entityType === "task").map((r) => r.entityId))];
  const projectIds = [...new Set(live.filter((r) => r.entityType === "project").map((r) => r.entityId))];
  const memoryIds = [...new Set(live.filter((r) => r.entityType === "memory").map((r) => r.entityId))];
  const noteIds = [...new Set(live.filter((r) => r.entityType === "note").map((r) => r.entityId))];
  const runIds = [...new Set(live.filter((r) => r.entityType === "run").map((r) => r.entityId))];
  const tasksOut = new Map<string, Task>();
  const projectsOut = new Map<string, Project>();
  const memoryOut = new Map<string, MemoryEntry>();
  const notesOut = new Map<string, TaskNote>();
  const runsOut = new Map<string, RunView>();
  if (visible.length && runIds.length) {
    const rs = await db
      .select({ r: agentRuns })
      .from(agentRuns)
      .innerJoin(tasks, eq(tasks.id, agentRuns.taskId))
      .where(and(eq(agentRuns.workspaceId, actor.workspaceId), inArray(agentRuns.id, runIds), inArray(tasks.projectId, visible)));
    for (const v of await runViews(db, rs.map((x) => x.r))) runsOut.set(v.id, v);
  }
  if (visible.length && memoryIds.length) {
    const rs = await db
      .select()
      .from(memoryEntries)
      .where(and(eq(memoryEntries.workspaceId, actor.workspaceId), inArray(memoryEntries.id, memoryIds), inArray(memoryEntries.projectId, visible)));
    for (const r of rs) memoryOut.set(r.id, memoryJson(r));
  }
  if (visible.length && noteIds.length) {
    const rs = await db
      .select({ n: taskNotes })
      .from(taskNotes)
      .innerJoin(tasks, eq(tasks.id, taskNotes.taskId))
      .where(and(eq(taskNotes.workspaceId, actor.workspaceId), inArray(taskNotes.id, noteIds), inArray(tasks.projectId, visible)));
    for (const r of rs) notesOut.set(r.n.id, noteJson(r.n));
  }
  if (visible.length && taskIds.length) {
    const rs = await db
      .select({ t: tasks, key: projects.key })
      .from(tasks)
      .innerJoin(projects, eq(projects.id, tasks.projectId))
      .where(and(eq(tasks.workspaceId, actor.workspaceId), inArray(tasks.id, taskIds), inArray(tasks.projectId, visible)));
    for (const r of rs) tasksOut.set(r.t.id, toTask(r.t, r.key));
  }
  if (visible.length && projectIds.length) {
    const rs = await db
      .select()
      .from(projects)
      .where(and(eq(projects.workspaceId, actor.workspaceId), inArray(projects.id, projectIds), inArray(projects.id, visible)));
    for (const r of rs) projectsOut.set(r.id, toProject(r));
  }
  return { tasks: tasksOut, projects: projectsOut, memory: memoryOut, notes: notesOut, runs: runsOut };
}

/** One row of the change feed, as /v1/changes and the WebSocket send it. */
export interface ChangeRow {
  activityId: number;
  groupId: string;
  undoOf: string | null;
  actor: { type: ActivityEntry["actorType"]; id: string | null };
  entityType: ActivityEntry["entityType"];
  entityId: string;
  action: ActivityEntry["action"];
  createdAt: string;
  /** The entity's CURRENT state, or null when the reader can no longer see it. */
  entity: Task | Project | MemoryEntry | TaskNote | RunView | null;
  gone?: true;
  resync?: true;
}
export interface ChangesPage {
  changes: ChangeRow[];
  lastActivityId: number;
  hasMore: boolean;
}

/**
 * One page of the change feed after `since` for this actor: the one builder behind /v1/changes and the
 * WebSocket push, so both send identical rows. `lastActivityId` is the last row's id, or `since` when empty.
 */
export async function changesPage(db: Db, actor: Actor, since: number, limit: number, include: FeedInclude = {}): Promise<ChangesPage> {
  const rows = await activitySince(db, actor, since, limit + 1, include);
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit);
  // The entity's CURRENT state, and only if the actor can still see it; a miss is a tombstone.
  const ents = await loadChangeEntities(db, actor, page);
  const changes = page.map((r): ChangeRow => {
    const map: Map<string, Task | Project | MemoryEntry | TaskNote | RunView> =
      r.entityType === "task"
        ? ents.tasks
        : r.entityType === "memory"
          ? ents.memory
          : r.entityType === "note"
            ? ents.notes
            : r.entityType === "run"
              ? ents.runs
              : ents.projects;
    return {
      activityId: r.id,
      groupId: r.groupId,
      undoOf: r.undoOf,
      actor: { type: r.actorType, id: r.actorId },
      entityType: r.entityType,
      entityId: r.entityId,
      action: r.action,
      createdAt: r.createdAt,
      entity: r.gone ? null : (map.get(r.entityId) ?? null),
      ...(r.gone || !map.has(r.entityId) ? { gone: true as const } : {}),
      ...(r.resync ? { resync: true as const } : {}),
    };
  });
  return { changes, lastActivityId: page.length ? page[page.length - 1]!.id : since, hasMore };
}

const entry = (r: Row): ActivityEntry => ({
  ...r,
  actorType: r.actorType as ActivityEntry["actorType"],
  entityType: r.entityType as ActivityEntry["entityType"],
  action: r.action as ActivityEntry["action"],
  before: r.before as ActivityEntry["before"],
  after: r.after as ActivityEntry["after"],
  createdAt: r.createdAt.toISOString(),
  undoneAt: r.undoneAt ? r.undoneAt.toISOString() : null,
});

/** No entity data: the reader may only learn that this entity left its view. */
const tombstone = (r: Row): Change => ({
  id: r.id,
  groupId: r.groupId,
  actorType: r.actorType as ActivityEntry["actorType"],
  actorId: r.actorId,
  entityType: r.entityType as ActivityEntry["entityType"],
  entityId: r.entityId,
  action: r.action as ActivityEntry["action"],
  createdAt: r.createdAt.toISOString(),
  undoneAt: r.undoneAt ? r.undoneAt.toISOString() : null,
  undoOf: r.undoOf,
  gone: true,
} as Change);
