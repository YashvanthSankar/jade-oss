import { describe, expect, it } from "vitest";
import { between, boardColumns, compareOrder, MIN_GAP, planDrop } from "./board";
import type { Task } from "@jade/core";
import { project, task } from "./test-fixtures";

const uns = project({ key: "UNS" });
const prm = project({ key: "PRM" });
const NOW = new Date("2026-12-08T10:00:00.000Z");

describe("between (the midpoint rule)", () => {
  it("takes the midpoint of two neighbours", () => {
    expect(between(1, 2)).toBe(1.5);
    expect(between(-3, 5)).toBe(1);
  });
  it("goes one past the neighbour at either end", () => {
    expect(between(undefined, 4)).toBe(3);
    expect(between(7, undefined)).toBe(8);
  });
  it("keeps the current value with no neighbours", () => {
    expect(between(undefined, undefined)).toBeUndefined();
  });
  it("asks for a renumber when the gap is below 1e-6", () => {
    expect(between(1, 1 + MIN_GAP / 2)).toBeNull();
    expect(between(0, 0)).toBeNull();
    expect(between(1, 1 + MIN_GAP * 2)).toBeCloseTo(1 + MIN_GAP);
  });
  it("asks for a renumber when the midpoint would round onto a neighbour", () => {
    expect(between(1e300, 1e300 * (1 + Number.EPSILON))).toBeNull();
  });
});

describe("planDrop (drop → op)", () => {
  const a = task(uns, { status: "in_progress", sortOrder: 1 });
  const b = task(uns, { status: "in_progress", sortOrder: 2 });
  const card = task(uns, { status: "todo", sortOrder: 9 });

  it("a drop into another column is ONE task.move op with status and sortOrder", () => {
    const p = planDrop(card, "in_progress", [a, b], 1)!;
    expect(p.ops).toEqual([{ op: "task.move", id: card.id, status: "in_progress", sortOrder: 1.5 }]);
    expect(p.entries).toEqual([{ id: card.id, before: { status: "todo", sortOrder: 9 }, after: { status: "in_progress", sortOrder: 1.5 } }]);
    expect(p.renumbered).toBe(false);
  });

  it("at the top or the bottom takes one past the end card", () => {
    expect(planDrop(card, "in_progress", [a, b], 0)!.ops[0]!.sortOrder).toBe(0);
    expect(planDrop(card, "in_progress", [a, b], 2)!.ops[0]!.sortOrder).toBe(3);
  });

  it("into an empty column keeps its sortOrder and changes the status", () => {
    expect(planDrop(card, "blocked", [], 0)!.ops).toEqual([{ op: "task.move", id: card.id, status: "blocked", sortOrder: 9 }]);
  });

  it("into Done changes the status only (Done is newest first)", () => {
    const p = planDrop(card, "done", [task(uns, { status: "done", sortOrder: 0 })], 0)!;
    expect(p.ops).toEqual([{ op: "task.move", id: card.id, status: "done", sortOrder: 9 }]);
  });

  it("dropped back where it was does nothing", () => {
    expect(planDrop(a, "in_progress", [a, b], 0)).toBeNull();
    expect(planDrop(b, "in_progress", [a], 1)).toBeNull();
    expect(planDrop(card, "done", [], 0)).not.toBeNull();
    const done = task(uns, { status: "done" });
    expect(planDrop(done, "done", [], 0)).toBeNull();
  });

  it("reorders within a column", () => {
    const c = task(uns, { status: "in_progress", sortOrder: 3 });
    const p = planDrop(c, "in_progress", [a, b], 0)!;
    expect(p.ops).toEqual([{ op: "task.move", id: c.id, status: "in_progress", sortOrder: 0 }]);
  });

  it("renumbers the whole column in one batch when the gap is too small", () => {
    // Every new task starts at sortOrder 0, so the first drop between two cards renumbers.
    const x = task(uns, { status: "todo", sortOrder: 0, createdAt: "2026-12-08T09:00:00.000Z" });
    const y = task(uns, { status: "todo", sortOrder: 0, createdAt: "2026-12-08T09:01:00.000Z" });
    const z = task(uns, { status: "todo", sortOrder: 0, createdAt: "2026-12-08T09:02:00.000Z" });
    const moving = task(uns, { status: "blocked", sortOrder: 4 });
    const p = planDrop(moving, "todo", [x, y, z], 1)!;
    expect(p.renumbered).toBe(true);
    expect(p.ops).toEqual([
      { op: "task.move", id: moving.id, status: "todo", sortOrder: 2 },
      { op: "task.move", id: x.id, sortOrder: 1 },
      { op: "task.move", id: y.id, sortOrder: 3 },
      { op: "task.move", id: z.id, sortOrder: 4 },
    ]);
    expect(p.entries[1]).toEqual({ id: x.id, before: { sortOrder: 0 }, after: { sortOrder: 1 } });
  });

  it("leaves cards that already have their renumbered value out of the batch", () => {
    const x = task(uns, { status: "todo", sortOrder: 1 });
    const y = task(uns, { status: "todo", sortOrder: 1 + MIN_GAP / 4 });
    const moving = task(uns, { status: "blocked", sortOrder: 0 });
    const p = planDrop(moving, "todo", [x, y], 1)!;
    expect(p.ops.map((o) => o.id)).toEqual([moving.id, y.id]);
    expect(p.ops[1]!.sortOrder).toBe(3);
  });

  it("orders Backlog among backlog cards only (cancelled sit at its foot)", () => {
    const bl = task(uns, { status: "backlog", sortOrder: 5 });
    const cx = task(uns, { status: "cancelled", sortOrder: -100 });
    const p = planDrop(card, "backlog", [bl, cx], 2)!;
    expect(p.ops[0]).toEqual({ op: "task.move", id: card.id, status: "backlog", sortOrder: 6 });
  });
});

