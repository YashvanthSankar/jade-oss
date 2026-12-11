import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, inArray, sql } from "drizzle-orm";
import { createDb, type Db, type DbHandle } from "../db/client.js";
import { migrate } from "../db/migrate.js";
import { activity, tasks } from "../db/schema.js";
import { applyOps } from "../ops/engine.js";
import { undoGroup } from "../ops/undo.js";
import { seed, type Seed } from "../ops/ops.test-util.js";
import { purgeTrash, TRASH_DAYS } from "./purgeTrash.js";
import { startLoop } from "./loop.js";

let h: DbHandle;
let db: Db;
let s: Seed;
beforeAll(async () => {
  h = await createDb({ pglite: true });
  db = h.db;
  await migrate(h);
});
afterAll(() => h.close());
beforeEach(async () => {
  await db.execute(sql`DELETE FROM tasks`);
  s = await seed(db);
});

const NOW = new Date("2026-12-09T12:00:00Z");
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 864e5);
const ids = async () => (await db.select({ id: tasks.id }).from(tasks)).map((r) => r.id).sort();

describe("purgeTrash", () => {
  it("removes only tasks deleted more than 30 days ago, in every workspace", async () => {
    const p = await s.project("UNS");
    const other = await seed(db);
    const q = await other.project("PRM");
    const live = await s.task(p.id, "live");
    const fresh = await s.task(p.id, "deleted 29 days ago");
    const edge = await s.task(p.id, "deleted exactly 30 days ago");
    const old = await s.task(p.id, "deleted 31 days ago");
    const oldOther = await other.task(q.id, "other workspace, 45 days", other.owner);
    const set = (id: string, at: Date) => db.update(tasks).set({ deletedAt: at }).where(eq(tasks.id, id));
    await set(fresh.id, daysAgo(29));
    await set(edge.id, daysAgo(TRASH_DAYS));
    await set(old.id, daysAgo(31));
    await set(oldOther.id, daysAgo(45));

    expect(await purgeTrash(db, { now: NOW })).toBe(2);
    expect(await ids()).toEqual([live.id, fresh.id, edge.id].sort());
    // Idempotent: nothing more to do.
    expect(await purgeTrash(db, { now: NOW })).toBe(0);
  });

  it("works through more than one batch", async () => {
    const p = await s.project("UNS");
    const made = [];
    for (let i = 0; i < 7; i++) made.push((await s.task(p.id, `t${i}`)).id);
    await db.update(tasks).set({ deletedAt: daysAgo(40) }).where(inArray(tasks.id, made));
    expect(await purgeTrash(db, { now: NOW, batch: 3 })).toBe(7);
    expect(await ids()).toEqual([]);
  });

  it("keeps the activity history; an Undo of the old delete then says not_found; live sub-tasks lose only their parent", async () => {
    const p = await s.project("UNS");
    const parent = await s.task(p.id, "parent");
    const child = await s.task(p.id, "child", s.owner, { parentId: parent.id });
    const { groupId } = await applyOps(db, s.owner, [{ op: "task.delete", id: parent.id }]);
    await db.update(tasks).set({ deletedAt: daysAgo(31) }).where(eq(tasks.id, parent.id));

    expect(await purgeTrash(db, { now: NOW })).toBe(1);
    const history = await db.select().from(activity).where(eq(activity.entityId, parent.id));
    expect(history.map((r) => r.action)).toEqual(["create", "delete"]);
    await expect(undoGroup(db, s.owner, groupId)).rejects.toMatchObject({ code: "not_found" });
    const [c] = await db.select().from(tasks).where(eq(tasks.id, child.id));
    expect(c).toMatchObject({ parentId: null, deletedAt: null });
  });
});

describe("startLoop", () => {
  it("runs at once, then every interval; stop waits for the run in flight and ends the loop", async () => {
    vi.useFakeTimers();
    try {
      let runs = 0;
      let release: (() => void) | undefined;
      const loop = startLoop({
        intervalMs: 1000,
        run: () => {
          runs++;
          return runs === 3 ? new Promise<void>((r) => (release = r)) : Promise.resolve();
        },
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(runs).toBe(1);
      await vi.advanceTimersByTimeAsync(1000);
      expect(runs).toBe(2);
      await vi.advanceTimersByTimeAsync(1000);
      expect(runs).toBe(3); // still running
      let stopped = false;
      const stopping = loop.stop().then(() => (stopped = true));
      await vi.advanceTimersByTimeAsync(10);
      expect(stopped).toBe(false);
      release!();
      await stopping;
      await vi.advanceTimersByTimeAsync(5000);
      expect(runs).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a failing run is reported and the loop keeps going", async () => {
    vi.useFakeTimers();
    try {
      const errors: unknown[] = [];
      let runs = 0;
      const loop = startLoop({
        intervalMs: 1000,
        run: async () => {
          runs++;
          if (runs === 1) throw new Error("db down");
        },
        onError: (e) => errors.push(e),
      });
      await vi.advanceTimersByTimeAsync(1000);
      expect(runs).toBe(2);
      expect(errors).toHaveLength(1);
      await loop.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
