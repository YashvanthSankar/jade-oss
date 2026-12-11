import type { Task } from "@jade/core";
import { describe, expect, it, vi } from "vitest";
import type { Bootstrap, Change } from "./api";
import { createJadeStore } from "./store";
import { project, task } from "./test-fixtures";

const inb = project({ key: "INB", name: "Inbox" });
const uns = project({ key: "UNS", name: "Unsung" });

function boot(tasks: Task[] = [], over: Partial<Bootstrap> = {}): Bootstrap {
  return {
    me: { id: "u", name: "Robin", email: "y@example.com" },
    workspace: { id: "w", name: "Robin's workspace" },
    role: "owner",
    projects: [inb, uns],
    tasks,
    lastActivityId: 10,
    ...over,
  };
}

let id = 100;
const change = (c: Partial<Change> & Pick<Change, "entityType" | "entityId">): Change => ({
  activityId: ++id,
  groupId: "g",
  undoOf: null,
  actor: { type: "user", id: "u" },
  action: "update",
  entity: null,
  createdAt: "2026-12-08T10:00:00.000Z",
  ...c,
});

describe("store", () => {
  it("memory and note rows bump their counters and never become tasks or projects (Task 24)", async () => {
    const s = createJadeStore();
    const a = task(uns);
    s.getState().load(boot([a]));
    const memory = { id: "m1", workspaceId: "w", projectId: uns.id, kind: "gotcha", text: "x", status: "active" } as never;
    await s.getState().applyChange(change({ entityType: "memory", entityId: "m1", action: "create", entity: memory }));
    await s.getState().applyChange(change({ entityType: "memory", entityId: "m1", gone: true }));
    const note = { id: "n1", workspaceId: "w", taskId: a.id, kind: "note", body: "hi" } as never;
    await s.getState().applyChange(change({ entityType: "note", entityId: "n1", action: "create", entity: note }));
    const st = s.getState();
    expect(st.memoryRev).toBe(2);
    expect(st.noteRev).toEqual({ [a.id]: 1 });
    expect(Object.keys(st.tasks)).toEqual([a.id]);
    expect(Object.keys(st.projects)).toHaveLength(2);
  });

  it("loads a bootstrap, leaving trashed tasks out", () => {
    const s = createJadeStore();
    const a = task(uns);
    const trashed = task(uns, { deletedAt: "2026-12-08T09:30:00.000Z" });
    s.getState().load(boot([a, trashed]));
    const st = s.getState();
    expect(st.ready).toBe(true);
    expect(Object.keys(st.tasks)).toEqual([a.id]);
    expect(Object.keys(st.projects)).toHaveLength(2);
    expect(st.lastActivityId).toBe(10);
  });

  it("upserts entities from change rows and drops trashed tasks", async () => {
    const s = createJadeStore();
    s.getState().load(boot());
    const a = task(uns, { title: "first" });
    await s.getState().applyChange(change({ entityType: "task", entityId: a.id, action: "create", entity: a }));
    expect(s.getState().tasks[a.id]?.title).toBe("first");
    await s.getState().applyChange(change({ entityType: "task", entityId: a.id, entity: { ...a, title: "second" } }));
    expect(s.getState().tasks[a.id]?.title).toBe("second");
    await s.getState().applyChange(change({ entityType: "task", entityId: a.id, action: "delete", entity: { ...a, deletedAt: "2026-12-08T10:00:00.000Z" } }));
    expect(s.getState().tasks[a.id]).toBeUndefined();

    const prm = project({ key: "PRM" });
    await s.getState().applyChange(change({ entityType: "project", entityId: prm.id, action: "create", entity: prm }));
    expect(s.getState().projects[prm.id]?.key).toBe("PRM");
  });

  it("a gone task row removes the task; a gone project row removes the project and its tasks", async () => {
    const s = createJadeStore();
    const a = task(uns);
    const b = task(uns);
    const c = task(inb);
    s.getState().load(boot([a, b, c]));
    await s.getState().applyChange(change({ entityType: "task", entityId: a.id, gone: true }));
    expect(Object.keys(s.getState().tasks).sort()).toEqual([b.id, c.id].sort());
    await s.getState().applyChange(change({ entityType: "project", entityId: uns.id, gone: true }));
    expect(s.getState().projects[uns.id]).toBeUndefined();
    expect(Object.keys(s.getState().tasks)).toEqual([c.id]);
  });

  it("a resync row upserts the project, then fetches its tasks and merges them", async () => {
    const prm = project({ key: "PRM", private: false });
    const stale = task(prm);
    const fresh = [task(prm, { title: "one" }), task(prm, { title: "two", status: "done" })];
    const fetchProjectTasks = vi.fn(async () => fresh);
    const s = createJadeStore({ fetchProjectTasks });
    const other = task(uns);
    s.getState().load(boot([stale, other]));
    await s.getState().applyChange(change({ entityType: "project", entityId: prm.id, entity: prm, resync: true }));
    expect(fetchProjectTasks).toHaveBeenCalledWith("PRM");
    expect(s.getState().projects[prm.id]).toEqual(prm);
    const ids = Object.keys(s.getState().tasks).sort();
    expect(ids).toEqual([other.id, ...fresh.map((t) => t.id)].sort());
  });

  it("applyChanges applies in order and moves the cursor forward only", async () => {
    const s = createJadeStore();
    s.getState().load(boot());
    const a = task(uns);
    await s.getState().applyChanges(
      [change({ entityType: "task", entityId: a.id, entity: a }), change({ entityType: "task", entityId: a.id, gone: true })],
      42,
    );
    expect(s.getState().tasks[a.id]).toBeUndefined();
    expect(s.getState().lastActivityId).toBe(42);
    await s.getState().applyChanges([], 7);
    expect(s.getState().lastActivityId).toBe(42);
  });

  it("a staged patch shows at once; rollback puts back the server state", () => {
    const s = createJadeStore();
    const a = task(uns, { status: "todo", title: "keep" });
    s.getState().load(boot([a]));
    const wid = s.getState().stage([{ id: a.id, overlay: { kind: "patch", patch: { status: "done" } } }]);
    expect(s.getState().tasks[a.id]?.status).toBe("done");
    expect(s.getState().tasks[a.id]?.title).toBe("keep");
    s.getState().rollback(wid);
    expect(s.getState().tasks[a.id]).toEqual(a);

    const del = s.getState().stage([{ id: a.id, overlay: { kind: "delete" } }]);
    expect(s.getState().tasks[a.id]).toBeUndefined();
    s.getState().rollback(del);
    expect(s.getState().tasks[a.id]).toEqual(a);
  });

  it("Ruling 30: a feed row for an entity with a pending write never reverts the local change", async () => {
    const s = createJadeStore();
    const a = task(uns, { status: "todo", title: "Old", updatedAt: "2026-12-08T09:00:00.000Z" });
    s.getState().load(boot([a]));
    const seen: string[] = [];
    const unsub = s.subscribe((st) => seen.push(st.tasks[a.id]!.title));
    const wid = s.getState().stage([{ id: a.id, overlay: { kind: "patch", patch: { title: "Mine" } } }]);
    // An older change from someone else lands while ours is in flight: base moves, the screen does not.
    const theirs = { ...a, title: "Theirs", priority: 2 as const, updatedAt: "2026-12-08T09:00:01.000Z" };
    await s.getState().applyChange(change({ entityType: "task", entityId: a.id, entity: theirs }));
    expect(s.getState().base[a.id]?.title).toBe("Theirs");
    expect(s.getState().tasks[a.id]).toMatchObject({ title: "Mine", priority: 2 });
    // Our response lands: the overlay goes, the server's answer stays.
    const ours = { ...theirs, title: "Mine", updatedAt: "2026-12-08T09:00:02.000Z" };
    s.getState().settle(wid, [ours]);
    expect(s.getState().overlays[a.id]).toBeUndefined();
    expect(s.getState().tasks[a.id]).toEqual(ours);
    // Our own feed row arriving later changes nothing; a stale response can't regress newer feed state.
    await s.getState().applyChange(change({ entityType: "task", entityId: a.id, entity: ours }));
    unsub();
    expect(seen.length).toBeGreaterThan(2);
    expect(seen.every((t) => t === "Mine")).toBe(true); // never flickered back to "Old" or "Theirs"
    const newer = { ...ours, title: "Later", updatedAt: "2026-12-08T09:00:05.000Z" };
    await s.getState().applyChange(change({ entityType: "task", entityId: a.id, entity: newer }));
    const w2 = s.getState().stage([{ id: a.id, overlay: { kind: "patch", patch: { priority: 4 } } }]);
    s.getState().settle(w2, [{ ...ours, priority: 4 }]);
    expect(s.getState().tasks[a.id]?.title).toBe("Later");
  });

  it("a create shows under a temporary id, never twice, and keeps its key once the server id lands", async () => {
    const s = createJadeStore();
    s.getState().load(boot([]));
    const tmp = task(uns, { id: "tmp-1", title: "Call the lawyer", number: 1 });
    const wid = s.getState().stage([{ id: "tmp-1", overlay: { kind: "create", task: tmp } }]);
    expect(Object.keys(s.getState().tasks)).toEqual(["tmp-1"]);
    // The feed delivers our own create before the response: it stays hidden (no double row).
    const real = task(uns, { title: "Call the lawyer", number: 1 });
    await s.getState().applyChange(change({ entityType: "task", entityId: real.id, action: "create", entity: real }));
    expect(Object.keys(s.getState().tasks)).toEqual(["tmp-1"]);
    // A tick queued on the temporary id before the response follows it to the server id.
    const tickWid = s.getState().stage([{ id: "tmp-1", overlay: { kind: "patch", patch: { status: "done" } } }]);
    s.getState().settle(wid, [real], { "tmp-1": real.id });
    expect(Object.keys(s.getState().tasks)).toEqual([real.id]);
    expect(s.getState().tasks[real.id]?.status).toBe("done");
    expect(s.getState().aliases[real.id]).toBe("tmp-1");
    expect(s.getState().resolved["tmp-1"]).toBe(real.id);
    s.getState().settle(tickWid, [{ ...real, status: "done", updatedAt: "2026-12-08T09:30:00.000Z" }]);
    expect(s.getState().overlays).toEqual({});
    // Staging on the old temporary id now lands on the server id.
    s.getState().stage([{ id: "tmp-1", overlay: { kind: "patch", patch: { title: "Renamed" } } }]);
    expect(s.getState().tasks[real.id]?.title).toBe("Renamed");
  });

  it("a feed task that only looked like our pending create shows once our create lands elsewhere", async () => {
    const s = createJadeStore();
    s.getState().load(boot([]));
    const wid = s.getState().stage([{ id: "tmp-2", overlay: { kind: "create", task: task(uns, { id: "tmp-2", title: "Same" }) } }]);
    const someoneElse = task(uns, { title: "Same" });
    await s.getState().applyChange(change({ entityType: "task", entityId: someoneElse.id, action: "create", entity: someoneElse }));
    expect(s.getState().tasks[someoneElse.id]).toBeUndefined();
    const ours = task(uns, { title: "Same" });
    s.getState().settle(wid, [ours], { "tmp-2": ours.id });
    expect(Object.keys(s.getState().tasks).sort()).toEqual([ours.id, someoneElse.id].sort());
  });

  it("a failed create disappears with anything queued on it", () => {
    const s = createJadeStore();
    s.getState().load(boot([]));
    const wid = s.getState().stage([{ id: "tmp-3", overlay: { kind: "create", task: task(uns, { id: "tmp-3" }) } }]);
    s.getState().stage([{ id: "tmp-3", overlay: { kind: "patch", patch: { status: "done" } } }]);
    s.getState().rollback(wid);
    expect(s.getState().tasks).toEqual({});
    expect(s.getState().overlays).toEqual({});
  });

  it("records agent changes for the live marker", async () => {
    const s = createJadeStore();
    const a = task(uns);
    s.getState().load(boot([a]));
    await s.getState().applyChange(change({ entityType: "task", entityId: a.id, entity: a, actor: { type: "agent", id: "k1" } }));
    expect(s.getState().agentTouches[a.id]).toEqual({ keyId: "k1", at: Date.parse("2026-12-08T10:00:00.000Z") });
  });

  it("keeps each agent's latest writes from the feed (verb from the status change), seeded by GET /v1/agents", async () => {
    const s = createJadeStore();
    const a = task(uns, { status: "in_progress", title: "Ship" });
    s.getState().load(boot([a]));
    s.getState().setAgentKeys([
      {
        keyId: "k1",
        name: "Claude",
        projectIds: [uns.id],
        allProjects: false,
        hiddenProjectCount: 0,
        canSee: [{ id: uns.id, key: uns.key }],
        scopes: ["tasks:read", "tasks:write"],
        createdBy: "u",
        createdAt: "2026-12-08T09:00:00.000Z",
        lastUsedAt: null,
        revokedAt: null,
        recent: [{ at: "2026-12-08T09:30:00.000Z", action: "create", entityType: "task", fields: ["title"], status: "todo", ref: a.ref, title: "Ship" }],
      },
    ]);
    expect(s.getState().agents).toEqual({ k1: "Claude" });
    await s.getState().applyChange(change({ entityType: "task", entityId: a.id, entity: { ...a, status: "done" }, actor: { type: "agent", id: "k1" } }));
    await s.getState().applyChange(change({ entityType: "task", entityId: a.id, entity: { ...a, title: "x" }, actor: { type: "user", id: "u" } }));
    expect(s.getState().agentEvents.k1!.map((e) => [e.verb, e.ref])).toEqual([
      ["Completed", a.ref],
      ["Added", a.ref],
    ]);
  });

  it("assignable agents give names to everyone; listing keys later doesn't drop them", () => {
    const s = createJadeStore();
    s.getState().setAssignable([{ keyId: "k2", name: "Codex", projectIds: [uns.id] }]);
    expect(s.getState().assignable).toEqual([{ keyId: "k2", name: "Codex", projectIds: [uns.id] }]);
    s.getState().setAgentKeys([
      { keyId: "k1", name: "Claude", projectIds: [uns.id], allProjects: false, hiddenProjectCount: 0, canSee: [], scopes: ["tasks:read"], createdBy: "u", createdAt: "2026-12-08T09:00:00.000Z", lastUsedAt: null, revokedAt: null, recent: [] },
    ]);
    expect(s.getState().agents).toEqual({ k1: "Claude", k2: "Codex" });
    s.getState().reset();
    expect(s.getState().assignable).toEqual([]);
  });

  it("reset clears everything", () => {
    const s = createJadeStore();
    s.getState().load(boot([task(uns)]));
    s.getState().reset();
    expect(s.getState()).toMatchObject({ me: null, ready: false, tasks: {}, projects: {}, lastActivityId: 0 });
  });

  it("a trashed task can't be brought back by an older row still in flight", async () => {
    const s = createJadeStore();
    const a = task(uns, { updatedAt: "2026-12-08T09:00:00.000Z" });
    s.getState().load(boot([a]));
    const trashed = { ...a, deletedAt: "2026-12-08T09:05:00.000Z", updatedAt: "2026-12-08T09:05:00.000Z" };
    s.getState().settle(s.getState().stage([{ id: a.id, overlay: { kind: "delete" } }]), [trashed]);
    expect(s.getState().tasks[a.id]).toBeUndefined();
    // An edit from before the delete arrives late on the feed: it must not resurrect the task.
    const older = { ...a, title: "edited before the delete", updatedAt: "2026-12-08T09:03:00.000Z" };
    await s.getState().applyChange(change({ entityType: "task", entityId: a.id, entity: older }));
    expect(s.getState().tasks[a.id]).toBeUndefined();
    s.getState().mergeBase([older]);
    expect(s.getState().tasks[a.id]).toBeUndefined();
    // A real restore (newer) does bring it back.
    const restored = { ...a, updatedAt: "2026-12-08T09:10:00.000Z" };
    await s.getState().applyChange(change({ entityType: "task", entityId: a.id, action: "restore", entity: restored }));
    expect(s.getState().tasks[a.id]).toEqual(restored);
  });

  it("a feed tombstone row also blocks older rows", async () => {
    const s = createJadeStore();
    const a = task(uns, { updatedAt: "2026-12-08T09:00:00.000Z" });
    s.getState().load(boot([a]));
    await s.getState().applyChange(change({ entityType: "task", entityId: a.id, gone: true, createdAt: "2026-12-08T09:05:00.000Z" }));
    s.getState().mergeBase([{ ...a, updatedAt: "2026-12-08T09:01:00.000Z" }]);
    expect(s.getState().tasks[a.id]).toBeUndefined();
  });
});
