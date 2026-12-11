import { accessLabel } from "./agents";
import type { KeyFieldChange, TrashData } from "./api";

/**
 * The Trash and a key's History (Task 28), as words: how long a deleted task has left, what the Trash holds, and each
 * edit of an agent key in plain English. Pure, so the wording is tested without a browser.
 */

const DAY = 24 * 3600 * 1000;

/** Whole days until a task deleted at `deletedAt` is emptied from the Trash (at least 0). */
export function daysLeft(deletedAt: string, now: number, days = 30): number {
  const end = Date.parse(deletedAt) + days * DAY;
  return Math.max(0, Math.ceil((end - now) / DAY));
}

export const leftLabel = (n: number) => (n <= 0 ? "Goes today" : n === 1 ? "1 day left" : `${n} days left`);

/** "Today", "Yesterday", "3 days ago". */
export function dayAgo(at: string, now: number): string {
  const startOf = (t: number) => {
    const d = new Date(t);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  };
  const n = Math.round((startOf(now) - startOf(Date.parse(at))) / DAY);
  if (n <= 0) return "today";
  if (n === 1) return "yesterday";
  return `${n} days ago`;
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The Trash's one-line finding. */
export function trashFinding(t: Pick<TrashData, "tasks" | "projects" | "memory">): string {
  const parts = [
    t.tasks.length && count(t.tasks.length, "task", "tasks"),
    t.projects.length && count(t.projects.length, "project", "projects"),
    t.memory.length && count(t.memory.length, "memory entry", "memory entries"),
  ].filter(Boolean);
  return parts.length ? `${parts.join(" · ")}.` : "Nothing deleted or archived in the last 30 days.";
}

const list = (xs: string[]) => (xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
const hidden = (n: number) => count(n, "project you can't see", "projects you can't see");

/**
 * One edit of a key, as lines: "Renamed from “a” to “b”", "Added LUM", "Access: read and write → read only". A list
 * dropped because the key became one for all projects isn't spelled out (the all-projects line says it).
 */
export function keyEditLines(changes: KeyFieldChange[]): string[] {
  const out: string[] = [];
  const toAll = changes.some((c) => c.field === "allProjects" && c.after);
  const fromAll = changes.some((c) => c.field === "allProjects" && !c.after);
  for (const c of changes) {
    if (c.field === "name") out.push(`Renamed from “${c.before}” to “${c.after}”`);
    else if (c.field === "allProjects") out.push(c.after ? "Now reaches all projects, including new ones" : "No longer reaches all projects");
    else if (c.field === "scopes") out.push(`Access: ${accessLabel(c.before).toLowerCase()} → ${accessLabel(c.after).toLowerCase()}`);
    else if (c.field === "projects") {
      if (toAll) continue;
      if (fromAll) {
        const names = [...c.after, ...(c.hiddenAfter ? [hidden(c.hiddenAfter)] : [])];
        out.push(`Now reaches only ${list(names)}`);
        continue;
      }
      const added = c.after.filter((k) => !c.before.includes(k));
      const removed = c.before.filter((k) => !c.after.includes(k));
      if (added.length) out.push(`Added ${list(added)}`);
      if (removed.length) out.push(`Removed ${list(removed)}`);
      const dh = c.hiddenAfter - c.hiddenBefore;
      if (dh > 0) out.push(`Added ${hidden(dh)}`);
      if (dh < 0) out.push(`Removed ${hidden(-dh)}`);
      if (!added.length && !removed.length && !dh) out.push("Projects reordered");
    }
  }
  return out;
}
