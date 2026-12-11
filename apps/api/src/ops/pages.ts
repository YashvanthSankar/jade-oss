import type { Actor, Task } from "@jade/core";
import { and, asc, count, desc, eq, gte, inArray, isNull, ne, notInArray, or, sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { agentRunEvents, agentRuns, briefDeliveries, decisions, notebookEvents, pageBlocks, projects, tasks } from "../db/schema.js";
import { historyCutoff } from "../billing/gate.js";
import { visibleProjectIds } from "./access.js";
import { memoryUses } from "./brief.js";
import { listMemory, taskTimeline } from "./memoryQueries.js";
import { blockJson, type Decision, decisionJson, listComments, type PageBlock, type PageComment, pageTarget, planSteps } from "./notebook.js";
import { getTask } from "./queries.js";
import { runViews, type RunView } from "./runQueries.js";
import { type MemoryEntry, type TaskNote, toProject, toTask } from "./serialize.js";

/**
 * The Notebook's pages (N1) as composed views: a task page and a project page, read in one call each. Most of a page
 * is a view over records that exist (the task, its checkpoints and handoff, its runs and their events, project memory);
 * the rest is the notebook's own (blocks, decisions, comments, events). Everything follows project access.
 */

export interface ProgressLine {
  at: string;
  kind: string;
  text: string | null;
  by: { type: string; name: string };
  source: "run" | "event";
}
export interface FileTouched {
  path: string;
  added: number | null;
  removed: number | null;
  at: string;
  by: string;
}
export interface Backlink {
  type: "block" | "decision" | "task";
  id: string;
  ref: string | null;
  text: string;
}

export interface TaskPage {
  task: Task;
  project: { id: string; key: string; name: string };
  /** The live runs on the task (the agent, its lease, branch and repo). */
  runs: RunView[];
  summary: PageBlock | null;
  plan: PageBlock[];
  openQuestions: { runId: string; agent: string; question: string; askedAt: string }[];
  decisions: Decision[];
  /** Newest first: run events (claim, progress, question, answer, end…) and agent events (progress, failure). */
  progress: ProgressLine[];
  files: FileTouched[];
  /** Agents writing right now (a presence event in the last 2 minutes). */
  presence: { agent: string; text: string | null; at: string }[];
  handoff: { checkpoint: TaskNote | null; note: TaskNote | null };
  notes: PageBlock[];
  comments: PageComment[];
  backlinks: Backlink[];
  /** How many briefs were sent for this task. */
  briefs: number;
}

const PRESENCE_MS = 2 * 60_000;

/** Pages, blocks, decisions and tasks elsewhere (that the reader can see) that name this ref. */
async function backlinks(db: Db, actor: Actor, ref: string, selfTaskId: string): Promise<Backlink[]> {
  const visible = await visibleProjectIds(db, actor);
  if (!visible.length) return [];
  const re = `\\m${ref.replace(/[^A-Za-z0-9-]/g, "")}\\M`;
  const bl = await db
    .select({ id: pageBlocks.id, text: sql<string>`${pageBlocks.body} ->> 'text'`, taskId: pageBlocks.taskId, number: tasks.number, key: projects.key })
    .from(pageBlocks)
    .innerJoin(projects, eq(projects.id, pageBlocks.projectId))
    .leftJoin(tasks, eq(tasks.id, pageBlocks.taskId))
    .where(and(eq(pageBlocks.workspaceId, actor.workspaceId), inArray(pageBlocks.projectId, visible), isNull(pageBlocks.deletedAt), sql`${pageBlocks.body} ->> 'text' ~* ${re}`, or(isNull(pageBlocks.taskId), ne(pageBlocks.taskId, selfTaskId))))
    .limit(20);
  const dl = await db
    .select({ id: decisions.id, text: decisions.statement, taskId: decisions.taskId, number: tasks.number, key: projects.key })
    .from(decisions)
    .innerJoin(projects, eq(projects.id, decisions.projectId))
    .leftJoin(tasks, eq(tasks.id, decisions.taskId))
    .where(and(eq(decisions.workspaceId, actor.workspaceId), inArray(decisions.projectId, visible), isNull(decisions.deletedAt), sql`(${decisions.statement} || ' ' || coalesce(${decisions.why}, '')) ~* ${re}`, or(isNull(decisions.taskId), ne(decisions.taskId, selfTaskId))))
    .limit(20);
  const tl = await db
    .select({ id: tasks.id, title: tasks.title, number: tasks.number, key: projects.key })
    .from(tasks)
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .where(and(eq(tasks.workspaceId, actor.workspaceId), inArray(tasks.projectId, visible), isNull(tasks.deletedAt), ne(tasks.id, selfTaskId), sql`(${tasks.title} || ' ' || ${tasks.description}) ~* ${re}`))
    .limit(20);
  const refOf = (r: { taskId?: string | null; number: number | null; key: string }) => (r.number !== null ? `${r.key}-${r.number}` : null);
  return [
    ...tl.map((t) => ({ type: "task" as const, id: t.id, ref: `${t.key}-${t.number}`, text: t.title })),
    ...dl.map((d) => ({ type: "decision" as const, id: d.id, ref: refOf(d), text: d.text })),
    ...bl.map((b) => ({ type: "block" as const, id: b.id, ref: refOf(b), text: b.text })),
  ];
}

export async function taskPage(db: Db, actor: Actor, ref: string, now: Date): Promise<TaskPage> {
  const target = await pageTarget(db, actor, { task: ref }, "read");
  const t = target.task!;
  const task = await getTask(db, actor, t.id);
  const blocks = await db
    .select()
    .from(pageBlocks)
    .where(and(eq(pageBlocks.taskId, t.id), isNull(pageBlocks.deletedAt)))
    .orderBy(asc(pageBlocks.section), asc(pageBlocks.position), asc(pageBlocks.createdAt));
  const live = await db.select().from(agentRuns).where(and(eq(agentRuns.taskId, t.id), isNull(agentRuns.endedAt))).orderBy(desc(agentRuns.startedAt));
  const runs = await runViews(db, live);
  const ds = await db.select().from(decisions).where(and(eq(decisions.taskId, t.id), isNull(decisions.deletedAt))).orderBy(asc(decisions.number));

  const runEvents = await db
    .select()
    .from(agentRunEvents)
    .where(eq(agentRunEvents.taskId, t.id))
    .orderBy(desc(agentRunEvents.seq))
    .limit(50);
  const events = await db.select().from(notebookEvents).where(eq(notebookEvents.taskId, t.id)).orderBy(desc(notebookEvents.id)).limit(300);
  const progress: ProgressLine[] = [
    ...runEvents.map((e) => ({ at: e.createdAt.toISOString(), kind: e.kind, text: e.body, by: { type: e.actorType, name: e.actorName }, source: "run" as const })),
    ...events
      .filter((e) => e.kind === "progress" || e.kind === "failure")
      .slice(0, 50)
      .map((e) => ({ at: e.createdAt.toISOString(), kind: e.kind, text: e.body, by: { type: "agent", name: e.actorName }, source: "event" as const })),
  ]
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 50);

  const { notes, checkpoint } = await taskTimeline(db, actor, t.id);
  // Files: the latest stats an agent reported per path (the plugin reports the branch's diff, so the newest wins),
  // then the latest checkpoint's files that no event named.
  const files = new Map<string, FileTouched>();
  for (const e of events) {
    if (e.kind !== "files") continue;
    for (const f of ((e.data as { files?: { path: string; added?: number; removed?: number }[] } | null)?.files ?? [])) {
      if (!files.has(f.path)) files.set(f.path, { path: f.path, added: f.added ?? null, removed: f.removed ?? null, at: e.createdAt.toISOString(), by: e.actorName });
    }
  }
  for (const f of ((checkpoint?.data as { files?: string[] } | null)?.files ?? [])) {
    if (!files.has(f)) files.set(f, { path: f, added: null, removed: null, at: checkpoint!.createdAt, by: checkpoint!.author.name });
  }
  const presence = new Map<string, { agent: string; text: string | null; at: string }>();
  for (const e of events) {
    if (e.kind !== "presence" || now.getTime() - e.createdAt.getTime() > PRESENCE_MS) continue;
    if (!presence.has(e.actorName)) presence.set(e.actorName, { agent: e.actorName, text: e.body, at: e.createdAt.toISOString() });
  }
  const isHandoff = (n: TaskNote) => n.kind === "system" && (n.data as { type?: unknown } | null)?.type === "handoff";
  const [b] = await db.select({ n: count() }).from(briefDeliveries).where(eq(briefDeliveries.taskId, t.id));
  const plan = (await planSteps(db, t.id)).map(blockJson);
  return {
    task,
    project: { id: target.project.id, key: target.project.key, name: target.project.name },
    runs,
    summary: blocks.filter((x) => x.section === "summary").map(blockJson)[0] ?? null,
    plan,
    openQuestions: live.filter((r) => r.question && !r.answer).map((r) => ({ runId: r.id, agent: r.agentName, question: r.question!, askedAt: (r.askedAt ?? r.startedAt).toISOString() })),
    decisions: ds.map(decisionJson),
    progress,
    files: [...files.values()].sort((a, c) => c.at.localeCompare(a.at) || a.path.localeCompare(c.path)),
    presence: [...presence.values()],
    handoff: { checkpoint, note: [...notes].reverse().find(isHandoff) ?? null },
    notes: blocks.filter((x) => x.section === "note" || x.section === "handoff").map(blockJson),
    comments: await listComments(db, target),
    backlinks: await backlinks(db, actor, target.ref!, t.id),
    briefs: Number(b?.n ?? 0),
  };
}

