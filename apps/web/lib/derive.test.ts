import { describe, expect, it } from "vitest";
import {
  compareTasks,
  doneTodayTasks,
  dueInfo,
  groupByProject,
  listFinding,
  longDate,
  navCounts,
  projectColor,
  projectOpenTasks,
  shortDate,
  sidebarProjects,
  todayLedger,
  todayTasks,
  upcomingGroups,
} from "./derive";
import { project, task } from "./test-fixtures";

const TODAY = "2026-12-08";
const inb = project({ key: "INB", name: "Inbox" });
const uns = project({ key: "UNS", name: "Unsung", color: "#b45309", createdAt: "2026-12-08T09:01:00.000Z" });
const old = project({ key: "OLD", archivedAt: "2026-12-01T00:00:00.000Z" });
const rec = <T extends { id: string }>(...xs: T[]) => Object.fromEntries(xs.map((x) => [x.id, x]));

describe("navCounts", () => {
  const tasks = rec(
    task(uns, { due: TODAY }), // today
    task(uns, { due: "2026-12-07" }), // late → today
    task(uns, { status: "in_progress" }), // today
    task(uns, { status: "blocked", due: "2026-12-20" }), // today and upcoming
    task(uns, { status: "in_progress", due: "2026-12-09" }), // today and upcoming
    task(uns, { due: "2026-12-10" }), // upcoming
    task(uns, { status: "done", due: TODAY }), // not open
    task(uns, { status: "cancelled" }), // not open
    task(inb), // inbox, no date
    task(inb, { status: "done" }),
  );
  const c = navCounts(rec(inb, uns), tasks, TODAY);

  it("counts Today by the prototype's rule", () => expect(c.today).toBe(5));
  it("counts Upcoming as open with a later date, in progress and blocked included", () => expect(c.upcoming).toBe(3));
  it("counts open Inbox tasks", () => expect(c.inbox).toBe(1));
  it("counts open tasks per project", () => expect(c.byProject).toEqual({ [uns.id]: 6, [inb.id]: 1 }));
});

describe("sidebarProjects", () => {
  it("lists live projects other than the Inbox, oldest first", () => {
    const newer = project({ key: "PRM", createdAt: "2026-12-08T09:02:00.000Z" });
    expect(sidebarProjects(rec(newer, inb, old, uns)).map((p) => p.key)).toEqual(["UNS", "PRM"]);
  });
});

describe("todayLedger", () => {
  it("counts due, late, in progress and done today", () => {
    const now = new Date(2026, 11, 8, 12);
    const doneAt = new Date(2026, 11, 8, 10).toISOString();
    const l = todayLedger(
      rec(
        task(uns, { due: TODAY, ref: "UNS-1" }),
        task(uns, { due: "2026-12-06", ref: "UNS-2" }),
        task(uns, { status: "in_progress" }),
        task(uns, { status: "done", updatedAt: doneAt }),
        task(uns, { status: "done", updatedAt: new Date(2026, 11, 1).toISOString() }),
      ),
      now,
    );
    expect(l).toMatchObject({ dueToday: 1, late: 1, inProgress: 1, doneToday: 1, total: 4, lateRefs: ["UNS-2"] });
  });
});

describe("helpers", () => {
  it("writes the long date like the prototype", () => expect(longDate(new Date(2026, 11, 8))).toBe("Tuesday, 8 December"));
  it("maps palette colours to theme variables", () => {
    expect(projectColor("#B45309")).toBe("var(--p-uns)");
    expect(projectColor("#123456")).toBe("#123456");
  });
});