describe("planDrop on the Today Board (hidden cards)", () => {
  const at = (m: number) => `2026-12-08T08:${String(m).padStart(2, "0")}:00.000Z`;
  /** Applies a plan's entries to a task list, as the server would. */
  const apply = (list: Task[], p: NonNullable<ReturnType<typeof planDrop>>) =>
    list.map((t) => {
      const e = p.entries.find((x) => x.id === t.id);
      return e ? { ...t, ...e.after } : t;
    });
  const projectOrder = (list: Task[], projectId: string, status: Task["status"]) =>
    list
      .filter((t) => t.projectId === projectId && t.status === status)
      .sort(compareOrder)
      .map((t) => t.title);

  it("renumbers every same-status task of the affected projects, keeping hidden cards' order", () => {
    // UNS has three To do cards; only A and C are on Today (due today), B is hidden (due later).
    const a = task(uns, { title: "A", status: "todo", sortOrder: 0, createdAt: at(1), due: "2026-12-08" });
    const b = task(uns, { title: "B", status: "todo", sortOrder: 0, createdAt: at(2), due: "2026-12-20" });
    const c = task(uns, { title: "C", status: "todo", sortOrder: 0, createdAt: at(3), due: "2026-12-08" });
    const p1 = task(prm, { title: "P1", status: "todo", sortOrder: 0, createdAt: at(4), due: "2026-12-08" });
    const p2 = task(prm, { title: "P2", status: "todo", sortOrder: 0, createdAt: at(5), due: "2026-12-30" });
    const moving = task(uns, { title: "M", status: "blocked", sortOrder: 0, createdAt: at(6), due: "2026-12-08" });
    const all = [a, b, c, p1, p2, moving];
    // The visible Today column: A, C, P1. Drop M between A and C.
    const plan = planDrop(moving, "todo", [a, c, p1], 1, { universe: all })!;
    expect(plan.renumbered).toBe(true);
    expect(new Set(plan.ops.map((o) => o.id)).size).toBe(plan.ops.length);
    const after = apply(all, plan);
    // Untouched cards keep their project-scope order (B stays between A and C).
    expect(projectOrder(after, uns.id, "todo").filter((t) => t !== "M")).toEqual(["A", "B", "C"]);
    expect(projectOrder(after, prm.id, "todo")).toEqual(["P1", "P2"]);
    // M lands right after its visible neighbour A.
    expect(projectOrder(after, uns.id, "todo")).toEqual(["A", "M", "B", "C"]);
    // And the visible Today order is what the user dropped.
    expect([a, c, p1, moving].map((t) => after.find((x) => x.id === t.id)!).sort(compareOrder).map((t) => t.title)).toEqual(["A", "M", "C", "P1"]);
  });

  it("at the top of a column it goes before its visible next neighbour", () => {
    const h = task(uns, { title: "H", status: "todo", sortOrder: 0, createdAt: at(1) });
    const a = task(uns, { title: "A", status: "todo", sortOrder: 0, createdAt: at(2) });
    const c = task(uns, { title: "C", status: "todo", sortOrder: 0, createdAt: at(3) });
    const m = task(uns, { title: "M", status: "blocked", sortOrder: 5 });
    // Visible: A, C (H hidden). Drop M between A and C: renumber; H, A stay first.
    const after = apply([h, a, c, m], planDrop(m, "todo", [a, c], 1, { universe: [h, a, c, m] })!);
    expect(projectOrder(after, uns.id, "todo")).toEqual(["H", "A", "M", "C"]);
  });
});

