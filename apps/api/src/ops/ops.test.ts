import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { createDb, type Db, type DbHandle } from "../db/client.js";
import { migrate } from "../db/migrate.js";
import { projects, tasks } from "../db/schema.js";
import { applyOps } from "./engine.js";
import { canReadProject, visibleProjectIds } from "./access.js";
import { activitySince } from "./changes.js";
import { OpsError } from "./errors.js";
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

describe("applyOps: tasks", () => {
  it("Inbox flow: first task in INB is number 1, ref INB-1, logged as a create with the full row", async () => {
    const inb = await s.project("INB");
    const { groupId, results } = await applyOps(db, s.owner, [{ op: "task.create", projectId: inb.id, title: "  Buy milk " }]);
    expect(results[0]).toMatchObject({ number: 1, ref: "INB-1", title: "Buy milk", status: "todo", projectId: inb.id });
    const [row] = await s.rows(groupId);
    expect(row).toMatchObject({ action: "create", entityType: "task", actorType: "user", actorId: s.owner.userId, before: null });
    expect(row!.after).toMatchObject({ id: (results[0] as { id: string }).id, number: 1, title: "Buy milk", deletedAt: null });
    expect(row!.after).not.toHaveProperty("ref");
    expect((await s.task(inb.id)).ref).toBe("INB-2");
  });

  it("an update logs only the changed fields; updatedAt is bumped but not recorded", async () => {
    const p = await s.project("UNS");
    const t = await s.task(p.id, "Old", s.owner, { priority: 1 });
    const [before] = await db.select().from(tasks).where(eq(tasks.id, t.id));
    await new Promise((r) => setTimeout(r, 5));
    const { groupId, results } = await applyOps(db, s.ai, [
      { op: "task.update", id: t.id, patch: { title: "New", priority: 1, due: "2026-12-23", labels: ["x"] } },
    ]);
    expect(results[0]).toMatchObject({ title: "New", due: "2026-12-23", labels: ["x"], ref: "UNS-1" });
    const [row] = await s.rows(groupId);
    expect(row).toMatchObject({ action: "update", actorType: "ai" });
    expect(row!.before).toEqual({ title: "Old", due: null, labels: [] });
    expect(row!.after).toEqual({ title: "New", due: "2026-12-23", labels: ["x"] });
    const [after] = await db.select().from(tasks).where(eq(tasks.id, t.id));
    expect(after!.updatedAt.getTime()).toBeGreaterThan(before!.updatedAt.getTime());
  });

  it("an update with no change writes no activity", async () => {
    const p = await s.project("UNS");
    const t = await s.task(p.id, "Same");
    const n = (await s.rows()).length;
    await applyOps(db, s.owner, [{ op: "task.update", id: t.id, patch: { title: "Same", status: "todo" } }]);
    expect(await s.rows()).toHaveLength(n);
  });

  it("a delete sets deletedAt (Trash), and restore clears it", async () => {
    const p = await s.project("UNS");
    const t = await s.task(p.id);
    const del = await applyOps(db, s.owner, [{ op: "task.delete", id: t.id }]);
    const deletedAt = (del.results[0] as { deletedAt: string }).deletedAt;
    expect(deletedAt).toEqual(expect.any(String));
    expect((await s.rows(del.groupId))[0]).toMatchObject({ action: "delete", before: { deletedAt: null }, after: { deletedAt } });
    const res = await applyOps(db, s.owner, [{ op: "task.restore", id: t.id }]);
    expect(res.results[0]).toMatchObject({ deletedAt: null });
    expect((await s.rows(res.groupId))[0]).toMatchObject({ action: "restore", before: { deletedAt }, after: { deletedAt: null } });
  });

  it("a move to another project takes a new number there and logs projectId and number", async () => {
    const a = await s.project("AAA");
    const b = await s.project("BBB");
    await s.task(b.id);
    const t = await s.task(a.id);
    const { groupId, results } = await applyOps(db, s.owner, [{ op: "task.move", id: t.id, projectId: b.id, status: "in_progress" }]);
    expect(results[0]).toMatchObject({ projectId: b.id, number: 2, ref: "BBB-2", status: "in_progress" });
    const [row] = await s.rows(groupId);
    expect(row!.before).toEqual({ projectId: a.id, number: 1, status: "todo" });
    expect(row!.after).toEqual({ projectId: b.id, number: 2, status: "in_progress" });
  });

  it("a failed op in a batch rolls back the whole batch and writes no activity", async () => {
    const p = await s.project("UNS");
    const n = (await s.rows()).length;
    await expect(
      applyOps(db, s.owner, [
        { op: "task.create", projectId: p.id, title: "kept?" },
        { op: "task.update", id: crypto.randomUUID(), patch: { title: "x" } },
      ]),
    ).rejects.toEqual(code("not_found"));
    expect(await db.select().from(tasks).where(eq(tasks.projectId, p.id))).toHaveLength(0);
    expect(await s.rows()).toHaveLength(n);
    expect((await s.task(p.id)).number).toBe(1); // the number counter rolled back too
  });

  it("rejects invalid ops with a validation error and touches nothing", async () => {
    const p = await s.project("UNS");
    await expect(applyOps(db, s.owner, [{ op: "task.create", projectId: p.id, title: "" }])).rejects.toEqual(code("validation"));
    await expect(applyOps(db, s.owner, [{ op: "task.explode" } as never])).rejects.toBeInstanceOf(OpsError);
  });

  it("rejects the internal revert op from callers", async () => {
    const p = await s.project("UNS");
    const t = await s.task(p.id);
    const n = (await s.rows()).length;
    const revert = { op: "revert", entity: "task", id: t.id, set: { number: 99 } };
    await expect(applyOps(db, s.owner, [revert as never])).rejects.toEqual(code("validation"));
    expect(await s.rows()).toHaveLength(n);
  });

  it("stores due and start as real dates (YYYY-MM-DD end to end)", async () => {
    const p = await s.project("UNS");
    const t = await s.task(p.id, "Dated", s.owner, { due: "2026-12-23", start: "2026-12-01" });
    expect(t).toMatchObject({ due: "2026-12-23", start: "2026-12-01" });
    const [row] = await db.select().from(tasks).where(eq(tasks.id, t.id));
    expect(row).toMatchObject({ due: "2026-12-23", start: "2026-12-01" });
    const types = await db.execute(sql`select pg_typeof(due)::text as d, pg_typeof(start)::text as s from tasks where id = ${t.id}`);
    const r = ((types as unknown as { rows?: unknown[] }).rows ?? (types as unknown as unknown[]))[0];
    expect(r).toEqual({ d: "date", s: "date" });
  });

  it("checks parent and assignee belong to the workspace", async () => {
    const p = await s.project("UNS");
    const other = await seed(db);
    const op = await other.project("OTH");
    const foreign = await other.task(op.id);
    await expect(applyOps(db, s.owner, [{ op: "task.create", projectId: p.id, title: "x", parentId: foreign.id }])).rejects.toEqual(code("not_found"));
    await expect(
      applyOps(db, s.owner, [{ op: "task.create", projectId: p.id, title: "x", assigneeUserId: other.owner.userId }]),
    ).rejects.toEqual(code("validation"));
    const ok = await applyOps(db, s.owner, [{ op: "task.create", projectId: p.id, title: "x", assigneeUserId: s.member.userId }]);
    expect(ok.results[0]).toMatchObject({ assigneeUserId: s.member.userId });
  });
});

