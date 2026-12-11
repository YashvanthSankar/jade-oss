import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ListenFn } from "../db/client.js";
import { type Api, makeApi } from "../routes/routes.test-util.js";
import { type Msg, startWs, type WsHarness } from "./realtime.test-util.js";

let api: Api;
let ws: WsHarness | null = null;
beforeEach(async () => {
  api = await makeApi();
});
afterEach(async () => {
  await ws?.close();
  ws = null;
  await api.h.close().catch(() => {});
});

const feed = async (who: "owner" | "member", since: number) => (await api.get(who, `/v1/changes?since=${since}&limit=500`)).body;
const ids = (rows: Msg[]) => rows.map((r) => r.activityId);

describe("upgrade", () => {
  beforeEach(async () => {
    ws = await startWs(api);
  });

  it("accepts the session cookie from the web origin", async () => {
    const c = await ws!.open("owner");
    expect(c.ws.readyState).toBe(c.ws.OPEN);
  });

  it("answers 401 without a valid session", async () => {
    expect(await ws!.refusal("anon")).toBe(401);
    expect(await ws!.refusal("anon", { headers: { cookie: "jade_session=not-a-real-token" } })).toBe(401);
  });

  it("answers 403 to a foreign or missing Origin, even with a valid session", async () => {
    expect(await ws!.refusal("owner", { origin: "https://evil.example.com" })).toBe(403);
    expect(await ws!.refusal("owner", { origin: null })).toBe(403);
  });

  it("accepts http://localhost:3000 outside production", async () => {
    const c = await ws!.open("owner", { origin: "http://localhost:3000" });
    expect(c.ws.readyState).toBe(c.ws.OPEN);
  });

  it("refuses Bearer upgrades (agents use REST and MCP)", async () => {
    expect(await ws!.refusal("anon", { headers: { authorization: "Bearer jade_live_abc_def" } })).toBe(401);
    expect(await ws!.refusal("owner", { headers: { authorization: "Bearer jade_live_abc_def" } })).toBe(401);
  });

  it("answers 404 to an upgrade on any other path", async () => {
    expect(await ws!.refusal("owner", { path: "/v1/ws" })).toBe(404);
  });
});

describe("upgrade in production", () => {
  it("refuses http://localhost:3000 when NODE_ENV is production", async () => {
    await api.h.close();
    api = await makeApi({ nodeEnv: "production" });
    ws = await startWs(api);
    expect(await ws.refusal("owner", { origin: "http://localhost:3000" })).toBe(403);
    expect((await ws.open("owner")).ws.readyState).toBe(1);
  });
});