describe("planDrop never passes the API's 200-op cap", () => {
  const at = (m: number) => new Date(Date.UTC(2026, 11, 8, 0, 0, m)).toISOString();
  const apply = (list: Task[], p: NonNullable<ReturnType<typeof planDrop>>) =>
    list.map((t) => {
      const e = p.entries.find((x) => x.id === t.id);
      return e ? { ...t, ...e.after } : t;
    });
  const sorted = (list: Task[], ids: string[]) =>
    list
      .filter((t) => ids.includes(t.id))
      .sort(compareOrder)
      .map((t) => t.id);
  const many = (n: number, p = uns, from = 0) => Array.from({ length: n }, (_, i) => task(p, { title: `T${from + i}`, status: "todo", sortOrder: 0, createdAt: at(from + i) }));

  it("250 tied cards on a project Board: ≤200 ops, and the dropped order holds", () => {
    const col = many(250);
    const moving = task(uns, { title: "M", status: "blocked", sortOrder: 3, createdAt: at(999) });
    const plan = planDrop(moving, "todo", col, 125, { universe: [...col, moving] })!;
    expect(plan.ops.length).toBeLessThanOrEqual(200);
    expect(plan.ops[0]).toMatchObject({ id: moving.id, status: "todo" });
    const after = apply([...col, moving], plan);
    const intended = [...col.slice(0, 125), moving, ...col.slice(125)].map((t) => t.id);
    expect(sorted(after, intended)).toEqual(intended);
  });

  it("250 tied cards behind a Today column of three: ≤200 ops, and the visible order holds", () => {
    const all = many(250);
    const visible = [all[10]!, all[100]!, all[200]!];
    const moving = task(uns, { title: "M", status: "blocked", sortOrder: 3, createdAt: at(999) });
    const plan = planDrop(moving, "todo", visible, 2, { universe: [...all, moving] })!;
    expect(plan.ops.length).toBeLessThanOrEqual(200);
    const after = apply([...all, moving], plan);
    const intended = [visible[0]!, visible[1]!, moving, visible[2]!].map((t) => t.id);
    expect(sorted(after, intended)).toEqual(intended);
  });

  it("when every project together is too many, renumbers only the card's own project (hidden order kept there)", () => {
    const own = many(20, uns);
    // A PRM card on screen pulls PRM's 230 cards into the wide renumber (251 ops); PRM sits above UNS.
    const big = many(230, prm, 100).map((t) => ({ ...t, sortOrder: 1000 }));
    const moving = task(uns, { title: "M", status: "blocked", sortOrder: 3, createdAt: at(999) });
    const visible = [own[2]!, own[3]!, big[0]!];
    const plan = planDrop(moving, "todo", visible, 1, { universe: [...own, ...big, moving] })!;
    expect(plan.ops.length).toBeLessThanOrEqual(200);
    expect(plan.ops.every((o) => o.id === moving.id || own.some((t) => t.id === o.id))).toBe(true);
    const after = apply([...own, ...big, moving], plan);
    const ownIds = own.map((t) => t.id);
    // Untouched UNS cards keep their order; M sits right after its visible neighbour.
    const ownOrder = sorted(after, [...ownIds, moving.id]);
    expect(ownOrder.filter((id) => id !== moving.id)).toEqual(ownIds);
    expect(ownOrder.indexOf(moving.id)).toBe(ownOrder.indexOf(own[2]!.id) + 1);
    const intended = [own[2]!.id, moving.id, own[3]!.id, big[0]!.id];
    expect(sorted(after, intended)).toEqual(intended);
  });

  it("falls back to the visible cards when the own-project renumber would break the visible order", () => {
    const own = many(20, uns);
    const big = many(230, prm, 100);
    const moving = task(uns, { title: "M", status: "blocked", sortOrder: 3, createdAt: at(999) });
    // Visible: a PRM card, then a UNS card. Dropping M between them can't be done by renumbering UNS alone
    // (UNS cards go to 1…n, after every PRM card at 0).
    const visible = [big[0]!, own[0]!];
    const plan = planDrop(moving, "todo", visible, 1, { universe: [...own, ...big, moving] })!;
    expect(plan.ops.length).toBeLessThanOrEqual(200);
    const after = apply([...own, ...big, moving], plan);
    const intended = [big[0]!.id, moving.id, own[0]!.id];
    expect(sorted(after, intended)).toEqual(intended);
  });
});

