import { afterAll, beforeAll, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import postgres from "postgres";
import { describePg, TEST_DATABASE_URL } from "../../../../packages/core/src/test-helpers/pg.js";
import { createDb, type DbHandle } from "../db/client.js";
import { migrate } from "../db/migrate.js";
import { agentKeys, briefDeliveries, memoryEntries } from "../db/schema.js";
import { getBrief, memoryUses } from "./brief.js";
import { importRepo } from "./import.js";
import { createBlock, createComment, createDecision } from "./notebook.js";
import { taskPage } from "./pages.js";
import { seed } from "./ops.test-util.js";

/**
 * The Notebook on real Postgres (N1, N2): the brief's "used in N briefs" (unnest over uuid[] through postgres-js), the
 * backlink regex (\\m…\\M word boundaries), concurrent repo imports under the lock (one copy of each fact).
 */
describePg("the notebook (real postgres)", () => {
  const dbName = `nb_${Math.random().toString(36).slice(2, 10)}`;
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

  it("imports idempotently (even two at once), briefs count memory use, and pages find backlinks", async () => {
    const s = await seed(h.db);
    const p = await s.project("ORB");
    const t = await s.task(p.id, "Move sign-in to passkeys");
    const other = await s.task(p.id, "Follow-up");
    const facts = { repo: "orbit-app", readme: "# Orbit\n\nOrbit is the mobile app for booking rooms.", commits: [{ subject: "Add passkeys", date: "2026-12-09" }], todos: [{ path: "apps/api/src/auth.ts", line: 4, text: "TODO counter" }], folders: ["apps"], instructions: ["Use pnpm, not npm."] };
    const now = new Date();
    await Promise.all([importRepo(h.db, s.owner, "ORB", facts, now), importRepo(h.db, s.owner, "ORB", facts, now)]);
    expect((await h.db.select().from(memoryEntries).where(eq(memoryEntries.projectId, p.id))).filter((m) => m.origin === "import")).toHaveLength(3);

    const agent = s.agent([p.id]) as Extract<ReturnType<typeof s.agent>, { type: "agent" }>;
    await h.db.insert(agentKeys).values({ keyId: agent.keyId, workspaceId: s.workspaceId, name: "Claude", secretHash: "x", projectIds: [p.id], scopes: ["tasks:read", "tasks:write"] });
    await createDecision(h.db, agent, { task: t.ref }, { statement: "Use @simplewebauthn/server" });
    await createComment(h.db, s.owner, { task: t.ref }, { body: "Email fallback first." });
    const b1 = await getBrief(h.db, agent, { task: t.ref, files: ["apps/api/src/auth.ts"], claudeMd: [], budget: 1500 }, new Date());
    expect(b1.deliveryId).toBeTruthy();
    expect(b1.items.map((i) => i.kind)).toEqual(["task", "decision", "rule", "rule", "rule", "comment"]);
    await getBrief(h.db, agent, { task: t.ref, files: [], claudeMd: [], budget: 1500 }, new Date());
    const uses = await memoryUses(h.db, p.id, new Date());
    expect([...uses.values()].sort()).toEqual([2, 2, 2]);
    expect((await h.db.select().from(briefDeliveries)).length).toBe(2);

    await createBlock(h.db, s.owner, { task: other.ref }, { section: "note", kind: "text", body: { text: `Blocked by ${t.ref} until passkeys ship.` } });
    await createBlock(h.db, s.owner, { task: other.ref }, { section: "note", kind: "text", body: { text: `Not ${t.ref}0 though.` } });
    const page = await taskPage(h.db, s.owner, t.ref, new Date());
    expect(page.backlinks.map((b) => b.text)).toEqual([`Blocked by ${t.ref} until passkeys ship.`]);
    expect(page.comments[0]!.readBy.map((r) => r.via)).toEqual(["brief"]);
  });
});
