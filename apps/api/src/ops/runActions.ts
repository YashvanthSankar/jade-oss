import {
  type Actor,
  answerIsDecision,
  expiredNote,
  LOOP_REPEATS,
  LOOP_WINDOW_MS,
  MEMORY_KIND_ONE,
  type MemoryKind,
  minutesText,
  NOTE_TEXT_MAX,
  oneLine,
  pausedText,
  QUIET_MS,
  type RunMeta,
  type Task,
} from "@jade/core";
import { and, desc, eq, inArray, isNull, lte, max, sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { activity, agentKeys, agentRunEvents, agentRuns, memoryEntries, tasks, workspaces } from "../db/schema.js";
import { requireTask } from "./access.js";
import type { EngineOp } from "./engine.js";
import { applyOpsInTx, lockForWrite, lockWorkspace } from "./engine.js";
import { conflict, forbidden, notFound, OpsError } from "./errors.js";
import { guardSecret } from "./memoryOps.js";
import { checkpointLines } from "./memoryQueries.js";
import { latestCheckpointRow } from "./noteOps.js";
import { resolveTaskId } from "./queries.js";
import { runViews, type RunView } from "./runQueries.js";
import { taskJson } from "./serialize.js";
import { addEvent, byOf, endRun, restoreRun, leaseLapsed, leaseMinutes, leaseUntil, liveRun, logRun, metaSet, type RunBy, type RunRow, setRun, SYSTEM_BY } from "./runs.js";
import { noteJson, type TaskNote } from "./serialize.js";
import type { Conflict } from "./undo.js";
import { undoGroupInTx } from "./undo.js";
import { type Author, insertDecision, pageTarget } from "./notebook.js";
import { actorView } from "../webhooks/outbox.js";

/**
 * What agents and people do to runs (Task 25). Agent side: every request marks the key as seen and renews the claim
 * lease on the task it is about; report_progress; ask_human; the person's answer, given back once; a pause that
 * refuses its calls. People side: pause, resume, answer, take back, hand off, undo the run, clear a loop flag. And
 * the worker's lease expiry. Each write runs under the workspace lock; task changes go through the ops engine.
 */

type AgentActor = Extract<Actor, { type: "agent" }>;
type Person = Extract<Actor, { type: "user" }>;

/* ---------- every agent request ---------- */

/**
 * Marks the key as seen on its live runs and, when the request is about a task, renews that run's lease (unless it
 * is paused: a paused run's lease waits for Resume). A run that was quiet (15 minutes without a request) is pushed
 * to open tabs again. Returns the key's live run on the task, if any.
 */
export async function touchAgent(db: Db, actor: AgentActor, taskId: string | null, now: Date): Promise<RunRow | null> {
  const live = and(eq(agentRuns.agentKeyId, actor.keyId), isNull(agentRuns.endedAt));
  const runs = await db.select().from(agentRuns).where(live);
  if (!runs.length) return null;
  const wasQuiet = runs.filter((r) => now.getTime() - r.lastSeenAt.getTime() >= QUIET_MS).map((r) => r.id);
  await db.update(agentRuns).set({ lastSeenAt: now }).where(and(live, lte(agentRuns.lastSeenAt, now)));
  const mine = taskId ? runs.find((r) => r.taskId === taskId) : undefined;
  if (mine && !mine.pausedAt) {
    await db.update(agentRuns).set({ leaseExpiresAt: leaseUntil(now, await leaseMinutes(db, actor.workspaceId)) }).where(and(live, eq(agentRuns.id, mine.id)));
  }
  if (wasQuiet.length) {
    // Back from quiet: tell open tabs (an activity row needs the workspace lock, to keep ids in commit order).
    await db.transaction(async (tx) => {
      await lockWorkspace(tx, actor.workspaceId);
      for (const r of await tx.select().from(agentRuns).where(and(inArray(agentRuns.id, wasQuiet), isNull(agentRuns.endedAt)))) await logRun(tx, actor, r, "update");
    });
  }
  return mine ? ((await liveRun(db, actor.keyId, mine.taskId)) ?? null) : null;
}

/**
 * The gate every agent call about a task passes: it marks the key as seen and renews the lease, then refuses the
 * call with the paused words when a person paused this key's run on the task. Other tasks are not affected.
 */
export async function gateAgent(db: Db, actor: AgentActor, task: { id: string; ref: string }, now: Date): Promise<RunRow | null> {
  const run = await touchAgent(db, actor, task.id, now);
  if (run?.state === "paused") throw conflict("paused", pausedText(task.ref).replace(/^paused: /, ""));
  return run;
}

/**
 * The same refusal for changes that don't name the task in the URL (POST /v1/ops, POST /v1/undo/:groupId): if any of
 * these tasks has this key's run paused, the whole request is refused with the paused words.
 */
export async function assertNotPaused(db: Db, actor: AgentActor, taskIds: string[]): Promise<void> {
  const ids = [...new Set(taskIds)].filter((x) => /^[0-9a-f-]{36}$/i.test(x));
  if (!ids.length) return;
  const [paused] = await db
    .select({ taskId: agentRuns.taskId })
    .from(agentRuns)
    .where(and(eq(agentRuns.agentKeyId, actor.keyId), isNull(agentRuns.endedAt), eq(agentRuns.state, "paused"), inArray(agentRuns.taskId, ids)))
    .limit(1);
  if (!paused) return;
  const t = await taskForGate(db, actor, paused.taskId);
  throw conflict("paused", pausedText(t?.ref ?? "this task").replace(/^paused: /, ""));
}

/** The tasks a list of ops changes (for the pause check on POST /v1/ops). */
export function opsTaskIds(ops: { op: string; id?: string; taskId?: string }[]): string[] {
  return ops.flatMap((o) => (o.op.startsWith("task.") && o.id ? [o.id] : o.taskId ? [o.taskId] : []));
}

/** The task id a ref names, for the gate, or null when it doesn't resolve (the call itself then reports it). */
export async function taskForGate(db: Db, actor: Actor, idOrRef: string): Promise<{ id: string; ref: string } | null> {
  try {
    const id = await resolveTaskId(db, actor, idOrRef);
    const [t] = await db.select({ number: tasks.number, projectId: tasks.projectId }).from(tasks).where(eq(tasks.id, id));
    if (!t) return null;
    const { project } = await requireTask(db, actor, id, "read");
    return { id, ref: `${project.key}-${t.number}` };
  } catch (err) {
    if (err instanceof OpsError) return null;
    throw err;
  }
}

/** The key's live run on a task, under the lock, for an agent action that needs one. */
async function myRun(tx: Db, actor: AgentActor, idOrRef: string): Promise<{ run: RunRow; taskId: string }> {
  const taskId = await resolveTaskId(tx, actor, idOrRef);
  await requireTask(tx, actor, taskId, "read");
  const run = await liveRun(tx, actor.keyId, taskId);
  if (!run) throw conflict("not_claimed", "claim the task first: this key has no live run on it");
  return { run, taskId };
}

/** report_progress: a short line on what the agent is doing, shown live in mission control and the run timeline. */
export async function reportProgress(db: Db, actor: AgentActor, idOrRef: string, note: string, meta: RunMeta, now: Date): Promise<RunView> {
  const text = oneLine(note);
  guardSecret("note", text);
  return db.transaction(async (tx) => {
    await lockForWrite(tx, actor);
    const { run } = await myRun(tx, actor, idOrRef);
    const next = await setRun(tx, run.id, { lastNote: text, lastSeenAt: now, ...metaSet(meta) });
    await addEvent(tx, next, "progress", await byOf(tx, actor), text, null, now);
    await logRun(tx, actor, next, "update");
    return (await runViews(tx, [next]))[0]!;
  });
}

/**
 * ask_human: the run waits on a person. The question shows in mission control (pinned on top, with a reply box), on
 * the task, and in the morning glance. The answer comes back on the agent's next get_task or resume_task.
 */
export async function askHuman(db: Db, actor: AgentActor, idOrRef: string, question: string, now: Date): Promise<RunView> {
  const text = question.trim();
  guardSecret("question", text);
  return db.transaction(async (tx) => {
    await lockForWrite(tx, actor);
    const { run } = await myRun(tx, actor, idOrRef);
    const next = await setRun(tx, run.id, {
      state: run.state === "paused" ? "paused" : "waiting_on_you",
      question: text,
      askedAt: now,
      answer: null,
      answeredAt: null,
      answeredBy: null,
      answerSeenAt: null,
      lastSeenAt: now,
    });
    await addEvent(tx, next, "question", await byOf(tx, actor), text, null, now);
    await logRun(tx, actor, next, "update");
    return (await runViews(tx, [next]))[0]!;
  });
}

export type AnswerForAgent =
  | { status: "answered"; question: string; answer: string; by: string; at: string }
  | { status: "waiting"; question: string; askedAt: string }
  | null;

/**
 * What the agent's next get_task / resume_task says about its question: the person's answer, given once (then marked
 * seen; it stays on the task as a note), or that the question still waits.
 */
export async function answerForAgent(db: Db, actor: AgentActor, taskId: string, now: Date): Promise<AnswerForAgent> {
  const run = await liveRun(db, actor.keyId, taskId);
  if (!run?.question) return null;
  if (run.answer && run.answeredAt) {
    if (run.answerSeenAt) return null;
    await db.update(agentRuns).set({ answerSeenAt: now }).where(eq(agentRuns.id, run.id));
    const [v] = await runViews(db, [run]);
    return { status: "answered", question: run.question, answer: run.answer, by: v?.answeredBy?.name ?? "A person", at: run.answeredAt.toISOString() };
  }
  return run.askedAt ? { status: "waiting", question: run.question, askedAt: run.askedAt.toISOString() } : null;
}

/* ---------- loop detection ---------- */

/**
 * Flags a run as looping (once; a person clears it). Deterministic: the same tool with identical arguments
 * LOOP_REPEATS times in LOOP_WINDOW_MS (counted per key by the MCP layer), or the claim cycle in startRun.
 */
export async function flagLoop(db: Db, actor: AgentActor, runId: string, flag: { kind: string; reason: string }, now: Date): Promise<void> {
  await db.transaction(async (tx) => {
    await lockWorkspace(tx, actor.workspaceId);
    const [run] = await tx.select().from(agentRuns).where(and(eq(agentRuns.id, runId), isNull(agentRuns.endedAt)));
    if (!run || run.loopFlag) return;
    const next = await setRun(tx, run.id, { loopFlag: { ...flag, at: now.toISOString() } });
    await addEvent(tx, next, "loop", SYSTEM_BY, flag.reason, { kind: flag.kind }, now);
    await logRun(tx, actor, next, "update");
  });
}

/** Counts each key's tool calls (tool + arguments) in a sliding 10-minute window, in memory. */
export function createLoopDetector(opts: { now?: () => Date } = {}) {
  const now = opts.now ?? (() => new Date());
  const calls = new Map<string, { sig: string; at: number }[]>();
  return {
    /** Forgets a key's calls (a person cleared its loop flag): only fresh repeats can flag it again. */
    reset(keyId: string): void {
      calls.delete(keyId);
    },
    /** Records a call and returns how many identical calls this key made in the window, this one included. */
    record(keyId: string, tool: string, args: unknown): number {
      const t = now().getTime();
      const sig = `${tool}\u0000${stableJson(args)}`;
      const list = (calls.get(keyId) ?? []).filter((c) => t - c.at < LOOP_WINDOW_MS);
      list.push({ sig, at: t });
      calls.set(keyId, list.slice(-200));
      return list.filter((c) => c.sig === sig).length;
    },
    /** The repeat count at which a run is flagged. */
    threshold: LOOP_REPEATS,
  };
}
export type LoopDetector = ReturnType<typeof createLoopDetector>;

function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${stableJson((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v ?? null);
}

/** The run a looping call belongs to: the key's live run on that task, else its most recently seen live run. */
export async function runForLoop(db: Db, actor: AgentActor, taskId: string | null): Promise<RunRow | null> {
  // A call about a task belongs to that task's run only; one about no task, to the key's only live run (none if two).
  if (taskId) return liveRun(db, actor.keyId, taskId);
  const live = await db.select().from(agentRuns).where(and(eq(agentRuns.agentKeyId, actor.keyId), isNull(agentRuns.endedAt))).limit(2);
  return live.length === 1 ? live[0]! : null;
}

/* ---------- people ---------- */

function asPerson(actor: Actor): Person {
  if (actor.type !== "user") throw forbidden("only people can do this");
  if (actor.role === "viewer") throw forbidden("viewers cannot make changes");
  return actor;
}

/** A run a person may act on: its task is visible and writable to them. */
async function runFor(tx: Db, actor: Person, runId: string, opts: { live?: boolean } = {}): Promise<RunRow> {
  if (!/^[0-9a-f-]{36}$/i.test(runId)) throw notFound("run");
  const [run] = await tx.select().from(agentRuns).where(and(eq(agentRuns.id, runId), eq(agentRuns.workspaceId, actor.workspaceId)));
  if (!run) throw notFound("run");
  await requireTask(tx, actor, run.taskId, "write");
  if (opts.live && run.endedAt) throw conflict("ended", "this run has ended");
  return run;
}

const view = async (tx: Db, run: RunRow) => (await runViews(tx, [run]))[0]!;

/**
 * Pause: the agent's next call about this task is refused with "paused: stop work on ORB-12 and wait; call get_task
 * later to check". Jade can't stop a process on someone's computer; the agent stops when it hears. The lease waits.
 */
export async function pauseRun(db: Db, actor: Actor, runId: string, now: Date): Promise<RunView> {
  const person = asPerson(actor);
  return db.transaction(async (tx) => {
    await lockForWrite(tx, person);
    const run = await runFor(tx, person, runId, { live: true });
    if (run.state === "paused") return view(tx, run);
    const next = await setRun(tx, run.id, { state: "paused", pausedAt: now, pausedBy: person.userId });
    await addEvent(tx, next, "pause", await byOf(tx, person), null, null, now);
    await logRun(tx, person, next, "update");
    return view(tx, next);
  });
}

/** Resume: the agent's calls work again; the lease starts over; an unanswered question is still waiting. */
export async function resumeRun(db: Db, actor: Actor, runId: string, now: Date): Promise<RunView> {
  const person = asPerson(actor);
  return db.transaction(async (tx) => {
    await lockForWrite(tx, person);
    const run = await runFor(tx, person, runId, { live: true });
    if (run.state !== "paused") return view(tx, run);
    const waiting = !!run.question && !run.answer;
    const next = await setRun(tx, run.id, {
      state: waiting ? "waiting_on_you" : "working",
      pausedAt: null,
      pausedBy: null,
      leaseExpiresAt: leaseUntil(now, await leaseMinutes(tx, person.workspaceId)),
    });
    await addEvent(tx, next, "resume", await byOf(tx, person), null, null, now);
    await logRun(tx, person, next, "update");
    return view(tx, next);
  });
}

/** A person's answer to the run's open question: saved as a task note (Undo-able), given to the agent on its next read. */
export async function answerRun(db: Db, actor: Actor, runId: string, answer: string, now: Date): Promise<{ run: RunView; note: TaskNote; groupId: string }> {
  const person = asPerson(actor);
  const text = answer.trim();
  return db.transaction(async (tx) => {
    await lockForWrite(tx, person);
    const run = await runFor(tx, person, runId, { live: true });
    if (!run.question || run.answer) throw conflict("no_question", "this run has no open question");
    const body = `Q (${oneLine(run.agentName)}): ${oneLine(run.question)}\nA: ${text}`;
    const res = await applyOpsInTx(tx, person, [{ op: "note.internal", taskId: run.taskId, kind: "note", text: body, data: { type: "answer", runId: run.id, question: run.question, answer: text } }], { now });
    const next = await setRun(tx, run.id, {
      answer: text,
      answeredAt: now,
      answeredBy: person.userId,
      answerSeenAt: null,
      state: run.state === "paused" ? "paused" : "working",
    });
    await addEvent(tx, next, "answer", await byOf(tx, person), text, null, now);
    await logRun(tx, person, next, "update");
    // The Notebook (N1): an answer is a decision on the task, with the question as its why (not a "not sure" or a
    // one-word reply). Undoing the answer's note removes it (undo.ts).
    const target = await pageTarget(tx, person, { task: run.taskId }, "read");
    const statement = oneLine(text);
    if (answerIsDecision(statement)) await insertDecision(
      tx,
      person,
      target,
      (await actorView(tx, person)) as Author,
      { statement: statement.length > 500 ? `${statement.slice(0, 499)}…` : statement, why: `Answer to ${oneLine(run.agentName)}'s question: ${oneLine(run.question)}`.slice(0, 2000) },
      { origin: "answer", runId: run.id, now, groupId: res.groupId },
    );
    return { run: await view(tx, next), note: res.results[0] as TaskNote, groupId: res.groupId };
  });
}

/** Take back: the claim ends, the task is assigned to you (to do), and the timeline says so. One Undo. */
export async function takeBack(db: Db, actor: Actor, runId: string, opts: { note?: string }, now: Date): Promise<{ run: RunView; task: Task; groupId: string }> {
  const person = asPerson(actor);
  const note = opts.note?.trim();
  if (note) guardSecret("note", note);
  return db.transaction(async (tx) => {
    await lockForWrite(tx, person);
    const run = await runFor(tx, person, runId, { live: true });
    const by = await byOf(tx, person);
    const ended = await endRun(tx, person, run, "taken_back", now, { event: false });
    await addEvent(tx, ended, "take_back", by, note ?? null, null, now);
    const text = `Taken back from ${oneLine(run.agentName)} by ${oneLine(by.name)}.${note ? ` ${note}` : ""}`.slice(0, NOTE_TEXT_MAX);
    const ops: EngineOp[] = [
      { op: "task.update", id: run.taskId, patch: { assigneeUserId: person.userId, status: "todo" } },
      { op: "note.internal", taskId: run.taskId, kind: "system", text, data: { type: "take_back", runId: run.id } },
    ];
    const res = await applyOpsInTx(tx, person, ops, { now });
    return { run: await view(tx, ended), task: res.results[0] as Task, groupId: res.groupId };
  });
}

/**
 * The handoff note (deterministic, no AI): who handed what to whom, the run (claim time, client, repo, branch), its
 * progress lines, the task's latest checkpoint, the memory entries the run wrote, the question and answer, and the
 * person's own note. Every part is on its own line, so nothing in it can forge a section. Kept within a note's size.
 */
export async function handoffText(tx: Db, run: RunRow, toName: string, byName: string, personNote: string | null, now: Date): Promise<string> {
  const when = (d: Date) => `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;
  const head = [`Handed off by ${oneLine(byName)} from ${oneLine(run.agentName)} to ${oneLine(toName)}.`];
  const where = [run.client, run.repo && `repo ${run.repo}`, run.branch && `branch ${run.branch}`].filter(Boolean).join(", ");
  head.push(`Run: claimed ${when(run.startedAt)}, ${minutesText((now.getTime() - run.startedAt.getTime()) / 60_000)} ago${where ? ` (${oneLine(where)})` : ""}.`);
  if (personNote) head.push(`Note from ${oneLine(byName)}: ${oneLine(personNote)}`);
  const tail: string[] = [];
  const cp = await latestCheckpointRow(tx, run.taskId);
  if (cp) tail.push("", `Last checkpoint (${oneLine(cp.authorName)}, ${when(cp.createdAt)}):`, ...checkpointLines(noteJson(cp)));
  const memIds = (
    await tx
      .select({ id: activity.entityId })
      .from(activity)
      .where(and(eq(activity.runId, run.id), eq(activity.entityType, "memory"), eq(activity.action, "create"), isNull(activity.undoneAt)))
  ).map((r) => r.id);
  if (memIds.length) {
    const mem = await tx.select().from(memoryEntries).where(and(inArray(memoryEntries.id, memIds), inArray(memoryEntries.status, ["active", "needs_review"])));
    if (mem.length) tail.push("", "Memory written in this run:", ...mem.map((m) => `- ${MEMORY_KIND_ONE[m.kind as MemoryKind]}: ${oneLine(m.text)}${m.status === "needs_review" ? " (waiting for review)" : ""}`));
  }
  if (run.question) tail.push("", `Question asked: ${oneLine(run.question)}`, run.answer ? `Answer: ${oneLine(run.answer)}` : "Not answered yet.");
  const progress = await tx
    .select({ body: agentRunEvents.body, at: agentRunEvents.createdAt })
    .from(agentRunEvents)
    .where(and(eq(agentRunEvents.runId, run.id), eq(agentRunEvents.kind, "progress")))
    .orderBy(agentRunEvents.seq);
  // Drop the oldest progress lines first to stay within a note's size.
  let lines = progress.slice(-10).map((p) => `- ${p.at.toISOString().slice(11, 16)} ${oneLine(p.body ?? "")}`);
  const build = () => [...head, ...(lines.length ? ["", "Progress, oldest first:", ...lines] : []), ...tail].join("\n");
  while (build().length > NOTE_TEXT_MAX && lines.length) lines = lines.slice(1);
  return build().slice(0, NOTE_TEXT_MAX);
}

/**
 * Hand off to another agent key: this run ends as handed off, the task is assigned to that key's agent (to do), and
 * the handoff note goes on the timeline, so the next agent's next_task / resume_task carries it. One Undo.
 */
export async function handOff(db: Db, actor: Actor, runId: string, toKeyId: string, opts: { note?: string }, now: Date): Promise<{ run: RunView; task: Task; groupId: string; note: TaskNote }> {
  const person = asPerson(actor);
  const personNote = opts.note?.trim() || null;
  if (personNote) guardSecret("note", personNote);
  return db.transaction(async (tx) => {
    await lockForWrite(tx, person);
    const run = await runFor(tx, person, runId, { live: true });
    if (toKeyId === run.agentKeyId) throw new OpsError("validation", "hand it to another agent", [{ path: ["to"] }]);
    const [to] = await tx.select().from(agentKeys).where(and(eq(agentKeys.keyId, toKeyId), eq(agentKeys.workspaceId, person.workspaceId)));
    if (!to || to.revokedAt) throw new OpsError("validation", "that agent can't take tasks in this project", [{ path: ["to"] }]);
    const by = await byOf(tx, person);
    const text = await handoffText(tx, run, to.name, by.name, personNote, now);
    const ended = await endRun(tx, person, run, "handed_off", now, { event: false, set: { handedTo: to.keyId } });
    await addEvent(tx, ended, "handoff", by, personNote, { to: to.keyId, toName: to.name }, now);
    const ops: EngineOp[] = [
      { op: "task.update", id: run.taskId, patch: { assigneeAgentKeyId: to.keyId, status: "todo" } },
      { op: "note.internal", taskId: run.taskId, kind: "system", text, data: { type: "handoff", runId: run.id, from: run.agentKeyId, to: to.keyId } },
    ];
    const res = await applyOpsInTx(tx, person, ops, { now });
    return { run: await view(tx, ended), task: res.results[0] as Task, groupId: res.groupId, note: res.results[1] as TaskNote };
  });
}

/** Rolls the undo-run transaction back when a group has changed since (the person decides). */
class RunConflict extends Error {
  constructor(readonly conflicts: Conflict[]) {
    super("conflict");
  }
}

export type UndoRunResult = { ok: true; groupIds: string[]; undone: number } | { ok: false; conflicts: Conflict[] };

/**
 * Undo the whole run: every change group the run's agent made in Jade during it (statuses, new tasks, edits, notes,
 * checkpoints, memory), newest first, through the undo engine, all in one transaction. If anything those groups wrote
 * has changed since, nothing changes and the conflicts come back (force overrides). It never touches code.
 */
export async function undoRun(db: Db, actor: Actor, runId: string, opts: { force?: boolean } = {}): Promise<UndoRunResult> {
  const person = asPerson(actor);
  try {
    return await db.transaction(async (tx) => {
      await lockForWrite(tx, person);
      const run = await runFor(tx, person, runId);
      const groups = await tx
        .select({ groupId: activity.groupId, last: max(activity.id) })
        .from(activity)
        .where(and(eq(activity.workspaceId, person.workspaceId), eq(activity.runId, run.id), isNull(activity.undoneAt), isNull(activity.undoOf)))
        .groupBy(activity.groupId)
        .orderBy(desc(max(activity.id)));
      const done: string[] = [];
      for (const g of groups) {
        // No run is restored between groups (undoing the completion first would give the task back to the agent for
        // a moment); the tasks' final state is reconciled once below.
        const r = await undoGroupInTx(tx, person, g.groupId, { force: opts.force, noRunRestore: true });
        if (!r.ok) throw new RunConflict(r.conflicts);
        done.push(r.groupId);
      }
      if (groups.length) {
        const touched = await tx
          .selectDistinct({ id: activity.entityId })
          .from(activity)
          .where(and(eq(activity.workspaceId, person.workspaceId), eq(activity.runId, run.id), eq(activity.entityType, "task")));
        const ids = touched.map((t) => t.id);
        if (ids.length) for (const t of await tx.select().from(tasks).where(inArray(tasks.id, ids))) await restoreRun(tx, person, taskJson(t), new Date());
      }
      // What the run did is undone, so it no longer counts as done (or anything else) in the stats.
      const [after] = await tx.select().from(agentRuns).where(eq(agentRuns.id, run.id));
      if (groups.length && after?.endedAt && after.outcome !== "undone") await logRun(tx, person, await setRun(tx, run.id, { outcome: "undone" }), "update");
      return { ok: true as const, groupIds: done, undone: groups.length };
    });
  } catch (err) {
    if (err instanceof RunConflict) return { ok: false, conflicts: err.conflicts };
    throw err;
  }
}

/** A person clears a loop flag (they looked; it is fine). */
export async function clearLoopFlag(db: Db, actor: Actor, runId: string, now: Date = new Date()): Promise<RunView> {
  const person = asPerson(actor);
  return db.transaction(async (tx) => {
    await lockForWrite(tx, person);
    const run = await runFor(tx, person, runId, { live: true });
    if (!run.loopFlag) return view(tx, run);
    const next = await setRun(tx, run.id, { loopFlag: null });
    // Recorded, so the claim-cycle rule counts only releases after it (and the timeline says who cleared it).
    await addEvent(tx, next, "loop", await byOf(tx, person), null, { cleared: true }, now);
    await logRun(tx, person, next, "update");
    return view(tx, next);
  });
}

/* ---------- the worker ---------- */

/**
 * Ends every live, unpaused run whose claim lease has passed: the run ends as expired, the claim is released (the
 * task goes back to the queue, to do and unassigned, if the agent still holds it), and a system line goes on the
 * timeline ("Claim by Claude · orbit-app expired after 2h with no activity. Back in the queue."). The release is
 * written under the agent's key (it is that key's claim that ended), never tagged to a run, and can be undone.
 * Returns how many runs it ended.
 */
export async function expireLeases(db: Db, now: Date, opts: { limit?: number } = {}): Promise<number> {
  const due = await db
    .select({ id: agentRuns.id, workspaceId: agentRuns.workspaceId })
    .from(agentRuns)
    .where(and(isNull(agentRuns.endedAt), isNull(agentRuns.pausedAt), lte(agentRuns.leaseExpiresAt, now)))
    .limit(opts.limit ?? 100);
  let n = 0;
  for (const d of due) {
    const ended = await db.transaction(async (tx) => {
      await lockWorkspace(tx, d.workspaceId);
      const [run] = await tx.select().from(agentRuns).where(eq(agentRuns.id, d.id));
      if (!run || !leaseLapsed(run, now)) return false;
      const [task] = await tx.select().from(tasks).where(eq(tasks.id, run.taskId));
      const lease = await leaseMinutes(tx, run.workspaceId);
      const keyActor: AgentActor = { type: "agent", keyId: run.agentKeyId, workspaceId: run.workspaceId, projectIds: task ? [task.projectId] : [], scopes: ["tasks:read", "tasks:write"] };
      const text = expiredNote(run.agentName, lease);
      const ended = await endRun(tx, keyActor, run, "expired", now, { event: false });
      await addEvent(tx, ended, "expired", SYSTEM_BY as RunBy, text, { leaseMinutes: lease }, now);
      if (task && !task.deletedAt && task.assigneeAgentKeyId === run.agentKeyId && task.status !== "done" && task.status !== "cancelled") {
        await applyOpsInTx(
          tx,
          keyActor,
          [
            { op: "task.update", id: task.id, patch: { assigneeAgentKeyId: null, ...(task.status === "in_progress" ? { status: "todo" as const } : {}) } },
            { op: "note.internal", taskId: task.id, kind: "system", text, data: { type: "expired", runId: run.id, leaseMinutes: lease } },
          ],
          { noRun: true, now, system: true },
        );
      }
      return true;
    });
    if (ended) n++;
  }
  return n + (await releaseRunlessClaims(db, now, opts));
}

/**
 * The safety net (review fix 1): an agent-held in_progress task with no live run (a claim from before runs existed,
 * or one a change left without a run) is released once the task has not changed for the workspace's lease, exactly
 * like an expired claim. So no agent-held task can stay stuck.
 */
async function releaseRunlessClaims(db: Db, now: Date, opts: { limit?: number }): Promise<number> {
  const rows = rowsOf<{ id: string; workspace_id: string }>(
    await db.execute(sql`
      select t.id, t.workspace_id from ${tasks} t
      join ${workspaces} w on w.id = t.workspace_id
      where t.status = 'in_progress' and t.deleted_at is null and t.assignee_agent_key_id is not null
        and t.updated_at <= ${now.toISOString()}::timestamptz - make_interval(mins => w.claim_lease_minutes)
        and not exists (select 1 from ${agentRuns} r where r.task_id = t.id and r.agent_key_id = t.assignee_agent_key_id and r.ended_at is null)
      limit ${opts.limit ?? 100}
    `),
  );
  let n = 0;
  for (const r of rows) {
    const done = await db.transaction(async (tx) => {
      await lockWorkspace(tx, r.workspace_id);
      const [task] = await tx.select().from(tasks).where(eq(tasks.id, r.id));
      if (!task?.assigneeAgentKeyId || task.status !== "in_progress" || task.deletedAt) return false;
      const lease = await leaseMinutes(tx, task.workspaceId);
      if (task.updatedAt.getTime() > now.getTime() - lease * 60_000) return false;
      if (await liveRun(tx, task.assigneeAgentKeyId, task.id)) return false;
      const [k] = await tx.select({ name: agentKeys.name, lastUsedAt: agentKeys.lastUsedAt }).from(agentKeys).where(eq(agentKeys.keyId, task.assigneeAgentKeyId));
      const keyActor: AgentActor = { type: "agent", keyId: task.assigneeAgentKeyId, workspaceId: task.workspaceId, projectIds: [task.projectId], scopes: ["tasks:read", "tasks:write"] };
      // The key made requests within the lease: it isn't gone, so it gets a run (a fresh lease that its calls about
      // this task renew) instead of losing the task. Only a key idle for the whole lease loses it, so "no activity" holds.
      if (k?.lastUsedAt && k.lastUsedAt.getTime() > now.getTime() - lease * 60_000) {
        await restoreRun(tx, keyActor, taskJson(task), now);
        return false;
      }
      await applyOpsInTx(
        tx,
        keyActor,
        [
          { op: "task.update", id: task.id, patch: { assigneeAgentKeyId: null, status: "todo" } },
          { op: "note.internal", taskId: task.id, kind: "system", text: expiredNote(k?.name ?? "an agent", lease), data: { type: "expired", runId: null, leaseMinutes: lease } },
        ],
        { noRun: true, now, system: true },
      );
      return true;
    });
    if (done) n++;
  }
  return n;
}

const rowsOf = <T>(res: unknown): T[] => (Array.isArray(res) ? res : (res as { rows: T[] }).rows) as T[];