describe("planDrop in place", () => {
  it("a cancelled card dropped where it was under Backlog changes nothing", () => {
    const bl = task(uns, { status: "backlog", sortOrder: 1 });
    const cx = task(uns, { status: "cancelled" });
    expect(planDrop(cx, "backlog", [bl], 1, { sameSpot: true })).toBeNull();
    // Moved up among the backlog cards, it becomes backlog there.
    expect(planDrop(cx, "backlog", [bl], 0)!.ops[0]).toMatchObject({ status: "backlog", sortOrder: 0 });
  });
});

describe("boardColumns", () => {
  const today = "2026-12-08";
  it("Today scope: today's open work, plus what was finished or cancelled today", () => {
    const due = task(uns, { due: today, status: "todo" });
    const later = task(uns, { due: "2026-12-20", status: "todo" });
    const wip = task(uns, { status: "in_progress" });
    const doneNow = task(uns, { status: "done", updatedAt: "2026-12-08T09:30:00.000Z" });
    const doneOld = task(uns, { status: "done", updatedAt: "2026-12-01T09:30:00.000Z" });
    const cxNow = task(uns, { status: "cancelled", updatedAt: "2026-12-08T09:30:00.000Z" });
    const added = task(uns, { status: "todo" });
    const c = boardColumns([due, later, wip, doneNow, doneOld, cxNow, added], "today", NOW, new Set([added.id]));
    expect(c.todo.map((t) => t.id).sort()).toEqual([due.id, added.id].sort());
    expect(c.in_progress).toEqual([wip]);
    expect(c.done).toEqual([doneNow]);
    expect(c.backlog).toEqual([cxNow]);
  });

  it("Project scope: everything; open columns by sortOrder, Done newest first, cancelled after backlog", () => {
    const t2 = task(uns, { sortOrder: 2 });
    const t1 = task(uns, { sortOrder: 1 });
    const d1 = task(uns, { status: "done", updatedAt: "2026-12-01T00:00:00.000Z" });
    const d2 = task(uns, { status: "done", updatedAt: "2026-12-05T00:00:00.000Z" });
    const cx = task(uns, { status: "cancelled", sortOrder: -5 });
    const bl = task(uns, { status: "backlog", sortOrder: 3 });
    const c = boardColumns([t2, t1, d1, d2, cx, bl], "project", NOW);
    expect(c.todo).toEqual([t1, t2]);
    expect(c.done).toEqual([d2, d1]);
    expect(c.backlog).toEqual([bl, cx]);
  });
});
