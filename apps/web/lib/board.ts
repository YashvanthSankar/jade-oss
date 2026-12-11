import type { Op, Status, Task } from "@jade/core";
import { isToday, localIsoDate } from "./derive";

/**
 * The Board (Ruling 32): To do, In progress, Blocked and Done, as in the prototype; Backlog (with
 * cancelled tasks at its foot) is a fifth column behind a "Backlog · N" toggle.
 */
export type ColumnId = "backlog" | "todo" | "in_progress" | "blocked" | "done";
export const MAIN_COLUMNS: ColumnId[] = ["todo", "in_progress", "blocked", "done"];
export const ALL_COLUMNS: ColumnId[] = ["backlog", ...MAIN_COLUMNS];

/** How many done (or cancelled) cards a column shows before "Show all". */
export const DONE_CAP = 20;

/** Below this gap between two neighbours, a drop renumbers the column instead of taking the midpoint. */
export const MIN_GAP = 1e-6;

export const columnOf = (status: Status): ColumnId => (status === "cancelled" ? "backlog" : status);

/** The status a card gets when dropped in a column. */
export const statusOf = (col: ColumnId): Status => col;

/** Columns whose order is the user's (by sortOrder). Done is newest first, so it can't be reordered. */
export const isOrdered = (col: ColumnId) => col !== "done";

/** sortOrder ascending, then the server's own tie-breaks (createdAt, id). */
export function compareOrder(a: Task, b: Task): number {
  return a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
}

const newestFirst = (a: Task, b: Task) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id);

export type BoardScope = "today" | "project";

export type Columns = Record<ColumnId, Task[]>;

/**
 * Splits `tasks` into columns. Today scope: Today's open tasks (plus `added`), and what was finished or
 * cancelled today. Project scope: everything given (the caller passes one project's tasks).
 */
export function boardColumns(tasks: Task[], scope: BoardScope, now: Date, added: ReadonlySet<string> = new Set()): Columns {
  const today = localIsoDate(now);
  const out: Columns = { backlog: [], todo: [], in_progress: [], blocked: [], done: [] };
  const cancelled: Task[] = [];
  for (const t of tasks) {
    if (t.deletedAt) continue;
    const closed = t.status === "done" || t.status === "cancelled";
    if (scope === "today") {
      const keep = closed ? localIsoDate(new Date(t.updatedAt)) === today : isToday(t, today) || added.has(t.id);
      if (!keep) continue;
    }
    if (t.status === "cancelled") cancelled.push(t);
    else out[columnOf(t.status)].push(t);
  }
  for (const c of ["backlog", "todo", "in_progress", "blocked"] as const) out[c].sort(compareOrder);
  out.done.sort(newestFirst);
  out.backlog.push(...cancelled.sort(newestFirst));
  return out;
}

/** A field change to one task, with its value before (for Undo). */
export interface DropEntry {
  id: string;
  before: Partial<Task>;
  after: Partial<Task>;
}

export interface DropPlan {
  /** The dragged task. */
  id: string;
  from: Status;
  to: Status;
  /** The dragged task's change first, then any renumbered neighbours. */
  entries: DropEntry[];
  /** One op per entry, in the same order (ids as given: the caller swaps in server ids). */
  ops: Extract<Op, { op: "task.move" }>[];
  renumbered: boolean;
}

/**
 * The midpoint rule: a card dropped between `prev` and `next` takes the midpoint of their sortOrders;
 * at an end it takes one past the neighbour. Returns null when the gap is too small to split (the
 * column must be renumbered), or undefined when there are no neighbours (keep the current value).
 */
export function between(prev: number | undefined, next: number | undefined): number | null | undefined {
  if (prev === undefined && next === undefined) return undefined;
  if (prev === undefined) return next! - 1;
  if (next === undefined) return prev + 1;
  if (!(next - prev >= MIN_GAP)) return null;
  const mid = prev + (next - prev) / 2;
  // At very large magnitudes the midpoint can round onto a neighbour.
  return mid > prev && mid < next ? mid : null;
}

