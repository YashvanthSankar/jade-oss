import { readFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import postgres from "postgres";
import { describePg, TEST_DATABASE_URL } from "../../../../packages/core/src/test-helpers/pg.js";
import { createDb, type DbHandle } from "../db/client.js";
import { migrate } from "../db/migrate.js";
import { activity, tasks } from "../db/schema.js";
import { claimTask } from "../ops/agentTasks.js";
import { OpsError } from "../ops/errors.js";
import { seed } from "../ops/ops.test-util.js";
import { createAgentKey, verifyAgentKey } from "./keys.js";

const PEPPER = "p".repeat(32);

describePg("agents take tasks (real postgres)", () => {
  const dbName = `take_${Math.random().toString(36).slice(2, 10)}`;
  let admin: postgres.Sql;
  const handles: DbHandle[] = [];
  beforeAll(async () => {
    const url = new URL(TEST_DATABASE_URL!);
    url.pathname = `/${dbName}`;
    admin = postgres(TEST_DATABASE_URL!, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${dbName}`);
    // Separate handles (pools) per racer, so the claims really run on different connections at once.
    for (let i = 0; i < 6; i++) handles.push(await createDb(url.toString()));
    await migrate(handles[0]!);
  });
  afterAll(async () => {
    for (const h of handles) await h.close();
    await admin.unsafe(`drop database if exists ${dbName}`);
    await admin.end();
  });

  it("concurrent claims of one task by different agents: exactly one wins, the rest get 'claimed'", async () => {
    const db = handles[0]!.db;
    const s = await seed(db);
    const p = await s.project("UNS");
    for (let round = 0; round < 5; round++) {
      const t = await s.task(p.id, `race ${round}`);
      const actors = await Promise.all(
        handles.map(async (_, i) => {
          const { key } = await createAgentKey(db, s.workspaceId, { name: `agent-${round}-${i}`, projectIds: [p.id] }, { pepper: PEPPER, createdBy: s.owner.userId });
          return (await verifyAgentKey(db, `Bearer ${key}`, { pepper: PEPPER }))!;
        }),
      );
      const results = await Promise.allSettled(actors.map((a, i) => claimTask(handles[i]!.db, a, t.ref)));
      const won = results.flatMap((r, i) => (r.status === "fulfilled" ? [i] : []));
      expect(won).toHaveLength(1);
      for (const r of results) {
        if (r.status === "rejected") {
          expect(r.reason).toBeInstanceOf(OpsError);
          expect((r.reason as OpsError).details).toEqual({ code: "claimed" });
        }
      }
      const winner = actors[won[0]!]!;
      const rows = await db
        .select()
        .from(activity)
        .where(and(eq(activity.entityId, t.id), eq(activity.action, "update")));
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ actorType: "agent", actorId: winner.keyId, after: { assigneeAgentKeyId: winner.keyId, status: "in_progress" } });
    }
  });

  it("migration 0005 keeps the person where a task had both assignees, then refuses both", async () => {
    const db = handles[0]!.db;
    const s = await seed(db);
    const p = await s.project("MIG");
    const t = await s.task(p.id, "both");
    const { keyId } = await createAgentKey(db, s.workspaceId, { name: "m", projectIds: [p.id] }, { pepper: PEPPER, createdBy: s.owner.userId });
    // Back to before 0005: no constraint, a row with both set.
    await db.execute(sql`alter table tasks drop constraint tasks_one_assignee_ck`);
    await db.update(tasks).set({ assigneeUserId: s.owner.userId, assigneeAgentKeyId: keyId }).where(eq(tasks.id, t.id));
    const file = readFileSync(new URL("../../drizzle/0005_one_assignee.sql", import.meta.url), "utf8");
    for (const stmt of file.split("--> statement-breakpoint")) await db.execute(sql.raw(stmt));
    const [row] = await db.select().from(tasks).where(eq(tasks.id, t.id));
    expect(row).toMatchObject({ assigneeUserId: s.owner.userId, assigneeAgentKeyId: null });
    await expect(db.update(tasks).set({ assigneeAgentKeyId: keyId }).where(eq(tasks.id, t.id))).rejects.toThrow();
  });
});
