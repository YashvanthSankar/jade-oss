import { afterAll, beforeAll, expect, it } from "vitest";
import postgres from "postgres";
import { describePg, TEST_DATABASE_URL } from "../../../../packages/core/src/test-helpers/pg.js";
import { type Api, makeApi } from "../routes/routes.test-util.js";
import { type Msg, startWs, type WsHarness } from "./realtime.test-util.js";

// Real Postgres: concurrent writers on separate connections, and a real LISTEN connection that can be killed.
describePg("realtime (real postgres)", () => {
  const dbName = `rt_${Math.random().toString(36).slice(2, 10)}`;
  let admin: postgres.Sql;
  let api: Api;
  let ws: WsHarness;
  beforeAll(async () => {
    const url = new URL(TEST_DATABASE_URL!);
    url.pathname = `/${dbName}`;
    admin = postgres(TEST_DATABASE_URL!, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${dbName}`);
    api = await makeApi({ url: url.toString() });
    ws = await startWs(api);
  });
  afterAll(async () => {
    await ws?.close();
    await api?.h.close();
    await admin.unsafe(`drop database if exists ${dbName} with (force)`);
    await admin.end();
  });

  const feed = async (since: number) => (await api.get("owner", `/v1/changes?since=${since}&limit=500`)).body;

  it("20 concurrent changes reach two clients in strictly increasing activityId with no duplicates", async () => {
    const p = await api.project("ORD");
    const a = await ws.connect("owner");
    const b = await ws.connect("owner");
    const since = a.msgs[0].lastActivityId as number;
    const results = await Promise.all(Array.from({ length: 20 }, (_, i) => api.post("owner", "/v1/tasks", { projectId: p.id, title: `t${i}` })));
    expect(results.every((r) => r.status === 201 || r.status === 200)).toBe(true);
    const expected = (await feed(since)).changes.map((r: Msg) => r.activityId);
    expect(expected).toHaveLength(20);
    for (const c of [a, b]) {
      await c.waitChanges(20, 3000);
      await new Promise((r) => setTimeout(r, 100));
      const got = c.changes().map((r: Msg) => r.activityId);
      expect(got).toEqual(expected);
      for (let i = 1; i < got.length; i++) expect(got[i]).toBeGreaterThan(got[i - 1]);
    }
  });

  it("Review Focus 5 on real Postgres: disconnect, 3 changes, reconnect gives exactly 3 rows", async () => {
    const p = await api.project("RF5");
    const a = await ws.connect("owner");
    const cursor = a.msgs[0].lastActivityId as number;
    await a.close();
    for (const title of ["one", "two", "three"]) await api.task(p.id, title);
    const page = await feed(cursor);
    expect(page.changes).toHaveLength(3);
    const b = await ws.connect("owner", cursor);
    expect(b.changes()).toEqual(page.changes);
  });

  it("survives the LISTEN connection being killed: re-listens and catches clients up", async () => {
    const p = await api.project("LIS");
    const c = await ws.connect("owner");
    const killed = await admin.unsafe(
      `select pg_terminate_backend(pid) as ok from pg_stat_activity where datname = $1 and query ilike 'listen%'`,
      [dbName],
    );
    expect(killed.length).toBe(1);
    // Written while the listener may be down; its NOTIFY can be lost, the re-listen catch-up finds it.
    await api.task(p.id, "during");
    await c.waitChanges(1, 5000);
    await api.task(p.id, "after");
    await c.waitChanges(2, 5000);
    expect(c.changes().map((r: Msg) => r.entity.title)).toEqual(["during", "after"]);
  });
});