describe("applyOps: projects", () => {
  it("project.create logs a create; archive is an update on archivedAt; duplicate key is a conflict", async () => {
    const { groupId, results } = await applyOps(db, s.owner, [{ op: "project.create", key: "UNS", name: "Unsung" }]);
    const p = results[0] as { id: string };
    expect(p).toMatchObject({ key: "UNS", name: "Unsung", private: false, archivedAt: null });
    expect(p).not.toHaveProperty("nextTaskNumber");
    expect((await s.rows(groupId))[0]).toMatchObject({ action: "create", entityType: "project", before: null });
    const arch = await applyOps(db, s.owner, [{ op: "project.archive", id: p.id }]);
    const [row] = await s.rows(arch.groupId);
    expect(row).toMatchObject({ action: "update", before: { archivedAt: null } });
    expect(Object.keys(row!.after as object)).toEqual(["archivedAt"]);
    await expect(applyOps(db, s.owner, [{ op: "project.create", key: "UNS", name: "Again" }])).rejects.toEqual(code("conflict"));
  });
});

describe("access", () => {
  it("a viewer cannot write (forbidden, 403)", async () => {
    const p = await s.project("UNS");
    const err = await applyOps(db, s.viewer, [{ op: "task.create", projectId: p.id, title: "x" }]).catch((e) => e);
    expect(err).toBeInstanceOf(OpsError);
    expect(err.code).toBe("forbidden");
    await expect(applyOps(db, s.viewer, [{ op: "project.create", key: "VVV", name: "v" }])).rejects.toEqual(code("forbidden"));
  });

  it("a private project is invisible to non-members and visible to the owner and its members", async () => {
    const priv = await s.project("SEC", { private: true });
    const pub = await s.project("PUB");
    const t = await s.task(priv.id);
    await expect(applyOps(db, s.member, [{ op: "task.create", projectId: priv.id, title: "x" }])).rejects.toEqual(code("not_found"));
    await expect(applyOps(db, s.member, [{ op: "task.update", id: t.id, patch: { title: "x" } }])).rejects.toEqual(code("not_found"));
    await expect(applyOps(db, s.member, [{ op: "project.update", id: priv.id, patch: { name: "x" } }])).rejects.toEqual(code("not_found"));
    expect(await visibleProjectIds(db, s.member)).toEqual([pub.id]);
    const [privRow] = await db.select().from(projects).where(eq(projects.id, priv.id));
    expect(await canReadProject(db, s.member, privRow!)).toBe(false);
    expect((await activitySince(db, s.member, 0, 100)).map((r) => r.entityId)).toEqual([pub.id]);

    await s.addProjectMember(priv.id, s.member.userId);
    expect(await canReadProject(db, s.member, privRow!)).toBe(true);
    await applyOps(db, s.member, [{ op: "task.update", id: t.id, patch: { title: "now ok" } }]);
    expect((await visibleProjectIds(db, s.owner)).sort()).toEqual([priv.id, pub.id].sort());
  });

  it("a member who creates a private project can still see it", async () => {
    const p = await s.project("MINE", { private: true }, s.member);
    expect(await visibleProjectIds(db, s.member)).toContain(p.id);
    expect(await visibleProjectIds(db, s.viewer)).not.toContain(p.id);
  });

  it("another workspace's entities are not_found", async () => {
    const other = await seed(db);
    const op = await other.project("OTH");
    const ot = await other.task(op.id);
    await expect(applyOps(db, s.owner, [{ op: "task.create", projectId: op.id, title: "x" }])).rejects.toEqual(code("not_found"));
    await expect(applyOps(db, s.owner, [{ op: "task.delete", id: ot.id }])).rejects.toEqual(code("not_found"));
    await expect(applyOps(db, s.owner, [{ op: "project.archive", id: op.id }])).rejects.toEqual(code("not_found"));
  });

  it("an agent outside its projectIds gets not_found; without tasks:write gets forbidden; never project ops", async () => {
    const a = await s.project("AAA");
    const b = await s.project("BBB");
    const tb = await s.task(b.id);
    const agent = s.agent([a.id]);
    const { results, groupId } = await applyOps(db, agent, [{ op: "task.create", projectId: a.id, title: "from agent" }]);
    expect(results[0]).toMatchObject({ ref: "AAA-1" });
    expect((await s.rows(groupId))[0]).toMatchObject({ actorType: "agent", actorId: (agent as { keyId: string }).keyId });
    await expect(applyOps(db, agent, [{ op: "task.create", projectId: b.id, title: "x" }])).rejects.toEqual(code("not_found"));
    await expect(applyOps(db, agent, [{ op: "task.update", id: tb.id, patch: { title: "x" } }])).rejects.toEqual(code("not_found"));
    const ta = (results[0] as { id: string }).id;
    await expect(applyOps(db, agent, [{ op: "task.move", id: ta, projectId: b.id }])).rejects.toEqual(code("not_found"));

    const readOnly = s.agent([a.id], ["tasks:read"]);
    await expect(applyOps(db, readOnly, [{ op: "task.update", id: ta, patch: { title: "x" } }])).rejects.toEqual(code("forbidden"));
    await expect(applyOps(db, agent, [{ op: "project.create", key: "AGT", name: "x" }])).rejects.toEqual(code("forbidden"));
    await expect(applyOps(db, agent, [{ op: "project.update", id: a.id, patch: { name: "x" } }])).rejects.toEqual(code("forbidden"));
    expect(await visibleProjectIds(db, agent)).toEqual([a.id]);
  });

  it("an agent scoped to project A gets no project-B rows from activitySince", async () => {
    const a = await s.project("AAA");
    const b = await s.project("BBB");
    const ta = await s.task(a.id);
    const tb = await s.task(b.id);
    await applyOps(db, s.owner, [{ op: "task.update", id: tb.id, patch: { title: "B edit" } }]);
    const agent = s.agent([a.id], ["tasks:read"]);
    const rows = await activitySince(db, agent, 0, 100);
    expect(rows.map((r) => r.entityId)).toEqual([a.id, ta.id]);
  });
});

describe("activitySince", () => {
  it("returns rows after the cursor in id order, limited", async () => {
    const p = await s.project("UNS");
    await s.task(p.id, "1");
    await s.task(p.id, "2");
    const all = await activitySince(db, s.owner, 0, 100);
    expect(all.map((r) => r.action)).toEqual(["create", "create", "create"]);
    const ids = all.map((r) => r.id);
    expect([...ids].sort((x, y) => x - y)).toEqual(ids);
    expect(await activitySince(db, s.owner, ids[0]!, 1)).toEqual([all[1]]);
  });
});
