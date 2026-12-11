import { type Actor, type BriefClient, type BriefInput, type BriefResult, buildBrief, type MemoryKind, type StepState } from "@jade/core";
import { and, asc, count, desc, eq, gte, isNull, ne, notExists, or, sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { agentRuns, briefDeliveries, commentDeliveries, decisions, memoryEntries, notebookEvents, pageComments, taskNotes, tasks } from "../db/schema.js";
import { latestCheckpointRow } from "./noteOps.js";
import { importedClaudeMd } from "./import.js";
import { gateFor, markDelivered, pageTarget, pendingComments, planSteps, type Target } from "./notebook.js";
import { liveRun, leaseMinutes } from "./runs.js";

/**
 * The session brief over the database (Notebook N2): loads the records for a task (or a project) as the reader may
 * see them, ranks them with the pure buildBrief, and records what an agent key was sent (brief_deliveries: "used in N
 * briefs"; comments given are marked read). People can preview a brief (the brief page); nothing is recorded then.
 */

/** "Used in N briefs" counts deliveries from this long ago. */
export const BRIEF_USE_DAYS = 180;

export interface BriefRequest {
  task?: string;
  project?: string;
  files: string[];
  claudeMd: string[];
  budget?: number;
  client?: BriefClient;
  session?: string;
}

/** The contract the plugin builds against: GET /v1/brief's answer. */
export type BriefResponse = BriefResult & { deliveryId: string | null };

/** How many briefs (in the last 180 days) carried each memory entry of a project. */
export async function memoryUses(db: Db, projectId: string, now: Date): Promise<Map<string, number>> {
  const since = new Date(now.getTime() - BRIEF_USE_DAYS * 86_400_000);
  const res = await db.execute(sql`
    select m.id::text as id, count(*)::int as n
    from ${briefDeliveries} d, unnest(d.memory_ids) as m(id)
    where d.project_id = ${projectId} and d.created_at >= ${since.toISOString()}::timestamptz
    group by 1`);
  const rows = (Array.isArray(res) ? res : (res as { rows: unknown[] }).rows) as { id: string; n: number | string }[];
  return new Map(rows.map((r) => [r.id, Number(r.n)]));
}

const sourceOf = (r: typeof memoryEntries.$inferSelect) => `${r.sourceName}, ${r.sourceType === "agent" ? "an agent" : r.sourceType === "ai" ? "an AI assistant" : "a person"}`;

/** Everything buildBrief needs, loaded for the reader. */
export async function briefInput(db: Db, actor: Actor, target: Target, req: BriefRequest, now: Date): Promise<BriefInput> {
  const { project, task } = target;
  const taskId = task?.id ?? null;

  let checkpoint: BriefInput["checkpoint"] = null;
  let olderCheckpoints = 0;
  let plan: { n: number; text: string; state: StepState }[] = [];
  let questions: BriefInput["questions"] = [];
  if (taskId) {
    const cp = await latestCheckpointRow(db, taskId);
    if (cp) {
      const d = (cp.data ?? {}) as { done?: string; next?: string; files?: string[]; blockers?: string };
      checkpoint = { id: cp.id, at: cp.createdAt.toISOString(), author: cp.authorName, done: d.done ?? cp.body, next: d.next ?? "", files: d.files ?? [], blockers: d.blockers ?? null };
      const [c] = await db
        .select({ n: count() })
        .from(taskNotes)
        .where(and(eq(taskNotes.taskId, taskId), eq(taskNotes.kind, "checkpoint"), isNull(taskNotes.deletedAt), ne(taskNotes.id, cp.id)));
      olderCheckpoints = Number(c?.n ?? 0);
    }
    plan = (await planSteps(db, taskId)).map((b, i) => ({ n: i + 1, text: b.body.text, state: (b.body.state ?? "todo") as StepState }));
    const qs = await db
      .select()
      .from(agentRuns)
      .where(and(eq(agentRuns.taskId, taskId), isNull(agentRuns.endedAt), isNull(agentRuns.answer), sql`${agentRuns.question} is not null`))
      .orderBy(asc(agentRuns.askedAt));
    questions = qs.map((r) => ({ id: r.id, question: r.question!, agent: r.agentName, askedAt: (r.askedAt ?? r.startedAt).toISOString() }));
  }

  const ds = await db
    .select({ d: decisions, number: tasks.number })
    .from(decisions)
    .leftJoin(tasks, eq(tasks.id, decisions.taskId))
    .where(and(eq(decisions.projectId, project.id), isNull(decisions.deletedAt)))
    .orderBy(desc(decisions.createdAt))
    .limit(300);

  const mem = await db
    .select()
    .from(memoryEntries)
    // Active entries, and imported repo facts still waiting for review (the cold start: briefs mark them as imported).
    .where(
      and(
        eq(memoryEntries.workspaceId, actor.workspaceId),
        eq(memoryEntries.projectId, project.id),
        or(eq(memoryEntries.status, "active"), and(eq(memoryEntries.status, "needs_review"), eq(memoryEntries.origin, "import"))),
      ),
    )
    .orderBy(desc(memoryEntries.updatedAt))
    .limit(1000);
  const uses = await memoryUses(db, project.id, now);

  const fs = await db
    .select({ e: notebookEvents, number: tasks.number })
    .from(notebookEvents)
    .leftJoin(tasks, eq(tasks.id, notebookEvents.taskId))
    .where(and(eq(notebookEvents.projectId, project.id), eq(notebookEvents.kind, "failure"), gte(notebookEvents.createdAt, new Date(now.getTime() - 30 * 86_400_000))))
    .orderBy(desc(notebookEvents.id))
    .limit(100);

  let comments: BriefInput["comments"] = [];
  if (task) {
    if (actor.type === "agent") comments = await pendingComments(db, actor, { id: task.id, projectId: project.id }, now);
    else {
      // A person's preview shows what no agent has been given yet.
      const rows = await db
        .select()
        .from(pageComments)
        .where(
          and(
            eq(pageComments.taskId, task.id),
            eq(pageComments.authorType, "user"),
            isNull(pageComments.deletedAt),
            isNull(pageComments.resolvedAt),
            notExists(db.select({ x: sql`1` }).from(commentDeliveries).where(eq(commentDeliveries.commentId, pageComments.id))),
          ),
        )
        .orderBy(asc(pageComments.createdAt))
        .limit(20);
      comments = rows.map((r) => ({ id: r.id, author: r.authorName, body: r.body, at: r.createdAt.toISOString(), where: r.anchor?.step ? `step ${r.anchor.step}` : r.anchor?.section ? `the ${r.anchor.section}` : null }));
    }
  }

  return {
    now: now.toISOString(),
    budget: req.budget ?? 0,
    project: { key: project.key, name: project.name },
    task: task
      ? { ref: target.ref!, title: task.title, status: task.status, plan, leaseMinutes: actor.type === "agent" ? await leaseMinutes(db, actor.workspaceId) : null }
      : null,
    files: req.files,
    // What the client sent, and what the project's last repo import stored.
    claudeMd: [...new Set([...req.claudeMd, ...(await importedClaudeMd(db, project.id))])],
    checkpoint,
    olderCheckpoints,
    decisions: ds.map(({ d, number }) => ({
      id: d.id,
      number: d.number,
      statement: d.statement,
      why: d.why,
      step: d.step,
      at: d.createdAt.toISOString(),
      author: d.authorName,
      authorType: d.authorType as "user" | "agent" | "ai",
      taskRef: d.taskId ? `${project.key}-${number}` : null,
    })),
    memory: mem.map((m) => ({
      id: m.id,
      kind: m.kind as MemoryKind,
      text: m.text,
      paths: m.paths ?? [],
      uses: uses.get(m.id) ?? 0,
      confirmedAt: m.confirmedAt?.toISOString() ?? null,
      updatedAt: m.updatedAt.toISOString(),
      stale: m.reviewAfter !== null && m.reviewAfter <= now,
      source: sourceOf(m),
      imported: m.status === "needs_review" && m.origin === "import",
    })),
    failures: fs.map(({ e, number }) => ({ id: String(e.id), text: e.body ?? "Failure", at: e.createdAt.toISOString(), taskRef: e.taskId ? `${project.key}-${number}` : null, author: e.actorName })),
    questions,
    comments,
  };
}

/**
 * The brief for a task or a project, as the reader may see it. For an agent key: the call renews its claim (and is
 * refused while paused), and the delivery is recorded with the comments it carried marked read.
 */
export async function getBrief(db: Db, actor: Actor, req: BriefRequest, now: Date): Promise<BriefResponse> {
  const page = req.task ? { task: req.task } : { project: req.project };
  await gateFor(db, actor, page, now);
  const target = await pageTarget(db, actor, page, "read");
  const input = await briefInput(db, actor, target, req, now);
  const result = buildBrief(input);
  let deliveryId: string | null = null;
  if (actor.type === "agent") {
    const runId = target.task ? ((await liveRun(db, actor.keyId, target.task.id))?.id ?? null) : null;
    const memoryIds = result.items.filter((i) => i.ref.startsWith("memory:")).map((i) => i.ref.slice(7));
    const [row] = await db
      .insert(briefDeliveries)
      .values({
        workspaceId: actor.workspaceId,
        projectId: target.project.id,
        taskId: target.task?.id ?? null,
        agentKeyId: actor.keyId,
        runId,
        sessionId: req.session ?? null,
        client: req.client ?? null,
        budget: result.budget,
        tokens: result.tokens,
        items: result.items.map((i) => ({ kind: i.kind, ref: i.ref })),
        leftOut: result.leftOut.length,
        memoryIds,
        createdAt: now,
      })
      .returning({ id: briefDeliveries.id });
    deliveryId = row!.id;
    const given = result.items.filter((i) => i.kind === "comment").map((i) => i.ref.slice(8));
    if (target.task && given.length) await markDelivered(db, actor, { id: target.task.id, projectId: target.project.id }, given, "brief", now);
  }
  return { ...result, deliveryId };
}
