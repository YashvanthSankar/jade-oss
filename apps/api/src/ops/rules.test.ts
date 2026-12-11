import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDb, type Db, type DbHandle } from "../db/client.js";
import { migrate } from "../db/migrate.js";
import { activitySince } from "./changes.js";
import { applyOps } from "./engine.js";
import { undoGroup } from "./undo.js";
import { OpsError } from "./errors.js";
import { seed, type Seed } from "./ops.test-util.js";
import { eq } from "drizzle-orm";
import { tasks } from "../db/schema.js";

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
  s = await seed(db);
});

const conflict = (c: string) => expect.objectContaining({ name: "OpsError", code: "conflict", details: { code: c } });
const code = (c: OpsError["code"]) => expect.objectContaining({ name: "OpsError", code: c });

describe("product rules (Ruling 17)", () => {
  it("update and move on a trashed task are conflicts (in_trash); restore and undo still work", async () => {
    const p = await s.project("UNS");
    const t = await s.task(p.id);
    const del = await applyOps(db, s.owner, [{ op: "task.delete", id: t.id }]);
    await expect(applyOps(db, s.owner, [{ op: "task.update", id: t.id, patch: { title: "x" } }])).rejects.toEqual(conflict("in_trash"));
    await expect(applyOps(db, s.owner, [{ op: "task.move", id: t.id, status: "done" }])).rejects.toEqual(conflict("in_trash"));
    expect(await undoGroup(db, s.owner, del.groupId, {})).toMatchObject({ ok: true });
    await applyOps(db, s.owner, [{ op: "task.update", id: t.id, patch: { title: "ok" } }]);
  });

  it("create or move into an archived project is a conflict (archived)", async () => {
    const a = await s.project("AAA");
    const b = await s.project("BBB");
    const t = await s.task(a.id);
    await applyOps(db, s.owner, [{ op: "project.archive", id: b.id }]);
    await expect(applyOps(db, s.owner, [{ op: "task.create", projectId: b.id, title: "x" }])).rejects.toEqual(conflict("archived"));
    await expect(applyOps(db, s.owner, [{ op: "task.move", id: t.id, projectId: b.id }])).rejects.toEqual(conflict("archived"));
  });

  it("only the owner may change the private flag", async () => {
    const p = await s.project("UNS");
    await expect(applyOps(db, s.member, [{ op: "project.update", id: p.id, patch: { private: true } }])).rejects.toEqual(code("forbidden"));
    await applyOps(db, s.owner, [{ op: "project.update", id: p.id, patch: { private: true } }]);
    // other fields stay open to members who can see the project
    const q = await s.project("OPEN");
    await applyOps(db, s.member, [{ op: "project.update", id: q.id, patch: { name: "Renamed" } }]);
    // setting the flag to its current value is not a change
    await applyOps(db, s.member, [{ op: "project.update", id: q.id, patch: { private: false } }]);
  });

  it("a parent change that would create a cycle (or self-parent) is a validation error", async () => {
    const p = await s.project("UNS");
    const a = await s.task(p.id, "a");
    const b = await s.task(p.id, "b", s.owner, { parentId: a.id });
    const c = await s.task(p.id, "c", s.owner, { parentId: b.id });
    await expect(applyOps(db, s.owner, [{ op: "task.update", id: a.id, patch: { parentId: a.id } }])).rejects.toEqual(code("validation"));
    await expect(applyOps(db, s.owner, [{ op: "task.update", id: a.id, patch: { parentId: c.id } }])).rejects.toEqual(code("validation"));
    await applyOps(db, s.owner, [{ op: "task.update", id: c.id, patch: { parentId: a.id } }]);
  });

  it("deleting a parent leaves its children unchanged", async () => {
    const p = await s.project("UNS");
    const a = await s.task(p.id, "a");
    const b = await s.task(p.id, "b", s.owner, { parentId: a.id });
    await applyOps(db, s.owner, [{ op: "task.delete", id: a.id }]);
    const [row] = await db.select().from(tasks).where(eq(tasks.id, b.id));
    expect(row).toMatchObject({ parentId: a.id, deletedAt: null });
  });
});

describe("changes feed tombstones", () => {
  it("a task moved into a private project the member cannot see becomes a tombstone for the member", async () => {
    const open = await s.project("OPEN");
    const priv = await s.project("SEC", { private: true });
    const t = await s.task(open.id);
    const since = (await activitySince(db, s.member, 0, 100)).at(-1)!.id;
    await applyOps(db, s.owner, [{ op: "task.move", id: t.id, projectId: priv.id }]);
    const feed = await activitySince(db, s.member, since, 100);
    expect(feed).toHaveLength(1);
    expect(feed[0]).toMatchObject({ entityType: "task", entityId: t.id, gone: true });
    expect(feed[0]).not.toHaveProperty("after");
    expect(feed[0]).not.toHaveProperty("before");
    // the owner sees it normally
    const own = await activitySince(db, s.owner, since, 100);
    expect(own[0]).toMatchObject({ entityId: t.id, after: expect.objectContaining({ projectId: priv.id }) });
    expect(own[0]!.gone).toBeUndefined();
  });

  it("an agent scoped to A gets a tombstone when a task moves from A to B", async () => {
    const a = await s.project("AAA");
    const b = await s.project("BBB");
    const t = await s.task(a.id);
    const agent = s.agent([a.id]);
    await applyOps(db, s.owner, [{ op: "task.move", id: t.id, projectId: b.id }]);
    const feed = await activitySince(db, agent, 0, 100);
    expect(feed.filter((r) => r.entityType === "task" && r.gone)).toHaveLength(1);
    expect(feed.find((r) => r.gone)).toMatchObject({ entityId: t.id });
  });

  it("rows about things never visible stay hidden", async () => {
    const priv = await s.project("SEC", { private: true });
    await s.task(priv.id);
    const feed = await activitySince(db, s.member, 0, 100);
    expect(feed).toEqual([]);
  });
});