describe("protocol", () => {
  beforeEach(async () => {
    ws = await startWs(api);
  });

  it("answers hello with a first page, even when there is nothing new", async () => {
    const since = (await api.get("owner", "/v1/bootstrap")).body.lastActivityId;
    const c = await ws!.open("owner");
    c.hello(since);
    await c.waitMessages(1);
    expect(c.msgs[0]).toEqual({ type: "changes", changes: [], lastActivityId: since, hasMore: false });
  });

  it("memory and note rows go only to clients that ask for them in hello (tabs from before Task 24 don't)", async () => {
    const p = await api.project("ORB", { name: "Orbit" });
    const t = await api.task(p.id, "Timeline");
    const since = (await api.get("owner", "/v1/bootstrap")).body.lastActivityId;
    const old = await ws!.open("owner");
    old.hello(since);
    const now = await ws!.open("owner");
    now.send({ type: "hello", since, include: ["memory", "notes"] });
    await old.waitMessages(1);
    await now.waitMessages(1);
    await api.post("owner", "/v1/projects/ORB/memory", { kind: "gotcha", text: "The cache needs a warm-up run." });
    await api.post("owner", `/v1/tasks/${t.ref}/notes`, { text: "Looked at it." });
    await api.patch("owner", `/v1/tasks/${t.ref}`, { title: "Timeline, renamed" });
    await now.until(() => now.changes().some((r: Msg) => r.entityType === "task"), 2000, "the task row");
    await old.until(() => old.changes().some((r: Msg) => r.entityType === "task"), 2000, "the task row");
    expect(now.changes().map((r: Msg) => r.entityType)).toEqual(["memory", "note", "task"]);
    expect(old.changes().map((r: Msg) => r.entityType)).toEqual(["task"]);
  });

  it("a change made through REST reaches a connected client within 1 s, in the exact /v1/changes row shape", async () => {
    const p = await api.project("UNS");
    const c = await ws!.connect("owner");
    const since = c.msgs[0].lastActivityId;
    const started = Date.now();
    const t = await api.task(p.id, "Pushed");
    await c.waitChanges(1, 1000);
    expect(Date.now() - started).toBeLessThan(1000);
    const page = await feed("owner", since);
    expect(c.changes()).toEqual(page.changes);
    expect(c.changes()[0]).toMatchObject({ entityType: "task", entityId: t.id, action: "create", groupId: t.groupId, undoOf: null });
    expect(c.changes()[0].entity).toMatchObject({ id: t.id, ref: "UNS-1", title: "Pushed" });
    expect(c.changes()[0].actor).toEqual({ type: "user", id: api.ids.owner });
    expect(c.msgs.at(-1)).toMatchObject({ type: "changes", lastActivityId: page.lastActivityId, hasMore: false });
  });

  it("an undo reaches connected clients like any other change", async () => {
    const p = await api.project("UNS");
    const t = await api.task(p.id, "Oops");
    const c = await ws!.connect("owner");
    const r = await api.post("owner", `/v1/undo/${t.groupId}`);
    expect(r.status).toBe(200);
    await c.waitChanges(1);
    const [row] = c.changes();
    expect(row).toMatchObject({ entityType: "task", entityId: t.id, action: "delete", undoOf: t.groupId });
  });

  it("Review Focus 5: disconnect, 3 changes, reconnect; changes?since gives exactly those 3 rows, and so does the hello catch-up", async () => {
    const p = await api.project("UNS");
    const a = await ws!.connect("owner");
    await api.task(p.id, "before");
    await a.waitChanges(1);
    const cursor = a.msgs.at(-1).lastActivityId as number;
    await a.close();

    await api.task(p.id, "one");
    await api.task(p.id, "two");
    await api.task(p.id, "three");

    const page = await feed("owner", cursor);
    expect(page.changes).toHaveLength(3);
    expect(page.changes.map((r: Msg) => r.entity.title)).toEqual(["one", "two", "three"]);

    const b = await ws!.connect("owner", cursor);
    expect(b.changes()).toEqual(page.changes);
    expect(b.msgs.at(-1).lastActivityId).toBe(page.lastActivityId);
    // Nothing more arrives afterwards (no duplicates from a late NOTIFY).
    await new Promise((r) => setTimeout(r, 150));
    expect(b.changes()).toHaveLength(3);
  });

  it("catches up in pages, in order, then goes live", async () => {
    await ws!.close();
    ws = await startWs(api, { pageSize: 2 });
    const p = await api.project("UNS");
    const since = (await api.get("owner", "/v1/bootstrap")).body.lastActivityId;
    for (const title of ["a", "b", "c", "d", "e"]) await api.task(p.id, title);
    const c = await ws.open("owner");
    c.hello(since);
    await c.waitChanges(5);
    const pages = c.msgs.filter((m) => m.type === "changes");
    expect(pages.map((m) => m.changes.length)).toEqual([2, 2, 1]);
    expect(pages.map((m) => m.hasMore)).toEqual([true, true, false]);
    expect(c.changes()).toEqual((await feed("owner", since)).changes);
    await api.task(p.id, "live");
    await c.waitChanges(6);
    expect(c.changes()[5].entity.title).toBe("live");
  });

  it("20 rapid changes arrive in strictly increasing activityId with no duplicates", async () => {
    const p = await api.project("UNS");
    const c = await ws!.connect("owner");
    const since = c.msgs[0].lastActivityId;
    await Promise.all(Array.from({ length: 20 }, (_, i) => api.task(p.id, `t${i}`)));
    await c.waitChanges(20, 3000);
    await new Promise((r) => setTimeout(r, 100));
    const got = ids(c.changes());
    expect(got).toHaveLength(20);
    expect(got).toEqual([...got].sort((x, y) => x - y));
    expect(new Set(got).size).toBe(20);
    expect(got).toEqual(ids((await feed("owner", since)).changes));
  });

  it("answers ping with pong", async () => {
    const c = await ws!.connect("owner");
    c.send({ type: "ping" });
    await c.until(() => c.msgs.some((m) => m.type === "pong"));
  });

  it("closes with 1008 on a malformed hello", async () => {
    const c = await ws!.open("owner");
    c.send({ type: "hello", since: -1 });
    expect((await c.closed).code).toBe(1008);
    const d = await ws!.open("owner");
    d.send("not json");
    expect((await d.closed).code).toBe(1008);
  });

  it("ignores a second hello", async () => {
    const p = await api.project("UNS");
    const c = await ws!.connect("owner");
    c.hello(0);
    await api.task(p.id, "x");
    await c.waitChanges(1);
    await new Promise((r) => setTimeout(r, 100));
    expect(c.changes()).toHaveLength(1);
  });
});