export interface ProjectPage {
  project: { id: string; key: string; name: string; color: string };
  overview: PageBlock[];
  architecture: PageBlock[];
  notes: PageBlock[];
  /** Decisions across the project (tasks and project-wide), newest first, at most 100, with their task's ref. */
  decisions: (Decision & { taskRef: string | null })[];
  /** Active memory, with the briefs that carried each entry (last 180 days). */
  rules: (MemoryEntry & { taskRef: string | null; stale: boolean; briefs: number })[];
  /** Open tasks being worked on (in progress or with a live run), with their live runs. */
  activeTasks: { task: Task; runs: RunView[] }[];
  /** Runs started in the last 14 days, newest first, at most 20 (Free: 7 days of history). */
  sessions: RunView[];
  comments: PageComment[];
}

export async function projectPage(db: Db, actor: Actor, key: string, now: Date): Promise<ProjectPage> {
  const target = await pageTarget(db, actor, { project: key }, "read");
  const p = target.project;
  const blocks = await db
    .select()
    .from(pageBlocks)
    .where(and(eq(pageBlocks.projectId, p.id), isNull(pageBlocks.taskId), isNull(pageBlocks.deletedAt)))
    .orderBy(asc(pageBlocks.section), asc(pageBlocks.position), asc(pageBlocks.createdAt));
  const ds = await db
    .select({ d: decisions, number: tasks.number })
    .from(decisions)
    .leftJoin(tasks, eq(tasks.id, decisions.taskId))
    .where(and(eq(decisions.projectId, p.id), isNull(decisions.deletedAt)))
    .orderBy(desc(decisions.createdAt))
    .limit(100);
  const mem = await listMemory(db, actor, toProject(p), { filter: "active", now, limit: 500 });
  const uses = await memoryUses(db, p.id, now);

  const open = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.projectId, p.id), isNull(tasks.deletedAt), notInArray(tasks.status, ["done", "cancelled"])))
    .orderBy(asc(tasks.sortOrder), asc(tasks.createdAt));
  const liveRows = open.length
    ? await db.select().from(agentRuns).where(and(inArray(agentRuns.taskId, open.map((t) => t.id)), isNull(agentRuns.endedAt)))
    : [];
  const liveViews = await runViews(db, liveRows);
  const active = open.filter((t) => t.status === "in_progress" || liveRows.some((r) => r.taskId === t.id));

  const cutoff = await historyCutoff(db, actor.workspaceId, now);
  const since = new Date(Math.max(now.getTime() - 14 * 86_400_000, cutoff?.getTime() ?? 0));
  const recent = await db
    .select({ r: agentRuns })
    .from(agentRuns)
    .innerJoin(tasks, eq(tasks.id, agentRuns.taskId))
    .where(and(eq(tasks.projectId, p.id), gte(agentRuns.startedAt, since)))
    .orderBy(desc(agentRuns.startedAt))
    .limit(20);

  return {
    project: { id: p.id, key: p.key, name: p.name, color: p.color },
    overview: blocks.filter((x) => x.section === "overview" || x.section === "summary").map(blockJson),
    architecture: blocks.filter((x) => x.section === "architecture").map(blockJson),
    notes: blocks.filter((x) => x.section === "note" || x.section === "handoff").map(blockJson),
    decisions: ds.map(({ d, number }) => ({ ...decisionJson(d), taskRef: d.taskId ? `${p.key}-${number}` : null })),
    rules: mem.map((m) => ({ ...m, briefs: uses.get(m.id) ?? 0 })),
    activeTasks: active.map((t) => ({ task: toTask(t, p.key), runs: liveViews.filter((r) => r.task.id === t.id) })),
    sessions: await runViews(db, recent.map((x) => x.r)),
    comments: await listComments(db, target),
  };
}
