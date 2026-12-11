import { afterAll, beforeAll, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import postgres from "postgres";
import { describePg, TEST_DATABASE_URL } from "../../../../packages/core/src/test-helpers/pg.js";
import { createDb, type DbHandle } from "../db/client.js";
import { migrate } from "../db/migrate.js";
import { activity } from "../db/schema.js";
import { applyOps } from "./engine.js";
import { undoGroup } from "./undo.js";
import { activitySince } from "./changes.js";
import { seed } from "./ops.test-util.js";

describePg("ops (real postgres)", () => {
  // Own database: other pg test files count rows (e.g. users) in the shared one and run in parallel.
  const dbName = `ops_${Math.random().toString(36).slice(2, 10)}`;
  let URL_OPS: string;
  let admin: postgres.Sql;
  let h: DbHandle;
  let reader: DbHandle;
  beforeAll(async () => {
    const url = new URL(TEST_DATABASE_URL!);
    url.pathname = `/${dbName}`;
    URL_OPS = url.toString();
    admin = postgres(TEST_DATABASE_URL!, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${dbName}`);
    h = await createDb(URL_OPS);
    await migrate(h);
    reader = await createDb(URL_OPS);
  });
  afterAll(async () => {
    await reader?.close();
    await h?.close();
    await admin.unsafe(`drop database if exists ${dbName}`);
    await admin.end();
  });

  it("NOTIFY fires once per applyOps with '<workspaceId>:<lastActivityId>'", async () => {
    const s = await seed(h.db);
    const p = await s.project("UNS");
    const listener = postgres(URL_OPS, { max: 1, onnotice: () => {} });
    const got: string[] = [];
    try {
      await listener.listen("jade", (payload) => got.push(payload));
      const { groupId } = await applyOps(h.db, s.owner, [
        { op: "task.create", projectId: p.id, title: "one" },
        { op: "task.create", projectId: p.id, title: "two" },
      ]);
      const lastId = (await s.rows(groupId)).at(-1)!.id;
      const t = (await s.rows(groupId))[0]!.entityId;
      const undo = await undoGroup(h.db, s.owner, groupId);
      if (!undo.ok) throw new Error("expected ok");
      const undoLast = (await s.rows(undo.groupId)).at(-1)!.id;
      await expect.poll(() => got.length, { timeout: 2000 }).toBe(2);
      await new Promise((r) => setTimeout(r, 100)); // nothing else arrives
      expect(got).toEqual([`${s.workspaceId}:${lastId}`, `${s.workspaceId}:${undoLast}`]);
      // a failed batch notifies nothing
      await applyOps(h.db, s.owner, [{ op: "task.update", id: t, patch: { title: "x" } }, { op: "task.delete", id: crypto.randomUUID() }]).catch(() => {});
      await new Promise((r) => setTimeout(r, 150));
      expect(got).toHaveLength(2);
    } finally {
      await listener.end();
    }
  });

  it("20 concurrent applyOps on one workspace: a polling reader sees every row once, in id order, none skipped", async () => {
    const s = await seed(h.db);
    // Each writer gets its own project and task, so no row lock orders the writers: only the
    // workspace advisory lock does. (Shared rows would serialize them and hide a missing lock.)
    const N = 20;
    const keys = Array.from({ length: N }, (_, i) => `R${String.fromCharCode(65 + i)}`);
    const ps = (await applyOps(h.db, s.owner, keys.map((key) => ({ op: "project.create" as const, key, name: key })))).results;
    const ts = (await applyOps(h.db, s.owner, ps.map((p) => ({ op: "task.create" as const, projectId: p.id, title: "seed" })))).results;
    const startCursor = (await s.rows()).at(-1)!.id;

    const seen: number[] = [];
    let writersDone = false;
    const poll = (async () => {
      let cursor = startCursor;
      for (;;) {
        const done = writersDone; // read before polling, so the last poll happens after every commit
        const batch = await activitySince(reader.db, s.owner, cursor, 7);
        for (const r of batch) seen.push(r.id);
        if (batch.length) cursor = batch.at(-1)!.id;
        else if (done) return;
        else await new Promise((r) => setTimeout(r, 1));
      }
    })();

    const writers = Array.from({ length: N }, (_, i) =>
      applyOps(h.db, s.owner, [
        { op: "task.create", projectId: ps[i]!.id, title: `w${i}` },
        { op: "task.update", id: ts[i]!.id, patch: { title: `t${i}` } },
        { op: "task.create", projectId: ps[i]!.id, title: `w${i}b` },
      ]),
    );
    await Promise.all(writers);
    writersDone = true;
    await poll;

    const final = (await h.db.select({ id: activity.id }).from(activity).where(eq(activity.workspaceId, s.workspaceId)).orderBy(activity.id))
      .map((r) => r.id)
      .filter((id) => id > startCursor);
    expect(final).toHaveLength(N * 3);
    expect(seen).toEqual(final); // every id exactly once, ascending, no gaps
  });
});
