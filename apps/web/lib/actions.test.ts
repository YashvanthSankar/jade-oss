import type { Op, Task } from "@jade/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStore } from "zustand/vanilla";
import { createActions, type ActionDeps } from "./actions";
import { planDrop } from "./board";
import { ApiError, type Bootstrap, type OpsResult, type UndoResult } from "./api";
import { createJadeStore } from "./store";
import { project, task } from "./test-fixtures";
import { ui as realUi, type UiState } from "./ui";

const inb = project({ key: "INB", name: "Inbox" });
const uns = project({ key: "UNS", name: "Unsung" });
const prm = project({ key: "PRM", name: "Prism" });
const NOW = new Date("2026-12-08T10:00:00.000Z"); // after the fixtures' 09:00Z, and 8 Dec in any usual time zone
const TODAY = "2026-12-08";

function boot(tasks: Task[]): Bootstrap {
  return { me: { id: "u", name: "Robin", email: null }, workspace: { id: "w", name: "W" }, role: "owner", projects: [inb, uns, prm], tasks, lastActivityId: 1 };
}

/** A deferred promise, to hold a response in flight. */
function deferred<T>() {
  let resolve!: (v: T) => void, reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
}

function setup(tasks: Task[]) {
  const store = createJadeStore({ fetchProjectTasks: async () => [] });
  store.getState().load(boot(tasks));
  // A fresh UI store per test, with the real behaviour.
  const ui = createStore<UiState>()(() => ({ ...realUi.getState(), drawerId: null, added: {}, arrived: {}, ticking: {}, toast: null }));
  ui.setState({
    showToast: (t) => {
      const id = Math.random();
      ui.setState({ toast: { ...t, id } });
      return id;
    },
    hideToast: () => ui.setState({ toast: null }),
    tick: (t) => ui.setState((s) => ({ ticking: { ...s.ticking, [t.id]: { task: t, phase: "filled" } } })),
    untick: (id) => ui.setState((s) => ({ ticking: Object.fromEntries(Object.entries(s.ticking).filter(([k]) => k !== id)) })),
    markAdded: (id) => ui.setState((s) => ({ added: { ...s.added, [id]: true } })),
  });
  const ops: Op[][] = [];
  const pending: ReturnType<typeof deferred<OpsResult>>[] = [];
  const undos: { groupId: string; force: boolean | undefined }[] = [];
  const undoReplies: UndoResult[] = [];
  const clock = { t: NOW };
  /** What GET /v1/tasks/:id answers, when it differs from the store's base. */
  const server: Record<string, Task> = {};
  const deps: ActionDeps = {
    store,
    ui,
    applyOps: (o) => {
      ops.push(o);
      const d = deferred<OpsResult>();
      pending.push(d);
      return d.promise;
    },
    undoGroup: async (groupId, force) => {
      undos.push({ groupId, force });
      return undoReplies.shift() ?? { ok: true, groupId: "g-undo" };
    },
    getTask: async (id) => ({ task: server[id] ?? store.getState().base[id]! }),
    now: () => clock.t,
  };
  return { store, ui, ops, pending, undos, undoReplies, server, clock, actions: createActions(deps) };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("actions", () => {
  beforeEach(() => vi.useRealTimers());
  afterEach(() => vi.useRealTimers());

  it("ticking shows done at once, then the toast says how many are left today, with Undo", async () => {
    const a = task(uns, { title: "Upload", due: TODAY });
    const b = task(uns, { title: "Reply", due: TODAY });
    const { store, ui, ops, pending, actions } = setup([a, b]);
    actions.complete(a.id, { onToday: true });
    expect(store.getState().tasks[a.id]?.status).toBe("done");
    expect(ui.getState().ticking[a.id]?.task.status).toBe("todo");
    expect(ui.getState().toast).toMatchObject({ lead: "Completed", ref: a.ref, tail: " · 1 left today" });
    expect(ops).toEqual([[{ op: "task.update", id: a.id, patch: { status: "done" } }]]);
    pending[0]!.resolve({ groupId: "g1", results: [{ ...a, status: "done", updatedAt: NOW.toISOString() }] });
    await flush();
    expect(store.getState().overlays).toEqual({});
    expect(store.getState().tasks[a.id]?.status).toBe("done");
  });

  it("a failed write rolls back and says so", async () => {
    const a = task(uns, { title: "Upload", due: TODAY });
    const { store, ui, pending, actions } = setup([a]);
    const g = actions.update(a.id, { title: "Renamed" });
    expect(store.getState().tasks[a.id]?.title).toBe("Renamed");
    pending[0]!.reject(new ApiError(0, "network"));
    expect(await g).toBeNull();
    expect(store.getState().tasks[a.id]).toEqual(a);
    expect(ui.getState().toast).toMatchObject({ tone: "error", lead: "Couldn't reach Jade. Your change was put back." });
  });

  it("Undo puts the task back at once and asks the server to undo the group", async () => {
    const a = task(uns, { title: "Upload", due: TODAY });
    const { store, ui, undos, pending, server, actions } = setup([a]);
    actions.complete(a.id, { onToday: true });
    pending[0]!.resolve({ groupId: "g1", results: [{ ...a, status: "done", updatedAt: NOW.toISOString() }] });
    await flush();
    server[a.id] = { ...a, updatedAt: new Date(NOW.getTime() + 5000).toISOString() };
    ui.getState().toast!.actions![0]!.run();
    await Promise.resolve();
    expect(store.getState().tasks[a.id]?.status).toBe("todo"); // before the server answers
    await flush();
    expect(store.getState().overlays).toEqual({});
    expect(store.getState().tasks[a.id]?.status).toBe("todo");
    expect(undos).toEqual([{ groupId: "g1", force: false }]);
    expect(ui.getState().toast).toMatchObject({ lead: "Undone" });
  });

  it("an undo conflict offers Keep current / Restore; Restore forces it", async () => {
    const a = task(uns, { title: "Upload", due: TODAY });
    const { store, ui, undos, undoReplies, pending, actions } = setup([a]);
    actions.complete(a.id);
    pending[0]!.resolve({ groupId: "g1", results: [{ ...a, status: "done", updatedAt: NOW.toISOString() }] });
    await flush();
    // Someone moved it to In progress since.
    store.getState().mergeBase([{ ...a, status: "in_progress", updatedAt: new Date(NOW.getTime() + 1000).toISOString() }]);
    undoReplies.push({ ok: false, conflicts: [{ entityId: a.id, field: "status", current: "in_progress", expected: "done" }] });
    ui.getState().toast!.actions![0]!.run();
    await flush();
    expect(store.getState().tasks[a.id]?.status).toBe("in_progress"); // the local undo was put back
    const t = ui.getState().toast!;
    expect(t).toMatchObject({ lead: "Someone changed this since.", sticky: true });
    expect(t.actions!.map((x) => x.label)).toEqual(["Keep current", "Restore"]);
    t.actions![1]!.run();
    await flush();
    expect(undos).toEqual([
      { groupId: "g1", force: false },
      { groupId: "g1", force: true },
    ]);
  });

  it("quick-add shows a provisional row, then follows the server id; a failed create vanishes", async () => {
    const { store, ui, pending, actions } = setup([]);
    const op = { op: "task.create" as const, projectId: uns.id, title: "Call the lawyer", due: "2026-12-11", priority: 3 as const, labels: ["legal"] };
    const tmp = actions.create(op, (id) => task(uns, { id, title: op.title, number: 1, ref: "UNS-1" }));
    expect(store.getState().tasks[tmp]?.title).toBe("Call the lawyer");
    expect(ui.getState().added[tmp]).toBe(true);
    expect(ui.getState().toast).toMatchObject({ lead: "Added", ref: "UNS-1", tail: " to Unsung · Fri 11 Dec" });
    const real = task(uns, { title: "Call the lawyer", number: 3, ref: "UNS-3" });
    pending[0]!.resolve({ groupId: "g1", results: [real] });
    await flush();
    expect(Object.keys(store.getState().tasks)).toEqual([real.id]);
    expect(store.getState().aliases[real.id]).toBe(tmp);
    expect(ui.getState().toast?.ref).toBe("UNS-3");
    expect(ui.getState().added[real.id]).toBe(true);

    const tmp2 = actions.create({ ...op, title: "Second" }, (id) => task(uns, { id, title: "Second" }));
    pending[1]!.reject(new ApiError(400, "validation"));
    await flush();
    expect(store.getState().tasks[tmp2]).toBeUndefined();
    expect(ui.getState().toast).toMatchObject({ tone: "error" });
  });

  it("an edit made before the create lands waits for the server id", async () => {
    const { store, ops, pending, actions } = setup([]);
    const tmp = actions.create({ op: "task.create", projectId: uns.id, title: "Fresh" }, (id) => task(uns, { id, title: "Fresh" }));
    const g = actions.update(tmp, { priority: 2 });
    expect(store.getState().tasks[tmp]?.priority).toBe(2);
    expect(ops).toHaveLength(1);
    const real = task(uns, { title: "Fresh" });
    pending[0]!.resolve({ groupId: "g1", results: [real] });
    await flush();
    expect(ops[1]).toEqual([{ op: "task.update", id: real.id, patch: { priority: 2 } }]);
    pending[1]!.resolve({ groupId: "g2", results: [{ ...real, priority: 2, updatedAt: NOW.toISOString() }] });
    expect(await g).toBe("g2");
    expect(store.getState().tasks[real.id]?.priority).toBe(2);
  });

  it("moving to another project toasts with Undo, and Undo puts back the exact ref", async () => {
    const a = task(uns, { title: "Relay key", number: 8, ref: "UNS-8" });
    const { store, ui, ops, undos, pending, server, actions } = setup([a]);
    void actions.move(a.id, prm.id);
    expect(ops[0]).toEqual([{ op: "task.move", id: a.id, projectId: prm.id }]);
    expect(store.getState().tasks[a.id]?.projectId).toBe(prm.id);
    expect(ui.getState().toast).toMatchObject({ lead: "Moved", ref: "UNS-8", tail: " to Prism" });
    pending[0]!.resolve({ groupId: "g-move", results: [{ ...a, projectId: prm.id, number: 5, ref: "PRM-5", updatedAt: NOW.toISOString() }] });
    await flush();
    expect(store.getState().tasks[a.id]?.ref).toBe("PRM-5");
    server[a.id] = { ...a, updatedAt: new Date(NOW.getTime() + 5000).toISOString() };
    ui.getState().toast!.actions![0]!.run();
    await Promise.resolve();
    await Promise.resolve();
    expect(store.getState().tasks[a.id]).toMatchObject({ projectId: uns.id, ref: "UNS-8", number: 8 }); // at once
    await flush();
    expect(undos).toEqual([{ groupId: "g-move", force: false }]);
    expect(store.getState().tasks[a.id]?.ref).toBe("UNS-8");
  });

  it("a status change from the drawer toasts with Undo", async () => {
    const a = task(uns, { title: "Relay key" });
    const { ui, ops, actions } = setup([a]);
    void actions.setStatus(a.id, "in_progress");
    expect(ops[0]).toEqual([{ op: "task.update", id: a.id, patch: { status: "in_progress" } }]);
    expect(ui.getState().toast).toMatchObject({ lead: "Moved", ref: a.ref, tail: " to In progress" });
    expect(ui.getState().toast!.actions!.map((x) => x.label)).toEqual(["Undo"]);
  });

  it("a double click on Undo sends one undo and never shows an error", async () => {
    const a = task(uns, { title: "Upload", due: TODAY });
    const { ui, undos, pending, actions } = setup([a]);
    actions.complete(a.id);
    pending[0]!.resolve({ groupId: "g1", results: [{ ...a, status: "done", updatedAt: NOW.toISOString() }] });
    await flush();
    const undoBtn = ui.getState().toast!.actions![0]!;
    undoBtn.run();
    undoBtn.run();
    await flush();
    undoBtn.run(); // and once more after it landed
    await flush();
    expect(undos).toHaveLength(1);
    expect(ui.getState().toast).toMatchObject({ lead: "Undone" });
    expect(ui.getState().toast?.tone).toBeUndefined();
  });

  it("Redo undoes the undo's own group (with conflict checks), and ignores a click that lands right after Undo", async () => {
    const a = task(uns, { title: "Upload", due: TODAY });
    const { store, ui, ops, undos, undoReplies, pending, server, clock, actions } = setup([a]);
    actions.complete(a.id);
    pending[0]!.resolve({ groupId: "g1", results: [{ ...a, status: "done", updatedAt: NOW.toISOString() }] });
    await flush();
    server[a.id] = { ...a, updatedAt: new Date(NOW.getTime() + 1000).toISOString() };
    undoReplies.push({ ok: true, groupId: "g-undo" });
    ui.getState().toast!.actions![0]!.run();
    await flush();
    const redo = ui.getState().toast!.actions![0]!;
    expect(redo.label).toBe("Redo");
    redo.run(); // the second click of a double click: too soon, ignored
    await flush();
    expect(undos).toHaveLength(1);
    clock.t = new Date(NOW.getTime() + 2000);
    server[a.id] = { ...a, status: "done", updatedAt: new Date(NOW.getTime() + 3000).toISOString() };
    undoReplies.push({ ok: true, groupId: "g-redo" });
    redo.run();
    await Promise.resolve();
    expect(store.getState().tasks[a.id]?.status).toBe("done"); // at once
    await flush();
    expect(undos).toEqual([
      { groupId: "g1", force: false },
      { groupId: "g-undo", force: false },
    ]);
    expect(ops).toHaveLength(1); // the original op was not sent again
    expect(ui.getState().toast).toMatchObject({ lead: "Redone" });
    expect(ui.getState().toast!.actions![0]!.label).toBe("Undo");
  });

  it("a timed-out write rolls back with the can't-reach toast", async () => {
    const a = task(uns, { title: "Upload" });
    const { store, ui, pending, actions } = setup([a]);
    const g = actions.update(a.id, { title: "x" });
    pending[0]!.reject(new ApiError(0, "timeout"));
    expect(await g).toBeNull();
    expect(store.getState().tasks[a.id]).toEqual(a);
    expect(ui.getState().toast?.lead).toBe("Couldn't reach Jade. Your change was put back.");
  });
  it("a Board drop changes status and sortOrder at once as ONE op, with Undo", async () => {
    const a = task(uns, { status: "in_progress", sortOrder: 1 });
    const b = task(uns, { status: "in_progress", sortOrder: 2 });
    const card = task(uns, { status: "todo", sortOrder: 0 });
    const { store, ui, ops, undos, pending, server, actions } = setup([a, b, card]);
    void actions.drop(planDrop(card, "in_progress", [a, b], 1)!);
    expect(store.getState().tasks[card.id]).toMatchObject({ status: "in_progress", sortOrder: 1.5 });
    expect(ops).toEqual([[{ op: "task.move", id: card.id, status: "in_progress", sortOrder: 1.5 }]]);
    expect(ui.getState().toast).toMatchObject({ lead: "Moved", ref: card.ref, tail: " to In progress" });
    pending[0]!.resolve({ groupId: "g-drop", results: [{ ...card, status: "in_progress", sortOrder: 1.5, updatedAt: NOW.toISOString() }] });
    await flush();
    expect(store.getState().overlays).toEqual({});
    server[card.id] = { ...card, updatedAt: new Date(NOW.getTime() + 5000).toISOString() };
    ui.getState().toast!.actions![0]!.run();
    await Promise.resolve();
    await Promise.resolve();
    expect(store.getState().tasks[card.id]).toMatchObject({ status: "todo", sortOrder: 0 });
    await flush();
    expect(undos).toEqual([{ groupId: "g-drop", force: false }]);
  });

  it("a renumbering drop is one batch; Undo puts every card back", async () => {
    const x = task(uns, { status: "todo", sortOrder: 0, createdAt: "2026-12-08T08:00:00.000Z" });
    const y = task(uns, { status: "todo", sortOrder: 0, createdAt: "2026-12-08T08:01:00.000Z" });
    const card = task(uns, { status: "blocked", sortOrder: 7 });
    const { store, ui, ops, pending, server, actions } = setup([x, y, card]);
    void actions.drop(planDrop(card, "todo", [x, y], 1)!);
    expect(ops).toHaveLength(1);
    expect(ops[0]).toEqual([
      { op: "task.move", id: card.id, status: "todo", sortOrder: 2 },
      { op: "task.move", id: x.id, sortOrder: 1 },
      { op: "task.move", id: y.id, sortOrder: 3 },
    ]);
    expect([x, card, y].map((t) => store.getState().tasks[t.id]!.sortOrder)).toEqual([1, 2, 3]);
    const at = NOW.toISOString();
    pending[0]!.resolve({
      groupId: "g-renum",
      results: [
        { ...card, status: "todo", sortOrder: 2, updatedAt: at },
        { ...x, sortOrder: 1, updatedAt: at },
        { ...y, sortOrder: 3, updatedAt: at },
      ],
    });
    await flush();
    const later = new Date(NOW.getTime() + 5000).toISOString();
    for (const t of [x, y, card]) server[t.id] = { ...t, updatedAt: later };
    ui.getState().toast!.actions![0]!.run();
    await Promise.resolve();
    await Promise.resolve();
    expect([x, y, card].map((t) => store.getState().tasks[t.id]!.sortOrder)).toEqual([0, 0, 7]);
    await flush();
    expect(store.getState().overlays).toEqual({});
    expect(store.getState().tasks[card.id]).toMatchObject({ status: "blocked", sortOrder: 7 });
    expect(store.getState().tasks[y.id]!.sortOrder).toBe(0);
  });

  it("a failed drop puts the card back", async () => {
    const card = task(uns, { status: "todo" });
    const { store, ui, pending, actions } = setup([card]);
    const g = actions.drop(planDrop(card, "blocked", [], 0)!);
    expect(store.getState().tasks[card.id]?.status).toBe("blocked");
    pending[0]!.reject(new ApiError(0, "timeout"));
    expect(await g).toBeNull();
    expect(store.getState().tasks[card.id]).toEqual(card);
    expect(ui.getState().toast).toMatchObject({ tone: "error" });
  });
});