/**
 * What a drop changes. `column` is the target column's tasks in order, without the dragged card;
 * `index` is where the card lands in it. Returns null when nothing would change.
 *
 * Done keeps no order (newest first), so a drop there changes the status only. Elsewhere the card
 * takes the midpoint of its neighbours; when they are too close, the column is renumbered 1, 2, 3…
 * in the same batch (one group, so one Undo puts all of it back).
 *
 * `universe` is every task the renumber may touch (the store's tasks). The Today Board shows only
 * some cards of each project, so a renumber covers every task of the target status in the projects
 * involved, keeping their current order and slotting the card next to its visible neighbour; a
 * project's own Board then keeps the order of the cards the user didn't move.
 * `sameSpot` says the card was dropped where it already was (in the same column).
 */
export function planDrop(task: Task, toCol: ColumnId, column: Task[], index: number, opts: { universe?: Task[]; sameSpot?: boolean } = {}): DropPlan | null {
  if (opts.sameSpot && columnOf(task.status) === toCol) return null;
  const to = statusOf(toCol);
  const from = task.status;
  // Only cards of the column's own status take part in ordering (cancelled ones sit under Backlog's).
  const peers = column.filter((t) => t.id !== task.id && t.status === to);
  const at = Math.max(0, Math.min(index, peers.length));
  const plan = (entries: DropEntry[], renumbered: boolean): DropPlan => ({
    id: task.id,
    from,
    to,
    entries,
    renumbered,
    ops: entries.map((e) => ({ op: "task.move" as const, id: e.id, ...(e.after.status !== undefined ? { status: e.after.status } : {}), sortOrder: e.after.sortOrder! })),
  });
  const head = (sortOrder: number): DropEntry => ({
    id: task.id,
    before: { status: from, sortOrder: task.sortOrder },
    after: { status: to, sortOrder },
  });

  if (!isOrdered(toCol)) {
    if (from === to) return null;
    return plan([head(task.sortOrder)], false);
  }

  // Dropped back where it was: nothing to do.
  if (from === to && [...peers, task].sort(compareOrder).indexOf(task) === at) return null;

  const sortOrder = between(peers[at - 1]?.sortOrder, peers[at]?.sortOrder);
  if (sortOrder === undefined) return from === to ? null : plan([head(task.sortOrder)], false);
  if (sortOrder !== null) return plan([head(sortOrder)], false);

  // Too close to split: renumber, the dropped card included, as one batch. Widest first (every task of
  // the status in the projects involved, so hidden cards keep their order), narrower when that would
  // pass the API's cap of 200 ops in one request.
  const intended = [...peers.slice(0, at), task, ...peers.slice(at)];
  const fits = (entries: DropEntry[] | null): entries is DropEntry[] => !!entries && entries.length <= MAX_RENUMBER;
  const wide = opts.universe ? renumberAll(task, to, peers, at, opts.universe, () => true) : renumberList(task, to, intended);
  if (fits(wide)) return plan(wide, true);
  if (opts.universe) {
    const own = renumberAll(task, to, peers, at, opts.universe, (t) => t.projectId === task.projectId);
    if (fits(own) && keepsOrder(intended, own)) return plan(own, true);
  }
  const local = renumberWindow(task, to, peers, at);
  return fits(local) ? plan(local, true) : null;
}

/** The API takes at most 200 ops per request. */
export const MAX_RENUMBER = 199;

/** Entries giving `order` the values 1…n (the dragged card first; unchanged cards left out). */
function renumberList(task: Task, to: Status, order: Task[]): DropEntry[] {
  const entries: DropEntry[] = [];
  order.forEach((t, i) => {
    if (t.id === task.id) entries.unshift({ id: t.id, before: { status: t.status, sortOrder: t.sortOrder }, after: { status: to, sortOrder: i + 1 } });
    else if (t.sortOrder !== i + 1) entries.push({ id: t.id, before: { sortOrder: t.sortOrder }, after: { sortOrder: i + 1 } });
  });
  return entries;
}

