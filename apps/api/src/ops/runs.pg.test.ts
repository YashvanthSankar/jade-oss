import { readFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it } from "vitest";
import { and, eq, isNull, sql } from "drizzle-orm";
import postgres from "postgres";
import { describePg, TEST_DATABASE_URL } from "../../../../packages/core/src/test-helpers/pg.js";
import { createAgentKey, verifyAgentKey } from "../agents/keys.js";
import { createDb, type DbHandle } from "../db/client.js";
import { migrate } from "../db/migrate.js";
import { agentRuns, taskNotes, tasks } from "../db/schema.js";
import { claimTask } from "./agentTasks.js";
import { expireLeases, touchAgent } from "./runActions.js";
import { seed } from "./ops.test-util.js";

const PEPPER = "p".repeat(32);

/** Claim leases on real Postgres (Task 25): expiry racing claims and renewals, and the 0013 backfill. */
describePg("agent runs and claim leases (real postgres)", () => {
  const dbName = `runs_${Math.random().toString(36).slice(2, 10)}`;
  let admin: postgres.Sql;
  const handles: DbHandle[] = [];
  beforeAll(async () => {
    const url = new URL(TEST_DATABASE_URL!);
    url.pathname = `/${dbName}`;
    admin = postgres(TEST_DATABASE_URL!, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${dbName}`);
    for (let i = 0; i < 4; i++) handles.push(await createDb(url.toString()));
    await migrate(handles[0]!);
  });
  afterAll(async () => {
    for (const h of handles) await h.close();
    await admin.unsafe(`drop database if exists ${dbName}`);
    await admin.end();
  });

  const agentFor = async (db: DbHandle["db"], workspaceId: string, owner: string, name: string, projectId: string) => {
    const { key } = await createAgentKey(db, workspaceId, { name, projectIds: [projectId] }, { pepper: PEPPER, createdBy: owner });
    return (await verifyAgentKey(db, `Bearer ${key}`, { pepper: PEPPER }))!;
  };

  it("two workers expiring at once and a rival claim: one expiry, one system note, one winner", async () => {
    const db = handles[0]!.db;
    const s = await seed(db);
    const p = await s.project("LUM");
    const t = await s.task(p.id, "Compress images");
    const c = await agentFor(db, s.workspaceId, s.owner.userId, "Claude · lumen-site", p.id);
    const d = await agentFor(db, s.workspaceId, s.owner.userId, "Codex · lumen-site", p.id);
    const start = new Date();
    await claimTask(db, c, t.ref, { now: start });
    const late = new Date(start.getTime() + 121 * 60_000);
    const results = await Promise.allSettled([expireLeases(handles[1]!.db, late), expireLeases(handles[2]!.db, late), claimTask(handles[3]!.db, d, t.ref, { now: late })]);
    expect(results.every((r) => r.status === "fulfilled")).toBe(true);
    const runs = await db.select().from(agentRuns).where(eq(agentRuns.taskId, t.id));
    expect(runs.filter((r) => r.agentKeyId === c.keyId).map((r) => r.outcome)).toEqual(["expired"]);
    expect(runs.filter((r) => r.agentKeyId === d.keyId && !r.endedAt)).toHaveLength(1);
    const notes = await db.select().from(taskNotes).where(and(eq(taskNotes.taskId, t.id), eq(taskNotes.kind, "system")));
    expect(notes).toHaveLength(1);
    const [row] = await db.select().from(tasks).where(eq(tasks.id, t.id));
    expect(row).toMatchObject({ assigneeAgentKeyId: d.keyId, status: "in_progress" });
  });

  it("a renewal that lands first keeps the claim", async () => {
    const db = handles[0]!.db;
    const s = await seed(db);
    const p = await s.project("ORB");
    const t = await s.task(p.id, "Renew me");
    const a = await agentFor(db, s.workspaceId, s.owner.userId, "Claude · orbit-app", p.id);
    const start = new Date();
    await claimTask(db, a, t.ref, { now: start });
    await touchAgent(handles[1]!.db, a, t.id, new Date(start.getTime() + 100 * 60_000));
    expect(await expireLeases(handles[2]!.db, new Date(start.getTime() + 125 * 60_000))).toBe(0);
    const [r] = await db.select().from(agentRuns).where(and(eq(agentRuns.taskId, t.id), isNull(agentRuns.endedAt)));
    expect(r!.state).toBe("working");
  });

  it("migration 0013's backfill turns today's claims into live runs, once", async () => {
    const db = handles[0]!.db;
    const s = await seed(db);
    const p = await s.project("HOM");
    const t = await s.task(p.id, "Held before 0013");
    const a = await agentFor(db, s.workspaceId, s.owner.userId, "Claude · home", p.id);
    // A claim as the old api left it: assigned and in progress, with no run.
    await db.update(tasks).set({ assigneeAgentKeyId: a.keyId, status: "in_progress" }).where(eq(tasks.id, t.id));
    const file = readFileSync(new URL("../../drizzle/0013_agent_runs.sql", import.meta.url), "utf8");
    const backfill = file.slice(file.indexOf("INSERT INTO \"agent_runs\""));
    await db.execute(sql.raw(backfill));
    await db.execute(sql.raw(backfill));
    const runs = await db.select().from(agentRuns).where(eq(agentRuns.taskId, t.id));
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ agentKeyId: a.keyId, agentName: "Claude · home", state: "working", endedAt: null });
    expect(runs[0]!.leaseExpiresAt.getTime() - Date.now()).toBeGreaterThan(110 * 60_000);
  });
});