describe("visibility", () => {
  beforeEach(async () => {
    ws = await startWs(api);
  });

  it("a member gets nothing about a private project they can't see", async () => {
    const m = await ws!.connect("member");
    const sec = await api.project("SEC", { private: true });
    await api.task(sec.id, "Secret");
    const pub = await api.project("PUB");
    await m.waitChanges(1);
    await new Promise((r) => setTimeout(r, 100));
    expect(m.changes().map((r: Msg) => r.entityId)).toEqual([pub.id]);
    expect(JSON.stringify(m.msgs)).not.toContain("Secret");
  });

  it("a project made private sends that member a tombstone", async () => {
    const pub = await api.project("PUB");
    const t = await api.task(pub.id, "Was visible");
    const m = await ws!.connect("member");
    const r = await api.patch("owner", `/v1/projects/${pub.id}`, { private: true });
    expect(r.status).toBe(200);
    await m.waitChanges(1);
    const [row] = m.changes();
    expect(row).toMatchObject({ entityType: "project", entityId: pub.id, gone: true, entity: null });
    expect(JSON.stringify(m.msgs)).not.toContain("Was visible");
    // Later changes inside it stay hidden.
    await api.patch("owner", `/v1/tasks/${t.id}`, { title: "Now secret" });
    await new Promise((r) => setTimeout(r, 150));
    expect(m.changes()).toHaveLength(1);
  });
});

describe("session and liveness", () => {
  it("a session revoked by logout closes the socket with 4401 within the re-check interval", async () => {
    ws = await startWs(api, { recheckMs: 100 });
    const c = await ws.connect("owner");
    const out = await api.post("owner", "/v1/auth/logout");
    expect(out.status).toBeLessThan(300);
    const started = Date.now();
    const closed = await c.closed;
    expect(closed.code).toBe(4401);
    expect(Date.now() - started).toBeLessThan(400);
  });

  it("a session still valid keeps the socket open across re-checks", async () => {
    ws = await startWs(api, { recheckMs: 50 });
    const c = await ws.connect("owner");
    await new Promise((r) => setTimeout(r, 250));
    expect(c.ws.readyState).toBe(c.ws.OPEN);
  });

  it("drops a client after 2 missed pongs, and keeps one that answers", async () => {
    ws = await startWs(api, { heartbeatMs: 40 });
    const deaf = await ws.open("owner", { autoPong: false });
    const live = await ws.open("owner");
    const started = Date.now();
    await deaf.closed;
    expect(Date.now() - started).toBeLessThan(400);
    expect(live.ws.readyState).toBe(live.ws.OPEN);
  });

  it("a client too far behind is closed with 1013 and the hub stops reading for it", async () => {
    ws = await startWs(api, { maxBufferedBytes: -1 }); // every send finds the buffer "full"
    const c = await ws.open("owner");
    c.hello(0);
    expect((await c.closed).code).toBe(1013);
    expect(c.msgs).toEqual([]);
    expect(ws.rt.hub.size).toBe(0);
  });

  it("closes a socket that never says hello", async () => {
    ws = await startWs(api, { helloTimeoutMs: 80 });
    const c = await ws.open("owner");
    expect((await c.closed).code).toBe(1008);
  });
});

describe("LISTEN connection", () => {
  it("survives the LISTEN connection dropping: it re-listens and catches clients up", async () => {
    // A listen wrapper that can lose notifications (connection down) and then re-establish.
    let down = false;
    let relisten: (() => void) | undefined;
    const listen: ListenFn = (channel, onNotify, onListen) => {
      if (channel === "jade") relisten = onListen; // the change feed's channel (jade_access is listened to as well)
      return api.h.listen(channel, (p) => !down && onNotify(p), onListen);
    };
    ws = await startWs(api, { listen });
    const p = await api.project("UNS");
    const c = await ws.connect("owner");

    down = true;
    await api.task(p.id, "while down");
    await new Promise((r) => setTimeout(r, 150));
    expect(c.changes()).toHaveLength(0);

    down = false;
    relisten!();
    await c.waitChanges(1);
    expect(c.changes()[0].entity.title).toBe("while down");
    await api.task(p.id, "after");
    await c.waitChanges(2);
    expect(c.changes().map((r: Msg) => r.entity.title)).toEqual(["while down", "after"]);
  });

  it("ignores malformed and foreign-workspace notifications", async () => {
    let notify: ((p: string) => void) | undefined;
    const listen: ListenFn = (channel, onNotify, onListen) => {
      notify = onNotify;
      return api.h.listen(channel, onNotify, onListen);
    };
    ws = await startWs(api, { listen });
    const c = await ws.connect("owner");
    notify!("garbage");
    notify!(`${crypto.randomUUID()}:99`);
    notify!(`${api.workspaceId}:not-a-number`);
    await new Promise((r) => setTimeout(r, 100));
    expect(c.ws.readyState).toBe(c.ws.OPEN);
    expect(c.changes()).toHaveLength(0);
  });
});
