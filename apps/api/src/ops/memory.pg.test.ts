import { afterAll, beforeAll, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import postgres from "postgres";
import { describePg, TEST_DATABASE_URL } from "../../../../packages/core/src/test-helpers/pg.js";
import { createDb, type DbHandle } from "../db/client.js";
import { migrate } from "../db/migrate.js";
import { memoryEntries } from "../db/schema.js";
import { checkpointTask, remember } from "./memoryActions.js";
import { duplicatePairs, listMemory, memoryPack, projectFor, resumePacket, reviewList } from "./memoryQueries.js";
import { seed } from "./ops.test-util.js";

/**
 * Project memory on real Postgres (Task 24): pg_trgm similarity, full-text search, the duplicate pairs (raw SQL
 * through postgres-js, whose rows come back differently from PGlite's) and concurrent remembers under the lock.
 */
describePg("project memory (real postgres)", () => {
  const dbName = `mem_${Math.random().toString(36).slice(2, 10)}`;
  let admin: postgres.Sql;
  let h: DbHandle;
  beforeAll(async () => {
    const url = new URL(TEST_DATABASE_URL!);
    url.pathname = `/${dbName}`;
    admin = postgres(TEST_DATABASE_URL!, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${dbName}`);
    h = await createDb(url.toString());
    await migrate(h);
  });
  afterAll(async () => {
    await h?.close();
    await admin.unsafe(`drop database if exists ${dbName} with (force)`);
    await admin.end();
  });

  it("finds near-duplicates, searches by stems and close spellings, and two concurrent remembers save one", async () => {
    const s = await seed(h.db);
    const p = await s.project("ORB");
    // People as authors: seeded agent actors have no agent_keys row for the source column to point at.
    const agent = s.owner;
    const now = new Date();
    const first = await remember(h.db, agent, { project: "ORB", kind: "where", text: "Run the e2e suite with npm run e2e from the repo root." });
    expect(first.saved).toBe(true);
    const dup = await remember(h.db, agent, { project: "ORB", kind: "where", text: "Run the e2e suite with: npm run e2e (from the repo root)" });
    expect(dup.saved).toBe(false);
    expect(dup.similar[0]!.score).toBeGreaterThanOrEqual(0.6);
    await remember(h.db, agent, { project: "ORB", kind: "gotcha", text: "Deploying from a dirty tree breaks the release tag." });

    const project = await projectFor(h.db, s.owner, "orb");
    const search = async (q: string) => (await listMemory(h.db, s.owner, project, { q, now })).map((e) => e.kind);
    expect(await search("deploys")).toEqual(["gotcha"]); // English stemming: deploys → deploy
    expect(await search("e2e suite")).toEqual(["where"]);
    expect(await search("relase")).toEqual(["gotcha"]); // a close spelling

    // Two agents remembering the same thing at once: the lock makes the second see the first.
    const [a, b] = await Promise.all([
      remember(h.db, agent, { project: "ORB", kind: "fact", text: "Staging runs on the small server in the north region." }),
      remember(h.db, s.member, { project: "ORB", kind: "fact", text: "Staging runs on the small server in the north region!" }),
    ]);
    expect([a.saved, b.saved].sort()).toEqual([false, true]);

    // Forced duplicates pair up for review; numbers come back as numbers.
    const forced = await remember(h.db, agent, { project: "ORB", kind: "where", text: "Run the e2e suite with: npm run e2e (from the repo root)", allowSimilar: true });
    // A person's own "save anyway" counts as checked; an agent's doesn't. Make this one look like an agent's.
    expect(await duplicatePairs(h.db, [p.id])).toEqual([]);
    await h.db.update(memoryEntries).set({ confirmedAt: null }).where(eq(memoryEntries.id, forced.entry!.id));
    await h.db.update(memoryEntries).set({ confirmedAt: null }).where(eq(memoryEntries.id, first.entry!.id));
    const pairs = await duplicatePairs(h.db, [p.id]);
    expect(pairs).toHaveLength(1);
    expect(typeof pairs[0]!.score).toBe("number");
    expect((await reviewList(h.db, s.owner, now)).map((i) => i.reasons)).toEqual([["duplicate"], ["duplicate"]]);

    // A checkpoint with a decision, and the packet the next agent gets.
    const t = await s.task(p.id, "Ship it");
    const cp = await checkpointTask(h.db, s.owner, t.id, { done: "Built step 1.", next: "Build step 2.", decisions: ["Steps are one screen each on phones."] });
    expect(cp.remembered).toHaveLength(1);
    const packet = await resumePacket(h.db, s.owner, t.id, now);
    expect(packet.checkpoint!.id).toBe(cp.note.id);
    expect(packet.prompt).toContain("Next: Build step 2.");
    const pack = await memoryPack(h.db, s.owner, project, now);
    expect(pack.entries.map((e) => e.kind)).toEqual(["decision", "gotcha", "where", "where", "fact"]);
  });
});
