import { historyCutoff } from "../billing/gate.js";
import { type Actor, type RunOutcome, type RunState } from "@jade/core";
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { activity, agentKeys, agentRunEvents, agentRuns, memoryEntries, projects, tasks, users } from "../db/schema.js";
import { visibleProjectIds } from "./access.js";
import { notFound } from "./errors.js";
import { getTask } from "./queries.js";
import { leaseMinutes, type RunRow } from "./runs.js";

/**
 * Read side of agent runs (Task 25): mission control's lists, a task's runs and their events, and the 7-day stats.
 * A run is visible exactly when its task is. Every number here is counted from stored runs; nothing is estimated.
 */

export interface RunView {
  id: string;
  workspaceId: string;
  agent: { keyId: string; name: string };
  /** The run's task as the reader sees it now. */
  task: { id: string; ref: string; title: string; status: string; projectId: string };
  client: string | null;
  repo: string | null;
  branch: string | null;
  state: RunState;
  outcome: RunOutcome | null;
  lastNote: string | null;
  startedAt: string;
  lastSeenAt: string;
  leaseExpiresAt: string;
  endedAt: string | null;
  pausedAt: string | null;
  pausedBy: { id: string; name: string } | null;
  loopFlag: { kind: string; reason: string; at: string } | null;
  question: string | null;
  askedAt: string | null;
  answer: string | null;
  answeredAt: string | null;
  answeredBy: { id: string; name: string } | null;
  usage: { inputTokens?: number; outputTokens?: number; costUsd?: number } | null;
  handedTo: { keyId: string; name: string } | null;
}

export interface RunEvent {
  id: string;
  runId: string;
  taskId: string;
  kind: string;
  body: string | null;
  data: Record<string, unknown> | null;
  actor: { type: "user" | "agent" | "system"; id: string | null; name: string };
  createdAt: string;
}

const iso = (d: Date | null) => (d ? d.toISOString() : null);

/** Runs as the API sends them: with their task's current ref and title and the current names of keys and people. */
export async function runViews(db: Db, rows: RunRow[]): Promise<RunView[]> {
  if (!rows.length) return [];
  const taskIds = [...new Set(rows.map((r) => r.taskId))];
  const ts = await db
    .select({ id: tasks.id, number: tasks.number, title: tasks.title, status: tasks.status, projectId: tasks.projectId, key: projects.key })
    .from(tasks)
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .where(inArray(tasks.id, taskIds));
  const taskOf = new Map(ts.map((t) => [t.id, { id: t.id, ref: `${t.key}-${t.number}`, title: t.title, status: t.status, projectId: t.projectId }]));
  const keyIds = [...new Set(rows.flatMap((r) => [r.agentKeyId, r.handedTo]).filter((x): x is string => !!x))];
  const keyNames = new Map(
    keyIds.length ? (await db.select({ id: agentKeys.keyId, name: agentKeys.name }).from(agentKeys).where(inArray(agentKeys.keyId, keyIds))).map((k) => [k.id, k.name]) : [],
  );
  const userIds = [...new Set(rows.flatMap((r) => [r.pausedBy, r.answeredBy]).filter((x): x is string => !!x))];
  const userNames = new Map(userIds.length ? (await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, userIds))).map((u) => [u.id, u.name]) : []);
  const person = (id: string | null) => (id ? { id, name: userNames.get(id) ?? "Someone" } : null);
  return rows
    .filter((r) => taskOf.has(r.taskId))
    .map((r) => ({
      id: r.id,
      workspaceId: r.workspaceId,
      agent: { keyId: r.agentKeyId, name: keyNames.get(r.agentKeyId) ?? r.agentName },
      task: taskOf.get(r.taskId)!,
      client: r.client,
      repo: r.repo,
      branch: r.branch,
      state: r.state as RunState,
      outcome: (r.outcome as RunOutcome | null) ?? null,
      lastNote: r.lastNote,
      startedAt: r.startedAt.toISOString(),
      lastSeenAt: r.lastSeenAt.toISOString(),
      leaseExpiresAt: r.leaseExpiresAt.toISOString(),
      endedAt: iso(r.endedAt),
      pausedAt: iso(r.pausedAt),
      pausedBy: person(r.pausedBy),
      loopFlag: r.loopFlag ?? null,
      question: r.question,
      askedAt: iso(r.askedAt),
      answer: r.answer,
      answeredAt: iso(r.answeredAt),
      answeredBy: person(r.answeredBy),
      usage: r.usage ?? null,
      handedTo: r.handedTo ? { keyId: r.handedTo, name: keyNames.get(r.handedTo) ?? "Agent" } : null,
    }));
}

