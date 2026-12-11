import type { ReviewItem, RunView } from "./api";
import { RECENT_MS } from "./runs";

/**
 * Now and the Inbox (redesign Tasks 4–5): everything that waits on a person, as one list. Built on the client from what
 * the API already returns (GET /runs and GET /memory/review); nothing here is estimated or invented.
 *
 * - question: a run waiting on you (ask_human)
 * - looping: a live run flagged as looping
 * - expired: a run whose claim lapsed in the last day, when no later run took the same task
 * - handoff: a run its agent handed back (released) in the last day, when no later run took the task
 * - rule: project memory waiting for a person (an agent's rule, a fact past its date, a possible duplicate)
 */
export type NeedsYouKind = "question" | "rule" | "expired" | "looping" | "handoff";

export type NeedsYouItem = {
  kind: NeedsYouKind;
  id: string;
  ref: string;
  title: string;
  at: string;
  runId?: string;
  memoryId?: string;
  taskId?: string;
};

const ms = (iso: string | null | undefined) => (iso ? Date.parse(iso) : 0);

/** Every item that waits on a person, newest first. `runs` is live and recently ended together. */
export function needsYouItems(runs: RunView[], review: ReviewItem[], now: number): NeedsYouItem[] {
  const out: NeedsYouItem[] = [];
  // The newest start per task: an expired claim is only news while nothing has picked the task up since.
  const latestStart = new Map<string, number>();
  for (const r of runs) latestStart.set(r.task.id, Math.max(latestStart.get(r.task.id) ?? 0, ms(r.startedAt)));

  for (const r of runs) {
    const base = { ref: r.task.ref, title: r.task.title, runId: r.id, taskId: r.task.id };
    if (r.state === "waiting_on_you") {
      out.push({ kind: "question", id: `q:${r.id}`, at: r.askedAt ?? r.lastSeenAt, ...base });
    } else if (r.state !== "ended" && r.loopFlag) {
      out.push({ kind: "looping", id: `l:${r.id}`, at: r.loopFlag.at, ...base });
    } else if (r.state === "ended" && (r.outcome === "expired" || r.outcome === "released") && r.endedAt) {
      const recent = now - ms(r.endedAt) < RECENT_MS;
      const superseded = (latestStart.get(r.task.id) ?? 0) > ms(r.startedAt);
      if (!recent || superseded) continue;
      if (r.outcome === "expired") out.push({ kind: "expired", id: `e:${r.id}`, at: r.endedAt, ...base });
      else out.push({ kind: "handoff", id: `h:${r.id}`, at: r.endedAt, ...base });
    }
  }
  for (const it of review) {
    out.push({
      kind: "rule",
      id: `r:${it.entry.id}`,
      ref: it.entry.taskRef ?? it.project.key,
      title: it.entry.text,
      at: it.entry.createdAt,
      memoryId: it.entry.id,
      ...(it.entry.evidence.taskId ? { taskId: it.entry.evidence.taskId } : {}),
    });
  }
  return out.sort((a, b) => ms(b.at) - ms(a.at) || a.id.localeCompare(b.id));
}

/**
 * An expired claim or a handed-back task stops needing you once someone acted on the task: it was given to an agent
 * or a person, or it is done or cancelled. Every other item goes when its source changes (the run, the memory entry).
 */
export function stillOpen(item: NeedsYouItem, task: { status: string; assigneeAgentKeyId: string | null; assigneeUserId: string | null; deletedAt?: string | null } | undefined): boolean {
  if (item.kind !== "expired" && item.kind !== "handoff") return true;
  if (!task) return true;
  if (task.deletedAt) return false;
  if (task.status === "done" || task.status === "cancelled") return false;
  return !task.assigneeAgentKeyId && !task.assigneeUserId;
}

/** The words for one kind, in the Inbox's tabs and the items' eyebrows. */
export const KIND_LABEL: Record<NeedsYouKind, string> = {
  question: "Question",
  rule: "Memory",
  expired: "Claim",
  looping: "Loop",
  handoff: "Hand-off",
};

/** "12s", "4m", "2h", "3d": how long ago, short (Now and the Inbox list). */
export function agoShort(iso: string | null, now: number): string {
  if (!iso) return "";
  const s = Math.max(0, Math.floor((now - Date.parse(iso)) / 1000));
  if (s < 5) return "now";
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

/** "just now", "12s ago", "4m ago": the last call of a live run. */
export function agoLong(iso: string | null, now: number): string {
  const s = agoShort(iso, now);
  if (!s) return "";
  return s === "now" ? "just now" : `${s} ago`;
}
