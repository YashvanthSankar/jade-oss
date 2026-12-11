import { afterAll, beforeAll, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import postgres from "postgres";
import { describePg, TEST_DATABASE_URL } from "../../../../packages/core/src/test-helpers/pg.js";
import { MASTER_KEY } from "../auth/auth.test-util.js";
import { createDb, type DbHandle } from "../db/client.js";
import { migrate } from "../db/migrate.js";
import { webhookOutbox, webhooks } from "../db/schema.js";
import { applyOps } from "../ops/engine.js";
import { seed } from "../ops/ops.test-util.js";
import type { FetchFunction } from "../net/outbound.js";
import { type Api, makeApi } from "../routes/routes.test-util.js";
import { leaseHooks, startDeliveryLoop } from "./deliver.js";
import { MAX_HOOKS_PER_WORKSPACE, sealHeader, sealSecret } from "./hooks.js";
import { newSecret, verifySignature } from "./signing.js";

const master = Buffer.from(MASTER_KEY, "base64");

describePg("webhook delivery (real postgres)", () => {
  const dbName = `hooks_${Math.random().toString(36).slice(2, 10)}`;
  let admin: postgres.Sql;
  const handles: DbHandle[] = [];
  beforeAll(async () => {
    const url = new URL(TEST_DATABASE_URL!);
    url.pathname = `/${dbName}`;
    admin = postgres(TEST_DATABASE_URL!, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${dbName}`);
    // One pool per worker, so the workers really lease on different connections at once.
    for (let i = 0; i < 4; i++) handles.push(await createDb(url.toString()));
    await migrate(handles[0]!);
  });
  afterAll(async () => {
    for (const h of handles) await h.close();
    await admin.unsafe(`drop database if exists ${dbName}`);
    await admin.end();
  });

  async function setup(nHooks: number) {
    const db = handles[0]!.db;
    const s = await seed(db);
    const p = await s.project("UNS");
    const secrets = new Map<string, string>();
    for (let i = 0; i < nHooks; i++) {
      const secret = newSecret();
      const [h] = await db
        .insert(webhooks)
        .values({ workspaceId: s.workspaceId, url: `https://hook${i}.example.com/in`, events: ["task.created"], ...sealSecret(master, s.workspaceId, secret), ...sealHeader(master, s.workspaceId, null) })
        .returning();
      secrets.set(h!.url, secret);
    }
    return { db, s, p, secrets };
  }

  it("concurrent leases on separate connections never hand out the same hook (FOR UPDATE SKIP LOCKED)", async () => {
    const { s, p, db } = await setup(12);
    await applyOps(db, s.owner, [{ op: "task.create", projectId: p.id, title: "fan out" }]);
    const now = new Date();
    const got = await Promise.all(handles.map((h) => leaseHooks(h.db, 5, now)));
    const ids = got.flat().map((x) => x.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBe(12); // 4 workers × up to 5 each covers all 12 due hooks exactly once
  });

  it("four workers deliver every outbox row exactly once, one at a time per hook, signed", async () => {
    const { s, p, db, secrets } = await setup(5);
    const ops = Array.from({ length: 8 }, (_, i) => ({ op: "task.create" as const, projectId: p.id, title: `t${i}` }));
    await applyOps(db, s.owner, ops.slice(0, 4));
    await applyOps(db, s.owner, ops.slice(4));
    const hookIds = (await db.select({ id: webhooks.id }).from(webhooks).where(eq(webhooks.workspaceId, s.workspaceId))).map((r) => r.id);
    const total = (await db.select().from(webhookOutbox).where(inArray(webhookOutbox.webhookId, hookIds))).length;
    expect(total).toBe(40);

    const delivered: string[] = [];
    const inFlight = new Map<string, number>();
    let maxPerHook = 0;
    let badSig = 0;
    const transport: FetchFunction = async (input, init) => {
      const url = String(input);
      const n = (inFlight.get(url) ?? 0) + 1;
      inFlight.set(url, n);
      maxPerHook = Math.max(maxPerHook, n);
      const headers = init!.headers as Record<string, string>;
      if (!verifySignature(secrets.get(url)!, headers["jade-signature"], String(init!.body))) badSig++;
      await new Promise((r) => setTimeout(r, 5 + Math.random() * 15));
      delivered.push(headers["jade-delivery"]!);
      inFlight.set(url, inFlight.get(url)! - 1);
      return new Response("ok");
    };
    const resolve = async () => [{ address: "93.184.216.34", family: 4 }];
    const loops = handles.map((h) => startDeliveryLoop({ db: h.db, masterKey: master, nodeEnv: "production", resolve, transport }, { concurrency: 3, pollMs: 10 }));
    const deadline = Date.now() + 20_000;
    while (delivered.length < total && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
    await Promise.all(loops.map((l) => l.stop()));

    expect(delivered).toHaveLength(total);
    expect(new Set(delivered).size).toBe(total);
    expect(maxPerHook).toBe(1);
    expect(badSig).toBe(0);
    const rows = await db.select().from(webhookOutbox).where(inArray(webhookOutbox.webhookId, hookIds));
    expect(rows.every((r) => r.status === "delivered" && r.attempts === 1)).toBe(true);
    const leases = await db.select({ l: webhooks.leaseUntil }).from(webhooks).where(inArray(webhooks.id, hookIds));
    expect(leases.every((r) => r.l === null)).toBe(true);
  });
});

// Task 17b: the 20-hook cap is counted under the workspace lock, so creates racing on separate connections
// can't both pass it.
describePg("webhook routes (real postgres)", () => {
  const dbName = `hookcap_${Math.random().toString(36).slice(2, 10)}`;
  let admin: postgres.Sql;
  let api: Api;
  beforeAll(async () => {
    const url = new URL(TEST_DATABASE_URL!);
    url.pathname = `/${dbName}`;
    admin = postgres(TEST_DATABASE_URL!, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${dbName}`);
    api = await makeApi({ url: url.toString(), outbound: { resolve: async () => [{ address: "93.184.216.34", family: 4 }] } });
  });
  afterAll(async () => {
    await api?.h.close();
    await admin.unsafe(`drop database if exists ${dbName} with (force)`);
    await admin.end();
  });

  it("concurrent creates at 19 hooks: exactly one gets the last place", async () => {
    const make = () => api.post("owner", "/v1/webhooks", { url: "https://hooks.example.com/in", events: ["task.created"] });
    for (let i = 0; i < MAX_HOOKS_PER_WORKSPACE - 1; i++) expect((await make()).status).toBe(201);
    const tries = await Promise.all(Array.from({ length: 6 }, make));
    expect(tries.map((t) => t.status).sort()).toEqual([201, 400, 400, 400, 400, 400]);
    expect(await api.h.db.select().from(webhooks).where(eq(webhooks.workspaceId, api.workspaceId))).toHaveLength(MAX_HOOKS_PER_WORKSPACE);
  });
});