describe("list views", () => {
  const prm = project({ key: "PRM", name: "Prism", createdAt: "2026-12-08T09:02:00.000Z" });
  const projects = rec(inb, uns, prm);
  const late = task(prm, { title: "late", due: "2026-12-07" });
  const dueToday = task(uns, { title: "due today", due: TODAY, priority: 3 });
  const dueToday2 = task(uns, { title: "due today, low", due: TODAY, priority: 1 });
  const blocked = task(prm, { title: "blocked", status: "blocked", due: "2026-12-10" });
  const doing = task(uns, { title: "doing", status: "in_progress" });
  const later = task(uns, { title: "later", due: "2026-12-11" });
  const later2 = task(inb, { title: "later 2", due: "2026-12-11" });
  const undated = task(inb, { title: "undated" });
  const doneNow = task(uns, { title: "done today", status: "done", updatedAt: new Date(2026, 11, 8, 10, 40).toISOString() });
  const doneEarlier = task(uns, { title: "done earlier", status: "done", updatedAt: new Date(2026, 11, 8, 7, 41).toISOString() });
  const doneYesterday = task(uns, { title: "done yesterday", status: "done", updatedAt: new Date(2026, 11, 7, 18, 0).toISOString() });
  const tasks = rec(late, dueToday, dueToday2, blocked, doing, later, later2, undated, doneNow, doneEarlier, doneYesterday);

  it("Today: due today, late, in progress or blocked, plus what quick-add added this session", () => {
    const ids = (xs: { title: string }[]) => xs.map((t) => t.title).sort();
    expect(ids(todayTasks(tasks, TODAY))).toEqual(["blocked", "doing", "due today", "due today, low", "late"]);
    expect(ids(todayTasks(tasks, TODAY, new Set([undated.id, doneNow.id])))).toContain("undated");
    expect(ids(todayTasks(tasks, TODAY, new Set([doneNow.id])))).not.toContain("done today");
  });

  it("groups by project in sidebar order with the Inbox last, blocked first then by date and priority", () => {
    const groups = groupByProject([...todayTasks(tasks, TODAY), undated], projects);
    expect(groups.map((g) => g.project.key)).toEqual(["UNS", "PRM", "INB"]);
    expect(groups[0]!.tasks.map((t) => t.title)).toEqual(["due today", "due today, low", "doing"]);
    expect(groups[1]!.tasks.map((t) => t.title)).toEqual(["blocked", "late"]);
    expect([undated, later].sort(compareTasks).map((t) => t.title)).toEqual(["later", "undated"]);
  });

  it("Done today uses updatedAt (Ruling 30), newest first", () => {
    expect(doneTodayTasks(tasks, new Date(2026, 11, 8, 12)).map((t) => t.title)).toEqual(["done today", "done earlier"]);
  });

  it("Upcoming groups open dated tasks after today by day", () => {
    const g = upcomingGroups(tasks, TODAY);
    expect(g.map((x) => x.due)).toEqual(["2026-12-10", "2026-12-11"]);
    expect(g[1]!.tasks.map((t) => t.title).sort()).toEqual(["later", "later 2"]);
  });

  it("a project's open tasks and its finding line", () => {
    const open = projectOpenTasks(tasks, uns.id);
    expect(open.map((t) => t.title).sort()).toEqual(["doing", "due today", "due today, low", "later"]);
    const withAgent = task(prm, { assigneeAgentKeyId: "k1", due: "2026-12-01" });
    expect(listFinding([...projectOpenTasks(tasks, prm.id), withAgent], TODAY)).toEqual({ late: 2, open: 3, withAgents: 1 });
  });

  it("due column words and colours, as in the prototype", () => {
    expect(dueInfo(null, TODAY)).toEqual({ text: "—", tone: "none" });
    expect(dueInfo(TODAY, TODAY)).toEqual({ text: "Today", tone: "today" });
    expect(dueInfo("2026-12-07", TODAY)).toEqual({ text: "Yesterday", tone: "late" });
    expect(dueInfo("2026-12-01", TODAY)).toEqual({ text: "1 Dec", tone: "late" });
    expect(dueInfo("2026-12-09", TODAY)).toEqual({ text: "Tomorrow", tone: "" });
    expect(dueInfo("2026-12-11", TODAY)).toEqual({ text: "Fri", tone: "" });
    expect(dueInfo("2026-12-21", TODAY)).toEqual({ text: "21 Dec", tone: "" });
    expect(shortDate("2026-12-11")).toBe("Fri 11 Dec");
  });
});
