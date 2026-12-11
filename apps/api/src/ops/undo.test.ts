import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createDb, type Db, type DbHandle } from "../db/client.js";
import { migrate } from "../db/migrate.js";
import { activity, projects, tasks } from "../db/schema.js";
import { applyOps } from "./engine.js";
import { undoGroup } from "./undo.js";
import { activitySince } from "./changes.js";
import type { OpsError } from "./errors.js";
import { seed, type Seed } from "./ops.test-util.js";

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

const code = (code: OpsError["code"]) => expect.objectContaining({ name: "OpsError", code });
const getTask = async (id: string) => (await db.select().from(tasks).where(eq(tasks.id, id)))[0]!;

describe("undoGroup", () => {
  it("undoing a create soft-deletes the task (Trash)", async () => {
    const p = await s.project("UNS");
    const t = await s.task(p.id, "Draft", s.ai);
    const res = await undoGroup(db, s.owner, t.groupId);
    expect(res).toEqual({ ok: true, groupId: expect.any(String) });
    expect((await getTask(t.id)).deletedAt).toBeInstanceOf(Date);
    const [orig] = await s.rows(t.groupId);
    expect(orig!.undoneAt).toBeInstanceOf(Date);
  });

  it("undoing a create after an edit returns conflicts for the edited fields; force deletes it anyway", async () => {
    const p = await s.project("UNS");
    const t = await s.task(p.id, "Draft", s.ai);
    await applyOps(db, s.owner, [{ op: "task.update", id: t.id, patch: { title: "Edited", priority: 3 } }]);
    const n = (await s.rows()).length;
    const res = await undoGroup(db, s.owner, t.groupId);
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.conflicts).toEqual(
      expect.arrayContaining([
        { entityId: t.id, field: "title", current: "Edited", expected: "Draft" },
        { entityId: t.id, field: "priority", current: 3, expected: 0 },
      ]),
    );
    expect(res.conflicts).toHaveLength(2);
    expect((await getTask(t.id)).deletedAt).toBeNull();
    expect(await s.rows()).toHaveLength(n);
    expect((await s.rows(t.groupId))[0]!.undoneAt).toBeNull();

    const forced = await undoGroup(db, s.owner, t.groupId, { force: true });
    expect(forced.ok).toBe(true);
    const after = await getTask(t.id);
    expect(after.deletedAt).toBeInstanceOf(Date);
    expect(after.title).toBe("Edited");
  });

  it("undoing an update restores the before values", async () => {
    const p = await s.project("UNS");
    const t = await s.task(p.id, "Old", s.owner, { labels: ["a"], due: "2026-12-20" });
    const { groupId } = await applyOps(db, s.ai, [
      { op: "task.update", id: t.id, patch: { title: "New", labels: [], due: null, status: "done" } },
    ]);
    expect((await undoGroup(db, s.owner, groupId)).ok).toBe(true);
    const back = await getTask(t.id);
    expect(back).toMatchObject({ title: "Old", labels: ["a"], status: "todo" });
    expect(back.due).toBe("2026-12-20"); // a real `date` column, read as YYYY-MM-DD
  });

  it("a field changed after the group returns conflicts and does not change the row; force overwrites it", async () => {
    const p = await s.project("UNS");
    const t = await s.task(p.id, "Original");
    const { groupId } = await applyOps(db, s.ai, [{ op: "task.update", id: t.id, patch: { title: "AI title", priority: 2 } }]);
    await applyOps(db, s.member, [{ op: "task.update", id: t.id, patch: { title: "Human title" } }]);
    const before = await getTask(t.id);
    const n = (await s.rows()).length;

    const res = await undoGroup(db, s.owner, groupId);
    expect(res).toEqual({ ok: false, conflicts: [{ entityId: t.id, field: "title", current: "Human title", expected: "AI title" }] });
    expect(await getTask(t.id)).toEqual(before);
    expect(await s.rows()).toHaveLength(n);

    expect((await undoGroup(db, s.owner, groupId, { force: true })).ok).toBe(true);
    expect(await getTask(t.id)).toMatchObject({ title: "Original", priority: 0 });
  });

  it("an undo writes activity rows with undoOf that changes-since returns; undoing the undo is a redo", async () => {
    const p = await s.project("UNS");
    const t = await s.task(p.id, "One");
    const { groupId } = await applyOps(db, s.ai, [{ op: "task.update", id: t.id, patch: { title: "Two" } }]);
    const cursor = (await s.rows()).at(-1)!.id;

    const undo = await undoGroup(db, s.owner, groupId);
    if (!undo.ok) throw new Error("expected ok");
    const changes = await activitySince(db, s.owner, cursor, 100);
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ groupId: undo.groupId, undoOf: groupId, before: { title: "Two" }, after: { title: "One" } });
    expect((await getTask(t.id)).title).toBe("One");

    const redo = await undoGroup(db, s.owner, undo.groupId);
    expect(redo.ok).toBe(true);
    expect((await getTask(t.id)).title).toBe("Two");
    const last = (await s.rows()).at(-1)!;
    expect(last).toMatchObject({ undoOf: undo.groupId, after: { title: "Two" } });
  });

  it("redo of an undone create restores the task", async () => {
    const p = await s.project("UNS");
    const t = await s.task(p.id);
    const undo = await undoGroup(db, s.owner, t.groupId);
    if (!undo.ok) throw new Error("expected ok");
    expect((await undoGroup(db, s.owner, undo.groupId)).ok).toBe(true);
    expect((await getTask(t.id)).deletedAt).toBeNull();
  });

  it("undoing twice gives already_undone", async () => {
    const p = await s.project("UNS");
    const t = await s.task(p.id);
    await undoGroup(db, s.owner, t.groupId);
    await expect(undoGroup(db, s.owner, t.groupId)).rejects.toEqual(code("already_undone"));
  });

  it("a move to another project renumbers, and undo moves it back with its old number", async () => {
    const a = await s.project("AAA");
    const b = await s.project("BBB");
    await s.task(a.id);
    const t = await s.task(a.id); // AAA-2
    const { groupId } = await applyOps(db, s.ai, [{ op: "task.move", id: t.id, projectId: b.id }]);
    expect(await getTask(t.id)).toMatchObject({ projectId: b.id, number: 1 });
    await s.task(a.id); // AAA-3: the old number stays free
    const res = await undoGroup(db, s.owner, groupId);
    expect(res.ok).toBe(true);
    expect(await getTask(t.id)).toMatchObject({ projectId: a.id, number: 2 });
    if (!res.ok) return;
    expect((await undoGroup(db, s.owner, res.groupId)).ok).toBe(true); // redo puts it back at BBB-1
    expect(await getTask(t.id)).toMatchObject({ projectId: b.id, number: 1 });
  });

  it("a project's first task moved to a fresh project keeps its number through undo and redo (INB-1 ⇄ NEW-1)", async () => {
    const inb = await s.project("INB");
    const fresh = await s.project("NEW");
    const t = await s.task(inb.id);
    expect(t.ref).toBe("INB-1");
    const { groupId, results } = await applyOps(db, s.ai, [{ op: "task.move", id: t.id, projectId: fresh.id }]);
    expect(results[0]).toMatchObject({ ref: "NEW-1", number: 1 });
    const [row] = await s.rows(groupId);
    // number is logged whenever projectId changes, even when it is equal on both sides
    expect(row!.before).toEqual({ projectId: inb.id, number: 1 });
    expect(row!.after).toEqual({ projectId: fresh.id, number: 1 });

    // meanwhile both projects take new numbers; the moved-away numbers are never reused
    expect((await s.task(inb.id)).ref).toBe("INB-2");
    expect((await s.task(fresh.id)).ref).toBe("NEW-2");

    const undo = await undoGroup(db, s.owner, groupId); // no unique-constraint error
    if (!undo.ok) throw new Error("expected ok");
    expect(await getTask(t.id)).toMatchObject({ projectId: inb.id, number: 1 });
    const [undoRow] = await s.rows(undo.groupId);
    expect(undoRow!.after).toEqual({ projectId: inb.id, number: 1 });

    expect((await undoGroup(db, s.owner, undo.groupId)).ok).toBe(true); // redo
    expect(await getTask(t.id)).toMatchObject({ projectId: fresh.id, number: 1 });
    expect((await s.task(inb.id)).ref).toBe("INB-3");
  });

  it("a group that changes one field twice undoes without a false conflict", async () => {
    const p = await s.project("UNS");
    const t = await s.task(p.id, "A");
    const { groupId } = await applyOps(db, s.owner, [
      { op: "task.update", id: t.id, patch: { title: "B" } },
      { op: "task.update", id: t.id, patch: { title: "C" } },
    ]);
    expect((await undoGroup(db, s.owner, groupId)).ok).toBe(true);
    expect((await getTask(t.id)).title).toBe("A");
  });

  it("undoing a project create archives it, and redo unarchives it", async () => {
    const { groupId, results } = await applyOps(db, s.owner, [{ op: "project.create", key: "NEW", name: "New" }]);
    const id = (results[0] as { id: string }).id;
    const undo = await undoGroup(db, s.owner, groupId);
    if (!undo.ok) throw new Error("expected ok");
    const archived = (await db.select().from(projects).where(eq(projects.id, id)))[0]!;
    expect(archived.archivedAt).toBeInstanceOf(Date);
    await undoGroup(db, s.owner, undo.groupId);
    expect((await db.select().from(projects).where(eq(projects.id, id)))[0]!.archivedAt).toBeNull();
  });

  it("an agent can undo its own group but not a user's", async () => {
    const p = await s.project("UNS");
    const agent = s.agent([p.id]);
    const mine = await s.task(p.id, "agent's", agent);
    const users = await s.task(p.id, "user's");
    await expect(undoGroup(db, agent, users.groupId)).rejects.toEqual(code("forbidden"));
    expect((await undoGroup(db, agent, mine.groupId)).ok).toBe(true);
    const [row] = await db.select().from(activity).where(eq(activity.undoOf, mine.groupId));
    expect(row).toMatchObject({ actorType: "agent", actorId: (agent as { keyId: string }).keyId });
  });

  it("unknown, foreign and invisible groups are not_found; viewers are forbidden", async () => {
    await expect(undoGroup(db, s.owner, crypto.randomUUID())).rejects.toEqual(code("not_found"));
    await expect(undoGroup(db, s.owner, "not-a-uuid")).rejects.toEqual(code("not_found"));
    const other = await seed(db);
    const op = await other.project("OTH");
    const ot = await other.task(op.id);
    await expect(undoGroup(db, s.owner, ot.groupId)).rejects.toEqual(code("not_found"));
    const priv = await s.project("SEC", { private: true });
    const pt = await s.task(priv.id);
    await expect(undoGroup(db, s.member, pt.groupId)).rejects.toEqual(code("not_found"));
    await expect(undoGroup(db, s.agent([]), pt.groupId)).rejects.toEqual(code("not_found"));
    const pub = await s.project("PUB");
    const t = await s.task(pub.id);
    await expect(undoGroup(db, s.viewer, t.groupId)).rejects.toEqual(code("forbidden"));
  });
});