/** Visible task ids filter: runs whose task is in a project the reader can see. */
async function visibleRunWhere(db: Db, actor: Actor) {
  const visible = await visibleProjectIds(db, actor);
  if (!visible.length) return null;
  const visibleTasks = db.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.workspaceId, actor.workspaceId), inArray(tasks.projectId, visible)));
  return and(eq(agentRuns.workspaceId, actor.workspaceId), inArray(agentRuns.taskId, visibleTasks));
}

/** How long ended runs stay in mission control's "Recently ended" list. */
export const RECENT_MS = 24 * 3600_000;

/**
 * Mission control: every live run the reader can see (waiting on you first, then newest), and the runs that ended
 * in the last 24 hours (newest first, at most 20), plus the workspace's claim lease.
 */
export async function listRuns(db: Db, actor: Actor, now: Date): Promise<{ live: RunView[]; recent: RunView[]; leaseMinutes: number }> {
  const lease = await leaseMinutes(db, actor.workspaceId);
  const where = await visibleRunWhere(db, actor);
  if (!where) return { live: [], recent: [], leaseMinutes: lease };
  const live = await db.select().from(agentRuns).where(and(where, isNull(agentRuns.endedAt))).orderBy(desc(agentRuns.startedAt)).limit(200);
  const recent = await db
    .select()
    .from(agentRuns)
    .where(and(where, isNotNull(agentRuns.endedAt), gte(agentRuns.endedAt, new Date(now.getTime() - RECENT_MS))))
    .orderBy(desc(agentRuns.endedAt))
    .limit(20);
  const waitingFirst = (a: RunRow, b: RunRow) => Number(b.state === "waiting_on_you") - Number(a.state === "waiting_on_you");
  return { live: await runViews(db, [...live].sort(waitingFirst)), recent: await runViews(db, recent), leaseMinutes: lease };
}

/** One run the reader can see, with its events (oldest first). */
export async function getRun(db: Db, actor: Actor, id: string): Promise<{ run: RunView; events: RunEvent[] }> {
  const where = await visibleRunWhere(db, actor);
  const [r] = where && /^[0-9a-f-]{36}$/i.test(id) ? await db.select().from(agentRuns).where(and(where, eq(agentRuns.id, id))) : [];
  if (!r) throw notFound("run");
  const [run] = await runViews(db, [r]);
  if (!run) throw notFound("run");
  return { run, events: await eventsFor(db, [r.id]) };
}

async function eventsFor(db: Db, runIds: string[]): Promise<RunEvent[]> {
  if (!runIds.length) return [];
  const rows = await db.select().from(agentRunEvents).where(inArray(agentRunEvents.runId, runIds)).orderBy(asc(agentRunEvents.seq));
  return rows.map((e) => ({
    id: e.id,
    runId: e.runId,
    taskId: e.taskId,
    kind: e.kind,
    body: e.body,
    data: e.data ?? null,
    actor: { type: e.actorType as RunEvent["actor"]["type"], id: e.actorId, name: e.actorName },
    createdAt: e.createdAt.toISOString(),
  }));
}

/** A memory entry a run wrote, for the run timeline. */
export interface RunMemory {
  runId: string;
  id: string;
  kind: string;
  text: string;
  status: string;
  createdAt: string;
}

/**
 * A task's runs (newest first, at most 20), all their events (oldest first) and the memory entries they wrote (not
 * undone): the drawer's run timeline. Rules waiting for review are left out for agent keys, as everywhere.
 */
