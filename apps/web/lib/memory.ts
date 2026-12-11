import { evidenceLabel, MEMORY_KIND_ORDER, type MemoryKind } from "@jade/core";
import { errorText } from "./actions";
import { ApiError, memoryReview, undoGroup, type MemoryView, type ReviewItem, type TaskNote } from "./api";
import { store } from "./store";
import { ui } from "./ui";

/**
 * Project memory and the task timeline in the app (Task 24): grouping, the words the views use, and the Undo
 * toasts for memory and note writes (the same receipts as task changes: Undo, then Redo, with the conflict choice).
 */

export const KIND_TITLE: Record<MemoryKind, string> = {
  rule: "Rules",
  decision: "Decisions",
  gotcha: "Gotchas",
  where: "Where things are",
  fact: "Facts",
  open_question: "Open questions",
};
export const KIND_ONE: Record<MemoryKind, string> = {
  rule: "Rule",
  decision: "Decision",
  gotcha: "Gotcha",
  where: "Where",
  fact: "Fact",
  open_question: "Open question",
};
/** What each kind is for, in the composer's picker. */
export const KIND_HINT: Record<MemoryKind, string> = {
  rule: "How work must be done here",
  decision: "What was chosen, and why",
  gotcha: "A trap that cost time",
  where: "Paths, URLs, commands",
  fact: "True now; checked every 60 days",
  open_question: "Not settled yet",
};
export const KINDS = MEMORY_KIND_ORDER;

/** Entries grouped by kind, in pack order (rules first); empty kinds are left out. */
export function groupByKind<T extends { kind: MemoryKind }>(entries: T[]): { kind: MemoryKind; entries: T[] }[] {
  return KINDS.map((kind) => ({ kind, entries: entries.filter((e) => e.kind === kind) })).filter((g) => g.entries.length > 0);
}

/** "You", a person's name, or the agent's name. */
export const sourceName = (e: Pick<MemoryView, "source">, meId: string | null) => (e.source.type === "user" && e.source.id === meId ? "You" : e.source.name);

/** Evidence as short labels: the task's ref (a link that opens it) and each link ("PR #41", "commit 3f9a2c1"). */
export function evidenceBits(e: Pick<MemoryView, "taskRef" | "evidence">): { label: string; href: string; task: boolean }[] {
  const out: { label: string; href: string; task: boolean }[] = [];
  if (e.taskRef) out.push({ label: e.taskRef, href: `?task=${encodeURIComponent(e.taskRef)}`, task: true });
  for (const u of e.evidence.urls ?? []) out.push({ label: evidenceLabel(u), href: u, task: false });
  return out;
}

/** Why an entry waits for a person, in plain words. */
export function reasonLines(item: Pick<ReviewItem, "reasons" | "entry" | "similarTo">): string[] {
  const out: string[] = [];
  for (const r of item.reasons) {
    if (r === "agent_rule") out.push(`${item.entry.source.name} proposed this rule. Rules bind every agent, so a person approves them.`);
    else if (r === "needs_review") out.push(`${item.entry.source.name} saved this for review.`);
    else if (r === "expired") {
      const since = item.entry.confirmedAt ?? item.entry.createdAt;
      out.push(`Not checked since ${shortDay(since)}. ${KIND_TITLE[item.entry.kind]} are checked again after ${item.entry.kind === "gotcha" ? "90" : "60"} days.`);
    } else if (r === "duplicate") {
      const other = item.similarTo[0];
      if (other) out.push(`Looks like “${other.text}”${item.similarTo.length > 1 ? ` and ${item.similarTo.length - 1} more` : ""}.`);
    }
  }
  return out;
}

export const shortDay = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });

/** A checkpoint's fields from its note. */
export function checkpointFields(n: TaskNote): { done: string; next: string; files: string[]; blockers: string | null; decisions: string[] } {
  const d = n.data ?? {};
  return { done: d.done ?? "", next: d.next ?? "", files: d.files ?? [], blockers: d.blockers ?? null, decisions: d.decisions ?? [] };
}

/** Plain words for a refused memory or note write. */
export function memoryErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    const body = e.body as { reason?: unknown; code?: unknown } | null;
    if (body?.reason === "looks_like_secret") return "That looks like a key or token. Jade never stores secrets: say where it lives instead.";
    if (e.status === 409 && body?.code === "superseded") return "That entry was replaced by a newer one.";
    if (e.status === 409 && body?.code === "archived") return "This project is archived.";
    if (e.status === 409 && body?.code === "answer_seen") return "The agent has already read this answer, so it can't be taken back. Send a correction instead.";
    if (e.status === 400) return "Jade couldn't save that. Keep it to one idea of up to 500 characters.";
  }
  return errorText(e).replace(" Your change was put back.", "");
}

let reviewTimer: ReturnType<typeof setTimeout> | undefined;
/** Reloads the sidebar's Needs review count (coalesced: many changes at once make one request). */
export function refreshReviewCount(delay = 150): void {
  clearTimeout(reviewTimer);
  reviewTimer = setTimeout(() => {
    memoryReview()
      .then((r) => store.getState().setReviewCount(r.count))
      .catch(() => {});
  }, delay);
}

/** After a memory write lands here: views refetch now, without waiting for the feed. */
function memoryChanged() {
  store.getState().bumpMemory();
  refreshReviewCount();
}

/**
 * A memory or note write's receipt: "<lead>" with Undo. Undo asks the server to undo the group (it asks first if
 * someone changed the entry since: Keep current or Restore), then offers Redo.
 */
export function receipt(lead: string, groupId: string, after: () => void = memoryChanged): void {
  ui.getState().showToast({ lead, actions: [{ label: "Undo", run: () => void undoChange(groupId, after, "Undone") }] });
}

async function undoChange(groupId: string, after: () => void, label: "Undone" | "Redone", force = false): Promise<void> {
  try {
    const r = await undoGroup(groupId, force);
    if (!r.ok) {
      const t = ui.getState().showToast({
        lead: "Someone changed this since.",
        sticky: true,
        actions: [
          { label: "Keep current", run: () => ui.getState().hideToast(t) },
          { label: "Restore", run: () => void undoChange(groupId, after, label, true) },
        ],
      });
      return;
    }
    after();
    const next = label === "Undone" ? "Redone" : "Undone";
    ui.getState().showToast({ lead: label, actions: [{ label: label === "Undone" ? "Redo" : "Undo", run: () => void undoChange(r.groupId, after, next) }] });
  } catch (e) {
    ui.getState().showToast({ lead: memoryErrorText(e), tone: "error" });
  }
}

/** A memory write landed (outside memoryWrite): refresh the views and show its receipt. */
export function landed(lead: string, groupId: string): void {
  memoryChanged();
  receipt(lead, groupId);
}

/** Runs a memory write: on success the views refresh and the receipt shows; on failure, an error toast. */
export async function memoryWrite<T extends { groupId: string }>(run: () => Promise<T>, lead: (r: T) => string): Promise<T | null> {
  try {
    const r = await run();
    memoryChanged();
    receipt(lead(r), r.groupId);
    return r;
  } catch (e) {
    ui.getState().showToast({ lead: memoryErrorText(e), tone: "error" });
    return null;
  }
}

/** Copies text; resolves false when the browser refuses. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