/**
 * Renumbers every task of the target status in the projects involved that pass `keep`, in their current
 * order, with the card placed next to its visible neighbour.
 */
function renumberAll(task: Task, to: Status, peers: Task[], at: number, universe: Task[], keep: (t: Task) => boolean): DropEntry[] {
  const projects = new Set([task.projectId, ...peers.map((t) => t.projectId)]);
  const seen = new Set<string>();
  const others = [...universe, ...peers]
    .filter((t) => t.id !== task.id && t.status === to && !t.deletedAt && projects.has(t.projectId) && keep(t) && !seen.has(t.id) && seen.add(t.id))
    .sort(compareOrder);
  // The nearest visible neighbour that is in the list (own-project mode may leave some out).
  let pos = others.length;
  const prev = peers.slice(0, at).reverse().find((t) => others.some((o) => o.id === t.id));
  const next = peers.slice(at).find((t) => others.some((o) => o.id === t.id));
  if (prev) pos = others.findIndex((t) => t.id === prev.id) + 1;
  else if (next) pos = others.findIndex((t) => t.id === next.id);
  return renumberList(task, to, [...others.slice(0, pos), task, ...others.slice(pos)]);
}

/** True if, after `entries`, the visible cards sort in the order the user dropped them. */
function keepsOrder(intended: Task[], entries: DropEntry[]): boolean {
  const next = new Map(entries.map((e) => [e.id, e.after.sortOrder!]));
  const after = intended.map((t) => ({ ...t, sortOrder: next.get(t.id) ?? t.sortOrder }));
  return [...after].sort(compareOrder).every((t, i) => t.id === intended[i]!.id);
}

/**
 * The narrowest renumber: grows a window of visible cards around the drop until the values just outside
 * it leave room for every card in it (an open end always does), and spreads the window's cards evenly.
 * Only the visible order is kept; hidden cards may interleave differently.
 */
function renumberWindow(task: Task, to: Status, peers: Task[], at: number): DropEntry[] | null {
  const order = [...peers.slice(0, at), task, ...peers.slice(at)];
  let i = at; // window = order[i..j], always containing the card at index `at`
  let j = at;
  const room = () => {
    const lo = i > 0 ? order[i - 1]!.sortOrder : -Infinity;
    const hi = j < order.length - 1 ? order[j + 1]!.sortOrder : Infinity;
    const k = j - i + 1;
    return !Number.isFinite(lo) || !Number.isFinite(hi) || (hi - lo) / (k + 1) >= MIN_GAP;
  };
  while (!room() && j - i + 1 <= MAX_RENUMBER) {
    // Grow toward the nearer end first: it reaches an open end soonest.
    if (i > 0 && (i <= order.length - 1 - j || j === order.length - 1)) i--;
    else j++;
  }
  if (!room() || j - i + 1 > MAX_RENUMBER) return null;
  const lo = i > 0 ? order[i - 1]!.sortOrder : -Infinity;
  const hi = j < order.length - 1 ? order[j + 1]!.sortOrder : Infinity;
  const k = j - i + 1;
  const value = (m: number) => (Number.isFinite(lo) && Number.isFinite(hi) ? lo + ((hi - lo) * m) / (k + 1) : Number.isFinite(lo) ? lo + m : Number.isFinite(hi) ? hi - (k + 1 - m) : m);
  const entries: DropEntry[] = [];
  for (let m = 1; m <= k; m++) {
    const t = order[i + m - 1]!;
    const v = value(m);
    if (t.id === task.id) entries.unshift({ id: t.id, before: { status: t.status, sortOrder: t.sortOrder }, after: { status: to, sortOrder: v } });
    else if (t.sortOrder !== v) entries.push({ id: t.id, before: { sortOrder: t.sortOrder }, after: { sortOrder: v } });
  }
  return entries;
}