export async function taskRuns(db: Db, actor: Actor, idOrRef: string): Promise<{ runs: RunView[]; events: RunEvent[]; memory: RunMemory[] }> {
  const task = await getTask(db, actor, idOrRef);
  const rows = await db.select().from(agentRuns).where(eq(agentRuns.taskId, task.id)).orderBy(desc(agentRuns.startedAt)).limit(20);
  const ids = rows.map((r) => r.id);
  const written = ids.length
    ? await db
        .select({ runId: activity.runId, m: memoryEntries })
        .from(activity)
        .innerJoin(memoryEntries, eq(sql`${memoryEntries.id}::text`, activity.entityId))
        .where(and(inArray(activity.runId, ids), eq(activity.entityType, "memory"), eq(activity.action, "create"), isNull(activity.undoneAt)))
        .orderBy(asc(activity.id))
    : [];
  const memory = written
    .filter((w) => w.m.status !== "archived" && w.m.status !== "superseded" && !(actor.type === "agent" && w.m.status === "needs_review"))
    .map((w) => ({ runId: w.runId!, id: w.m.id, kind: w.m.kind, text: w.m.text, status: w.m.status, createdAt: w.m.createdAt.toISOString() }));
  return { runs: await runViews(db, rows), events: await eventsFor(db, ids), memory };
}

export interface AgentStats {
  keyId: string;
  name: string;
  runs: number;
  done: number;
  /** Median minutes from claim to done, over this agent's done runs; null with none. */
  medianToDoneMinutes: number | null;
  handoffs: number;
  expired: number;
  /** Sums of what the agent reported on complete_task; null when it never reported any. */
  usage: { inputTokens: number; outputTokens: number; costUsd: number; runs: number } | null;
}

const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/** The last 7 days, counted from runs (started in the window) on tasks the reader can see, per agent. */
export async function runStats(db: Db, actor: Actor, now: Date): Promise<{ since: string; agents: AgentStats[] }> {
  // The stats cover 7 days; on Free (Task 27) that is also all the history in view, so never more than its cutoff.
  const cutoff = await historyCutoff(db, actor.workspaceId, now);
  const week = new Date(now.getTime() - 7 * 24 * 3600_000);
  const since = cutoff && cutoff.getTime() > week.getTime() ? cutoff : week;
  const where = await visibleRunWhere(db, actor);
  if (!where) return { since: since.toISOString(), agents: [] };
  const rows = await db
    .select()
    .from(agentRuns)
    .where(and(where, or(gte(agentRuns.startedAt, since), gte(agentRuns.endedAt, since))))
    .limit(5000);
  const inWindow = rows.filter((r) => r.startedAt >= since);
  const names = new Map(
    inWindow.length
      ? (await db.select({ id: agentKeys.keyId, name: agentKeys.name }).from(agentKeys).where(inArray(agentKeys.keyId, [...new Set(inWindow.map((r) => r.agentKeyId))]))).map((k) => [k.id, k.name])
      : [],
  );
  const by = new Map<string, RunRow[]>();
  for (const r of inWindow) by.set(r.agentKeyId, [...(by.get(r.agentKeyId) ?? []), r]);
  const agents: AgentStats[] = [...by].map(([keyId, rs]) => {
    const done = rs.filter((r) => r.outcome === "done" && r.endedAt);
    const reported = rs.filter((r) => r.usage && Object.keys(r.usage).length);
    const med = median(done.map((r) => (r.endedAt!.getTime() - r.startedAt.getTime()) / 60_000));
    return {
      keyId,
      name: names.get(keyId) ?? rs[0]!.agentName,
      runs: rs.length,
      done: done.length,
      medianToDoneMinutes: med === null ? null : Math.round(med),
      handoffs: rs.filter((r) => r.outcome === "handed_off").length,
      expired: rs.filter((r) => r.outcome === "expired").length,
      usage: reported.length
        ? {
            inputTokens: reported.reduce((n, r) => n + (r.usage!.inputTokens ?? 0), 0),
            outputTokens: reported.reduce((n, r) => n + (r.usage!.outputTokens ?? 0), 0),
            costUsd: Math.round(reported.reduce((n, r) => n + (r.usage!.costUsd ?? 0), 0) * 100) / 100,
            runs: reported.length,
          }
        : null,
    };
  });
  agents.sort((a, b) => b.runs - a.runs || a.name.localeCompare(b.name));
  return { since: since.toISOString(), agents };
}
