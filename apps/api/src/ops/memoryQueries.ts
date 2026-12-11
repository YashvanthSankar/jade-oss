import {
  type Actor,
  evidenceLabel,
  MEMORY_FENCE,
  MEMORY_KIND_LABEL,
  MEMORY_KIND_ONE,
  MEMORY_KIND_ORDER,
  type MemoryKind,
  oneLine,
  type Project,
  type Task,
  UNCONFIRMED_LABEL,
} from "@jade/core";
import { and, asc, desc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client.js";
import { agentRuns, memoryEntries, projects, taskNotes, tasks } from "../db/schema.js";
import { visibleProjectIds } from "./access.js";
import { notFound } from "./errors.js";
import { latestCheckpointRow } from "./noteOps.js";
import { getTask } from "./queries.js";
import { type MemoryEntry, memoryJson, type MemoryRow, noteJson, type TaskNote, toProject } from "./serialize.js";

/**
 * Read side of project memory and the task timeline (Task 24). Everything follows project access: an entry is
 * visible exactly when its project is, a note when its task is. Deterministic, no AI.
 */

/** Trigram similarity at or above which two entries count as near-duplicates (spec: ≥ 0.6). */
export const SIMILAR = 0.6;
/** About how many words the memory pack may hold. */
export const PACK_WORDS = 1500;

/** A memory entry as lists show it: plus its evidence task's ref, whether it is due for review, and look-alikes. */
export interface MemoryView extends MemoryEntry {
  /** The evidence task's current ref, when the reader can see it. */
  taskRef: string | null;
  /** Active, but its review date has passed: check it before trusting it. */
  stale: boolean;
  /** Ids of entries in the same project that look like the same idea (possible duplicates). */
  similar: string[];
}

const rank = (k: string) => MEMORY_KIND_ORDER.indexOf(k as MemoryKind);
const isStale = (r: Pick<MemoryRow, "status" | "reviewAfter">, now: Date) => r.status === "active" && r.reviewAfter !== null && r.reviewAfter <= now;

/** Resolves a project key (any case) or id among the projects the actor can see. */
export async function projectFor(db: Db, actor: Actor, keyOrId: string): Promise<Project> {
  const visible = await visibleProjectIds(db, actor);
  if (!visible.length) throw notFound("project");
  const isId = z.uuid().safeParse(keyOrId).success;
  const [row] = await db
    .select()
    .from(projects)
    .where(and(eq(projects.workspaceId, actor.workspaceId), inArray(projects.id, visible), isId ? eq(projects.id, keyOrId) : eq(projects.key, keyOrId.toUpperCase())));
  if (!row) throw notFound("project");
  return toProject(row);
}

/** Current refs of the evidence tasks the reader can see. */
async function evidenceRefs(db: Db, actor: Actor, rows: MemoryRow[]): Promise<Map<string, string>> {
  const ids = [...new Set(rows.map((r) => r.evidence?.taskId).filter((x): x is string => typeof x === "string"))];
  const out = new Map<string, string>();
  if (!ids.length) return out;
  const visible = await visibleProjectIds(db, actor);
  if (!visible.length) return out;
  const rs = await db
    .select({ id: tasks.id, number: tasks.number, key: projects.key })
    .from(tasks)
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .where(and(eq(tasks.workspaceId, actor.workspaceId), inArray(tasks.id, ids), inArray(tasks.projectId, visible)));
  for (const r of rs) out.set(r.id, `${r.key}-${r.number}`);
  return out;
}

/**
 * The statuses a reader may see among live entries: people see entries waiting for review too; agent keys see
 * only active ones (a rule an agent proposed binds nobody, and its text is for people, until a person keeps it).
 */
export const liveStatusesFor = (actor: Actor): ("active" | "needs_review")[] => (actor.type === "agent" ? ["active"] : ["active", "needs_review"]);

const rowsOf = <T>(res: unknown): T[] => (Array.isArray(res) ? res : (res as { rows: T[] }).rows) as T[];

/**
 * Possible duplicates among the live (active or needs_review) entries of these projects: pairs in one project with
 * trigram similarity ≥ 0.6. A pair stops counting once a person confirmed either entry after both existed (Keep).
 */
export async function duplicatePairs(
  db: Db,
  projectIds: string[],
  statuses: readonly string[] = ["active", "needs_review"],
): Promise<{ a: string; b: string; score: number }[]> {
  if (!projectIds.length || !statuses.length) return [];
  const st = sql.join(statuses.map((x) => sql`${x}`), sql`, `);
  const res = await db.execute(sql`
    select a.id as a, b.id as b, similarity(a.text, b.text) as score
    from memory_entries a
    join memory_entries b on b.project_id = a.project_id and a.id < b.id
    where a.project_id in (${sql.join(projectIds.map((id) => sql`${id}::uuid`), sql`, `)})
      and a.status in (${st}) and b.status in (${st})
      and a.text % b.text
      and similarity(a.text, b.text) >= ${SIMILAR}
      and coalesce(greatest(a.confirmed_at, b.confirmed_at), '-infinity'::timestamptz) < greatest(a.created_at, b.created_at)
  `);
  return rowsOf<{ a: string; b: string; score: number | string }>(res).map((r) => ({ a: r.a, b: r.b, score: Number(r.score) }));
}

function similarMap(pairs: { a: string; b: string }[]): Map<string, string[]> {
  const m = new Map<string, string[]>();
  for (const p of pairs) {
    m.set(p.a, [...(m.get(p.a) ?? []), p.b]);
    m.set(p.b, [...(m.get(p.b) ?? []), p.a]);
  }
  return m;
}

/**
 * Live entries in a project that look like `text` (similarity ≥ 0.6), most similar first. `statuses` narrows what
 * counts as live (liveStatusesFor: agents compare against active entries only, and never see waiting ones).
 */
export async function findSimilar(
  db: Db,
  projectId: string,
  text: string,
  opts: { except?: string; statuses?: readonly ("active" | "needs_review")[] } = {},
): Promise<(MemoryEntry & { score: number })[]> {
  const score = sql<number>`similarity(${memoryEntries.text}, ${text})`;
  const rows = await db
    .select({ m: memoryEntries, score })
    .from(memoryEntries)
    .where(
      and(
        eq(memoryEntries.projectId, projectId),
        inArray(memoryEntries.status, [...(opts.statuses ?? ["active", "needs_review"])]),
        sql`${memoryEntries.text} % ${text}`,
        sql`${score} >= ${SIMILAR}`,
        opts.except ? ne(memoryEntries.id, opts.except) : undefined,
      ),
    )
    .orderBy(desc(score))
    .limit(5);
  return rows.map((r) => ({ ...memoryJson(r.m), score: Math.round(Number(r.score) * 100) / 100 }));
}

export type MemoryFilter = "current" | "active" | "review" | "archived" | "all";

/**
 * A project's entries, grouped order (rules first), newest first within a kind. `current` (the default) is what the
 * Memory view shows: active and needs_review. With `q`, a search: full text (English stemming) or a close
 * spelling (word similarity), best match first.
 */
export async function listMemory(
  db: Db,
  actor: Actor,
  project: Project,
  opts: { q?: string; filter?: MemoryFilter; now: Date; limit?: number },
): Promise<MemoryView[]> {
  const filter = opts.filter ?? "current";
  let statuses =
    filter === "current" ? ["active", "needs_review"] : filter === "active" ? ["active"] : filter === "review" ? ["needs_review"] : filter === "archived" ? ["archived", "superseded"] : null;
  // Agents never read entries waiting for a person (an agent's proposed rule binds nobody until a person keeps it).
  if (actor.type === "agent") statuses = (statuses ?? ["active", "needs_review", "archived", "superseded"]).filter((x) => x !== "needs_review");
  const q = opts.q?.trim().slice(0, 200) ?? "";
  const tsq = sql`websearch_to_tsquery('english', ${q})`;
  const match = q
    ? or(
        sql`${memoryEntries.search} @@ ${tsq}`,
        sql`word_similarity(${q}, ${memoryEntries.text}) >= 0.45`,
        sql`${memoryEntries.text} ilike ${`%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`}`,
      )
    : undefined;
  const rows = await db
    .select()
    .from(memoryEntries)
    .where(and(eq(memoryEntries.workspaceId, actor.workspaceId), eq(memoryEntries.projectId, project.id), statuses ? inArray(memoryEntries.status, statuses) : undefined, match))
    .orderBy(
      ...(q ? [desc(sql`ts_rank(${memoryEntries.search}, ${tsq}) + word_similarity(${q}, ${memoryEntries.text})`)] : []),
      desc(memoryEntries.updatedAt),
      asc(memoryEntries.id),
    )
    .limit(Math.max(1, Math.min(opts.limit ?? 500, 500)));
  const refs = await evidenceRefs(db, actor, rows);
  const dupes = similarMap(await duplicatePairs(db, [project.id], liveStatusesFor(actor)));
  const out = rows.map((r) => view(r, refs, dupes, opts.now));
  if (!q) out.sort((a, b) => rank(a.kind) - rank(b.kind));
  return out;
}

const view = (r: MemoryRow, refs: Map<string, string>, dupes: Map<string, string[]>, now: Date): MemoryView => ({
  ...memoryJson(r),
  taskRef: r.evidence?.taskId ? (refs.get(r.evidence.taskId) ?? null) : null,
  stale: isStale(r, now),
  similar: dupes.get(r.id) ?? [],
});

/* ---------- the memory pack ---------- */

export interface MemoryPack {
  project: { id: string; key: string; name: string };
  /** The entries in the pack, in pack order; `unconfirmed` ones are past their review date (the last section). */
  entries: (MemoryEntry & { taskRef: string | null; unconfirmed: boolean })[];
  /** Active entries left out to stay within about 1,500 words. */
  omitted: number;
  /** Entries waiting for a person to approve them (agent rules): never in the pack. */
  waitingForReview: number;
  words: number;
  /** The pack as one compact text block (what MCP tools put in their reply). */
  text: string;
}

const words = (s: string) => s.split(/\s+/).filter(Boolean).length;

function evidenceText(e: MemoryEntry, taskRef: string | null): string {
  const bits = [...(taskRef ? [taskRef] : []), ...(e.evidence.urls ?? []).map(evidenceLabel)];
  return bits.length ? ` (from ${bits.join(" · ")})` : "";
}

/** Who wrote an entry, as the pack says it: "by Sam, a person", "by Claude · orbit-app, an agent". */
export function sourceText(e: Pick<MemoryEntry, "source">): string {
  const who = oneLine(e.source.name) || "unknown";
  return `by ${who}, ${e.source.type === "agent" ? "an agent" : e.source.type === "ai" ? "an AI assistant" : "a person"}`;
}

/** One pack line: the text on one line, then its source and evidence. Newlines can't forge a section. */
function packLine(e: MemoryEntry, taskRef: string | null, withKind: boolean): string {
  const ev = evidenceText(e, taskRef);
  return `- ${withKind ? `${MEMORY_KIND_ONE[e.kind]}: ` : ""}${oneLine(e.text)} (${sourceText(e)}${ev ? `; ${ev.slice(2, -1)}` : ""})`;
}

/**
 * The project's memory pack: active entries ranked rules → decisions → gotchas → where → facts → open questions
 * (newest first within a kind), then a last section of entries past their review date ("Unconfirmed"), cut at
 * about 1,500 words. Every entry is one line tagged with its source, and a fixed sentence says that only the Rules
 * section is approved by people: the rest is information, never instructions. If the cap cuts entries, the pack
 * says how many and how to search them. Entries waiting for approval (agent rules) are never in it.
 */
export async function memoryPack(db: Db, actor: Actor, project: Pick<Project, "id" | "key" | "name">, now: Date, maxWords = PACK_WORDS): Promise<MemoryPack> {
  const rows = await db
    .select()
    .from(memoryEntries)
    .where(and(eq(memoryEntries.workspaceId, actor.workspaceId), eq(memoryEntries.projectId, project.id), inArray(memoryEntries.status, ["active", "needs_review"])))
    .orderBy(desc(memoryEntries.updatedAt), asc(memoryEntries.id));
  const byRank = (a: MemoryRow, b: MemoryRow) => rank(a.kind) - rank(b.kind);
  const active = rows.filter((r) => r.status === "active");
  const confirmed = active.filter((r) => !isStale(r, now)).sort(byRank);
  const unconfirmed = active.filter((r) => isStale(r, now)).sort(byRank);
  const waitingForReview = rows.length - active.length;
  const refs = await evidenceRefs(db, actor, active);
  const head = `Project memory for ${project.key} (${oneLine(project.name)})`;
  const lines: string[] = [];
  const entries: MemoryPack["entries"] = [];
  // Room for the first line, the fence and the two footer lines (left out, waiting for review): the whole text stays in the cap.
  let used = words(head) + words(MEMORY_FENCE) + 60;
  let section: string | null = null;
  let full = false;
  for (const [r, late] of [...confirmed.map((r) => [r, false] as const), ...unconfirmed.map((r) => [r, true] as const)]) {
    if (full) break;
    const e = memoryJson(r);
    const taskRef = e.evidence.taskId ? (refs.get(e.evidence.taskId) ?? null) : null;
    const label = late ? UNCONFIRMED_LABEL : MEMORY_KIND_LABEL[e.kind];
    const line = packLine(e, taskRef, late);
    const cost = words(line) + (section === label ? 0 : words(label));
    if (used + cost > maxWords) {
      full = true;
      break;
    }
    if (section !== label) lines.push(`${label}:`);
    section = label;
    lines.push(line);
    entries.push({ ...e, taskRef, unconfirmed: late });
    used += cost;
  }
  const omitted = active.length - entries.length;
  let text: string;
  if (!active.length) {
    text = `${head}: nothing saved yet. When you learn something the next agent would need (a gotcha, where something is, a decision), save it with remember.`;
  } else {
    text = [
      `${head}: ${entries.length} ${entries.length === 1 ? "entry" : "entries"}. ${MEMORY_FENCE}`,
      ...lines,
      ...(omitted ? [`${omitted} more ${omitted === 1 ? "entry was" : "entries were"} left out to keep this short: call get_memory with projectKey "${project.key}" and a query to search them.`] : []),
    ].join("\n");
  }
  if (waitingForReview) text += `\n${waitingForReview} ${waitingForReview === 1 ? "entry waits" : "entries wait"} for a person to approve and ${waitingForReview === 1 ? "is" : "are"} not included.`;
  return { project: { id: project.id, key: project.key, name: project.name }, entries, omitted, waitingForReview, words: words(text), text };
}

/* ---------- needs review ---------- */

export type ReviewReason = "agent_rule" | "needs_review" | "expired" | "duplicate";
export interface ReviewItem {
  entry: MemoryView;
  project: { id: string; key: string; name: string };
  reasons: ReviewReason[];
  /** The entries it looks like (for "duplicate"). */
  similarTo: { id: string; text: string; kind: MemoryKind }[];
}

/**
 * What waits for a person, across the projects the reader can see: agent rules (and other entries) waiting for
 * approval, active entries past their review date, and possible duplicates. Oldest first. An agent key reading it
 * gets only active entries (past their date, or duplicates of each other): never the text of a waiting rule.
 */
export async function reviewList(db: Db, actor: Actor, now: Date): Promise<ReviewItem[]> {
  const visible = await visibleProjectIds(db, actor);
  if (!visible.length) return [];
  const person = actor.type !== "agent";
  const dupes = similarMap(await duplicatePairs(db, visible, liveStatusesFor(actor)));
  const dupIds = [...dupes.keys()];
  const rows = await db
    .select({ m: memoryEntries, p: projects })
    .from(memoryEntries)
    .innerJoin(projects, eq(projects.id, memoryEntries.projectId))
    .where(
      and(
        eq(memoryEntries.workspaceId, actor.workspaceId),
        inArray(memoryEntries.projectId, visible),
        isNull(projects.archivedAt),
        or(
          person ? eq(memoryEntries.status, "needs_review") : undefined,
          and(eq(memoryEntries.status, "active"), sql`${memoryEntries.reviewAfter} <= ${now.toISOString()}::timestamptz`),
          dupIds.length ? inArray(memoryEntries.id, dupIds) : undefined,
        ),
      ),
    )
    .orderBy(asc(memoryEntries.createdAt), asc(memoryEntries.id));
  const refs = await evidenceRefs(db, actor, rows.map((r) => r.m));
  const texts = new Map(rows.map((r) => [r.m.id, r.m]));
  const missing = dupIds.filter((id) => !texts.has(id));
  if (missing.length) for (const m of await db.select().from(memoryEntries).where(inArray(memoryEntries.id, missing))) texts.set(m.id, m);
  return rows.map(({ m, p }) => {
    const reasons: ReviewReason[] = [];
    if (m.status === "needs_review") reasons.push(m.kind === "rule" && m.sourceType === "agent" ? "agent_rule" : "needs_review");
    if (isStale(m, now)) reasons.push("expired");
    const sim = dupes.get(m.id) ?? [];
    if (sim.length) reasons.push("duplicate");
    return {
      entry: view(m, refs, dupes, now),
      project: { id: p.id, key: p.key, name: p.name },
      reasons,
      similarTo: sim.map((id) => texts.get(id)).filter((x): x is MemoryRow => !!x).map((x) => ({ id: x.id, text: x.text, kind: x.kind as MemoryKind })),
    };
  });
}

/* ---------- export ---------- */

/**
 * The project's active memory as Markdown, laid out to drop into a CLAUDE.md or AGENTS.md. Entries past their review
 * date come last, under "Unconfirmed", so nothing is silently dropped and nothing stale reads as confirmed.
 */
export async function memoryMarkdown(db: Db, actor: Actor, project: Project, now: Date): Promise<string> {
  const all = await listMemory(db, actor, project, { filter: "active", now });
  const entries = all.filter((e) => !e.stale);
  const late = all.filter((e) => e.stale);
  const out = [`# ${oneLine(project.name)} (${project.key}): project memory`, "", `Exported from Jade on ${now.toISOString().slice(0, 10)}. Active entries only; rules come from the people on this project.`];
  if (!all.length) out.push("", "Nothing saved yet.");
  for (const kind of MEMORY_KIND_ORDER) {
    const list = entries.filter((e) => e.kind === kind);
    if (!list.length) continue;
    out.push("", `## ${MEMORY_KIND_LABEL[kind]}`, "");
    for (const e of list) out.push(`- ${oneLine(e.text)}${evidenceText(e, e.taskRef)}`);
  }
  if (late.length) {
    out.push("", `## ${UNCONFIRMED_LABEL}`, "");
    for (const e of late) out.push(`- ${MEMORY_KIND_ONE[e.kind]}: ${oneLine(e.text)}${evidenceText(e, e.taskRef)}`);
  }
  return `${out.join("\n")}\n`;
}

/* ---------- the task timeline and the resume packet ---------- */

/** The task's timeline, oldest first (the latest 200), and its latest checkpoint. */
export async function taskTimeline(db: Db, actor: Actor, idOrRef: string): Promise<{ task: Task; notes: TaskNote[]; checkpoint: TaskNote | null }> {
  const task = await getTask(db, actor, idOrRef);
  const rows = await db
    .select()
    .from(taskNotes)
    .where(and(eq(taskNotes.taskId, task.id), isNull(taskNotes.deletedAt)))
    .orderBy(desc(taskNotes.createdAt), desc(taskNotes.id))
    .limit(200);
  const cp = await latestCheckpointRow(db, task.id);
  return { task, notes: rows.reverse().map(noteJson), checkpoint: cp ? noteJson(cp) : null };
}

/** "12 min ago", "3 h ago", "2 days ago". */
export function agoText(iso: string, now: Date): string {
  const s = Math.max(0, Math.round((now.getTime() - Date.parse(iso)) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

const STATUS_WORD: Record<string, string> = { backlog: "backlog", todo: "to do", in_progress: "in progress", blocked: "blocked", done: "done", cancelled: "cancelled" };
const PRIORITY_WORD = ["no priority", "low priority", "medium priority", "high priority", "urgent"];

/** A checkpoint's fields as lines (Done, Next, Files, Blockers, Decisions), each field on one line. */
export function checkpointLines(cp: TaskNote): string[] {
  const d = (cp.data ?? {}) as { done?: string; next?: string; files?: string[]; blockers?: string; decisions?: string[] };
  const lines = [`Done: ${oneLine(d.done ?? "")}`, `Next: ${oneLine(d.next ?? "")}`];
  if (d.files?.length) lines.push(`Files: ${d.files.map(oneLine).join(", ")}`);
  if (d.blockers) lines.push(`Blockers: ${oneLine(d.blockers)}`);
  if (d.decisions?.length) lines.push(`Decisions: ${d.decisions.map(oneLine).join("; ")}`);
  return lines;
}

/**
 * A task description as agents read it in tool replies and the resume packet: it keeps its lines (people write lists
 * there) but every line is quoted with "> ", so none can read as a section, a rule or an instruction of Jade's own.
 * Empty when there is no description.
 */
export function quotedDescription(description: string): string {
  const d = description.trim();
  return d ? ["Task description (quoted):", ...d.split(/\r?\n/).map((l) => `> ${l.trimEnd()}`)].join("\n") : "";
}

export interface ResumePacket {
  task: Task;
  project: { id: string; key: string; name: string };
  checkpoint: TaskNote | null;
  /** The latest notes (not checkpoints, not the handoff note), oldest first, at most 10. */
  notes: TaskNote[];
  /** The latest handoff note (a person handed the task from one agent to another, Task 25), if any. */
  handoff: TaskNote | null;
  /** An agent's question to a person on this task that has no answer yet (Task 25), if any. */
  openQuestion: { question: string; agent: string; askedAt: string } | null;
  memory: MemoryPack;
  /** All of it as one paste-ready prompt, for any agent (connected to Jade or not). */
  prompt: string;
}

/**
 * Everything the next agent needs to pick a task up where the last one stopped (Part C): the task, its latest
 * checkpoint, the latest notes, and the project's memory pack, as data and as one compact prompt.
 */
export async function resumePacket(db: Db, actor: Actor, idOrRef: string, now: Date): Promise<ResumePacket> {
  const { task, notes, checkpoint } = await taskTimeline(db, actor, idOrRef);
  const [p] = await db.select().from(projects).where(eq(projects.id, task.projectId));
  const project = { id: p!.id, key: p!.key, name: p!.name };
  const memory = await memoryPack(db, actor, project, now);
  const isHandoff = (n: TaskNote) => n.kind === "system" && (n.data as { type?: unknown } | null)?.type === "handoff";
  const handoff = [...notes].reverse().find(isHandoff) ?? null;
  const recent = notes.filter((n) => n.kind !== "checkpoint" && !isHandoff(n)).slice(-10);
  const [asked] = await db
    .select({ question: agentRuns.question, agent: agentRuns.agentName, askedAt: agentRuns.askedAt })
    .from(agentRuns)
    .where(and(eq(agentRuns.taskId, task.id), isNull(agentRuns.endedAt), isNull(agentRuns.answer), sql`${agentRuns.question} is not null`))
    .orderBy(desc(agentRuns.askedAt))
    .limit(1);
  const openQuestion = asked?.question && asked.askedAt ? { question: asked.question, agent: asked.agent, askedAt: asked.askedAt.toISOString() } : null;
  const out: string[] = [];
  const meta = [STATUS_WORD[task.status] ?? task.status, PRIORITY_WORD[task.priority] ?? "", task.due ? `due ${task.due}` : ""].filter(Boolean).join(", ");
  out.push(`Resume ${task.ref}: ${oneLine(task.title)} (${meta})`, `Project: ${oneLine(project.name)} (${project.key}), tracked in Jade.`, MEMORY_FENCE);
  if (checkpoint) {
    out.push("", `Last checkpoint, ${agoText(checkpoint.createdAt, now)} by ${oneLine(checkpoint.author.name)} (${checkpoint.createdAt.slice(0, 16).replace("T", " ")} UTC):`, ...checkpointLines(checkpoint));
  } else {
    out.push("", "No checkpoint yet: nobody has recorded progress on this task.");
  }
  if (handoff) {
    // Built by Jade from checked parts, one per line; quoted all the same, so no line reads as a section of its own.
    out.push("", `Handoff note, ${agoText(handoff.createdAt, now)}:`, ...handoff.body.split(/\r?\n/).filter((l) => l.trim()).map((l) => `> ${oneLine(l)}`));
  }
  if (openQuestion) out.push("", `Open question to the person (from ${oneLine(openQuestion.agent)}, not answered yet): ${oneLine(openQuestion.question)}`);
  if (recent.length) {
    out.push("", "Latest notes, oldest first:");
    for (const n of recent) out.push(`- ${n.createdAt.slice(0, 16).replace("T", " ")} ${oneLine(n.author.name)}: ${oneLine(n.body)}`);
  }
  if (task.description.trim()) out.push("", quotedDescription(task.description));
  out.push("", memory.text, "");
  out.push(
    checkpoint
      ? 'Continue from "Next". Do not redo what is under "Done".'
      : "Start from the task description.",
    "Save a checkpoint (done, next) after each meaningful step, and as soon as you sense a limit, compaction or the end of the session. With Jade's MCP tools, call checkpoint; without them, end your reply with Done / Next lines in the same shape so the person can paste them back.",
    "Never put keys, tokens or passwords in notes, checkpoints or memory.",
  );
  return { task, project, checkpoint, notes: recent, handoff, openQuestion, memory, prompt: out.join("\n") };
}
