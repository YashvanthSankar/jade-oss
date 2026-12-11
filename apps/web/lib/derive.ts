import type { Project, Task } from "@jade/core";

/** The Inbox project every workspace starts with. */
export const INBOX_KEY = "INB";

/** YYYY-MM-DD in the viewer's local time. */
export function localIsoDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** "Tuesday, 8 December" */
export function longDate(d: Date): string {
  return `${WEEKDAYS[d.getDay()]}, ${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

export const isOpen = (t: Task) => t.status !== "done" && t.status !== "cancelled" && !t.deletedAt;

/** Today's rule (as in the prototype): open and due today or earlier, or in progress, or blocked. */
export const isToday = (t: Task, today: string) =>
  isOpen(t) && ((t.due !== null && t.due <= today) || t.status === "in_progress" || t.status === "blocked");

export interface NavCounts {
  today: number;
  upcoming: number;
  inbox: number;
  /** Open tasks per project id. */
  byProject: Record<string, number>;
}

export function navCounts(projects: Record<string, Project>, tasks: Record<string, Task>, today: string): NavCounts {
  const inbox = Object.values(projects).find((p) => p.key === INBOX_KEY)?.id;
  const out: NavCounts = { today: 0, upcoming: 0, inbox: 0, byProject: {} };
  for (const t of Object.values(tasks)) {
    if (!isOpen(t)) continue;
    out.byProject[t.projectId] = (out.byProject[t.projectId] ?? 0) + 1;
    if (isToday(t, today)) out.today++;
    // As in the prototype: open with a later date, even if it is also on Today (in progress, blocked).
    if (t.due !== null && t.due > today) out.upcoming++;
    if (t.projectId === inbox) out.inbox++;
  }
  return out;
}

/** The projects listed under "Projects": everything but the Inbox and archived ones, oldest first. */
export function sidebarProjects(projects: Record<string, Project>): Project[] {
  return Object.values(projects)
    .filter((p) => p.key !== INBOX_KEY && !p.archivedAt)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

export interface TodayLedger {
  dueToday: number;
  late: number;
  inProgress: number;
  doneToday: number;
  /** Today's open tasks plus those done today: the denominator of the progress track. */
  total: number;
  lateRefs: string[];
}

/**
 * The Today ledger. "Done today" counts tasks marked done whose last change was today (local time);
 * Stage 1 has no completedAt, so a later edit to a done task also counts. Good enough for a count.
 */
export function todayLedger(tasks: Record<string, Task>, now: Date): TodayLedger {
  const today = localIsoDate(now);
  const out: TodayLedger = { dueToday: 0, late: 0, inProgress: 0, doneToday: 0, total: 0, lateRefs: [] };
  let openToday = 0;
  for (const t of Object.values(tasks)) {
    if (t.deletedAt) continue;
    if (t.status === "done") {
      if (localIsoDate(new Date(t.updatedAt)) === today) out.doneToday++;
      continue;
    }
    if (!isOpen(t)) continue;
    if (t.due === today) out.dueToday++;
    if (t.due !== null && t.due < today) {
      out.late++;
      out.lateRefs.push(t.ref);
    }
    if (t.status === "in_progress") out.inProgress++;
    if (isToday(t, today)) openToday++;
  }
  out.total = openToday + out.doneToday;
  return out;
}

/**
 * Project colours as stored are the light-theme hex. The prototype's palette has a dark twin for
 * each; known colours map to their CSS variable so they follow the theme. Unknown hex is used as is.
 */
const PALETTE: Record<string, string> = {
  "#b45309": "var(--p-uns)",
  "#0f766e": "var(--p-prm)",
  "#be185d": "var(--p-me)",
  "#8a8984": "var(--p-inb)",
  "#4d7c0f": "var(--p-olv)",
  "#2f5f8a": "var(--p-stl)",
};
export const projectColor = (hex: string) => PALETTE[hex.toLowerCase()] ?? hex;

/** "Sam Rivera" → "S" */
export const initial = (name: string | null | undefined) => (name?.trim()[0] ?? "?").toUpperCase();

/* ---------- list views ---------- */

const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MO = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-12-09" → a local Date at midnight. */
export const parseIsoDate = (s: string) => {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y!, m! - 1, d!);
};
const dayDiff = (a: string, b: string) => Math.round((parseIsoDate(a).getTime() - parseIsoDate(b).getTime()) / 864e5);

/** "Wed 9 Dec" (chips, Upcoming headers, toasts). */
export function shortDate(iso: string): string {
  const d = parseIsoDate(iso);
  return `${WD[d.getDay()]} ${d.getDate()} ${MO[d.getMonth()]}`;
}

/** "8 Dec" */
export const dayMonth = (d: Date) => `${d.getDate()} ${MO[d.getMonth()]}`;

/** "09:05" in local time. */
export const hhmm = (iso: string) => {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

export type DueTone = "today" | "late" | "none" | "";
/** The due column, as in the prototype: Today, Yesterday, Tomorrow, a weekday within a week, else "11 Dec". */
export function dueInfo(due: string | null, today: string): { text: string; tone: DueTone } {
  if (!due) return { text: "—", tone: "none" };
  const n = dayDiff(due, today);
  const d = parseIsoDate(due);
  if (n === 0) return { text: "Today", tone: "today" };
  if (n === -1) return { text: "Yesterday", tone: "late" };
  if (n < 0) return { text: dayMonth(d), tone: "late" };
  if (n === 1) return { text: "Tomorrow", tone: "" };
  if (n < 7) return { text: WD[d.getDay()]!, tone: "" };
  return { text: dayMonth(d), tone: "" };
}

/** Blocked first, then by due date (undated last), then higher priority, then ref order. */
export function compareTasks(a: Task, b: Task): number {
  const blocked = Number(b.status === "blocked") - Number(a.status === "blocked");
  if (blocked) return blocked;
  const ad = a.due ?? "9999", bd = b.due ?? "9999";
  if (ad !== bd) return ad < bd ? -1 : 1;
  if (a.priority !== b.priority) return b.priority - a.priority;
  return a.createdAt.localeCompare(b.createdAt) || a.number - b.number;
}

export interface ProjectGroup {
  project: Project;
  tasks: Task[];
}

/** Groups tasks by project in sidebar order, the Inbox last; each group sorted. Empty groups are left out. */
export function groupByProject(list: Task[], projects: Record<string, Project>): ProjectGroup[] {
  const order = [...sidebarProjects(projects), ...Object.values(projects).filter((p) => p.key === INBOX_KEY)];
  const known = new Set(order.map((p) => p.id));
  // Tasks of an archived project still show, after the rest.
  for (const p of Object.values(projects)) if (!known.has(p.id)) order.push(p);
  const out: ProjectGroup[] = [];
  for (const p of order) {
    const ts = list.filter((t) => t.projectId === p.id).sort(compareTasks);
    if (ts.length) out.push({ project: p, tasks: ts });
  }
  return out;
}

/** Today's open list: the Today rule, plus anything added from quick-add this session. */
export function todayTasks(tasks: Record<string, Task>, today: string, added: ReadonlySet<string> = new Set()): Task[] {
  return Object.values(tasks).filter((t) => isToday(t, today) || (isOpen(t) && added.has(t.id)));
}

/** Done today (Ruling 30: status done and last changed today, local time), newest first. */
export function doneTodayTasks(tasks: Record<string, Task>, now: Date): Task[] {
  const today = localIsoDate(now);
  return Object.values(tasks)
    .filter((t) => t.status === "done" && !t.deletedAt && localIsoDate(new Date(t.updatedAt)) === today)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export interface DayGroup {
  due: string;
  tasks: Task[];
}

/** Upcoming: open tasks dated after today, one group per day in date order. */
export function upcomingGroups(tasks: Record<string, Task>, today: string): DayGroup[] {
  const by = new Map<string, Task[]>();
  for (const t of Object.values(tasks)) {
    if (!isOpen(t) || t.due === null || t.due <= today) continue;
    by.set(t.due, [...(by.get(t.due) ?? []), t]);
  }
  return [...by.keys()].sort().map((due) => ({ due, tasks: by.get(due)!.sort(compareTasks) }));
}

/** A project's open tasks (the Inbox is a project too). */
export const projectOpenTasks = (tasks: Record<string, Task>, projectId: string) =>
  Object.values(tasks).filter((t) => t.projectId === projectId && isOpen(t));

/** The "finding" line under a non-Today title: "2 late · 7 open · 3 with Claude." as parts. */
export function listFinding(list: Task[], today: string): { late: number; open: number; withAgents: number } {
  return {
    late: list.filter((t) => t.due !== null && t.due < today).length,
    open: list.length,
    withAgents: list.filter((t) => t.assigneeAgentKeyId !== null).length,
  };
}

/** How long a live agent marker stays after the agent's last change. */
export const AGENT_LIVE_MS = 5 * 60_000;
