import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { activity, agentKeys, members, projectMembers, projects, users, workspaces } from "../db/schema.js";
import { parseEnv } from "../env.js";
import { createRateLimiter } from "../net/rateLimit.js";
import { type Api, makeApi } from "../routes/routes.test-util.js";
import { MASTER_KEY, PEPPER } from "../auth/auth.test-util.js";
import { createAgentKey, LEGACY_PREFIXES, verifyAgentKey } from "./keys.js";

let api: Api;
const apis: Api[] = [];
beforeEach(async () => {
  api = await makeApi();
  apis.push(api);
});
afterAll(async () => {
  for (const a of apis) await a.h.close().catch(() => {});
});

const opts = () => ({ pepper: PEPPER, now: () => api.clock.t });
const KEY_RE = /^jade_live_[a-z2-7]{16}_[A-Za-z0-9_-]{43}$/;

/** A request made with an agent key (no cookie, no Origin). */
const as = async (key: string, method: string, path: string, body?: unknown) => {
  const r = await api.req(path, { method, body, headers: { authorization: `Bearer ${key}` }, origin: null });
  const text = await r.text();
  return { status: r.status, body: text ? (JSON.parse(text) as any) : null, headers: r.headers }; // eslint-disable-line @typescript-eslint/no-explicit-any
};
const mk = (projectIds: string[], scopes?: string[]) =>
  createAgentKey(api.h.db, api.workspaceId, { name: "bot", projectIds, scopes: scopes as never }, { ...opts(), createdBy: api.ids.owner });

describe("env", () => {
  it("requires AGENT_KEY_PEPPER of at least 32 characters", () => {
    const base = { DATABASE_URL: "x", WEB_ORIGIN: "https://a.example.com", JADE_MASTER_KEY: MASTER_KEY };
    expect(() => parseEnv(base)).toThrow(/AGENT_KEY_PEPPER/);
    expect(() => parseEnv({ ...base, AGENT_KEY_PEPPER: "short" })).toThrow(/AGENT_KEY_PEPPER/);
    expect(parseEnv({ ...base, AGENT_KEY_PEPPER: "p".repeat(32) }).AGENT_KEY_PEPPER).toHaveLength(32);
  });
});

describe("keys", () => {
  it("creates jade_live_<keyId>_<secret> and verifies it (round trip)", async () => {
    const p = await api.project("AAA");
    const { key, keyId } = await mk([p.id]);
    expect(key).toMatch(KEY_RE);
    expect(key.startsWith(`jade_live_${keyId}_`)).toBe(true);
    const actor = await verifyAgentKey(api.h.db, `Bearer ${key}`, opts());
    expect(actor).toEqual({ type: "agent", keyId, workspaceId: api.workspaceId, projectIds: [p.id], scopes: ["tasks:read", "tasks:write"] });
  });
  it("keys made before the rename (the old `stw_live_` prefix) keep working, over REST too (Ruling 51)", async () => {
    const p = await api.project("AAA");
    const { key, keyId } = await mk([p.id]);
    expect(LEGACY_PREFIXES).toContain("stw_live_"); // rebrand:keep
    expect((await as(key, "GET", "/v1/projects")).status).toBe(200);
    for (const old of LEGACY_PREFIXES) {
      const legacy = key.replace(/^jade_live_/, old);
      expect(legacy).not.toBe(key);
      expect(await verifyAgentKey(api.h.db, `Bearer ${legacy}`, opts())).toEqual(await verifyAgentKey(api.h.db, `Bearer ${key}`, opts()));
      expect((await as(legacy, "GET", "/v1/projects")).status).toBe(200);
    }
    // Only those prefixes: anything else with the same id and secret is refused.
    const others = ["stw_test_", "steward_live_"]; // rebrand:keep
    for (const prefix of [...others, "jade_test_", "jade_", "live_"])
      expect(await verifyAgentKey(api.h.db, `Bearer ${prefix}${key.slice("jade_live_".length)}`, opts()), prefix).toBeNull();
    expect(key.startsWith(`jade_live_${keyId}_`)).toBe(true);
  });
  it("stores only an HMAC hash, never the secret", async () => {
    const p = await api.project("AAA");
    const { key, keyId } = await mk([p.id]);
    const [row] = await api.h.db.select().from(agentKeys).where(eq(agentKeys.keyId, keyId));
    const secret = key.slice(`jade_live_${keyId}_`.length);
    expect(row!.secretHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(row)).not.toContain(secret);
  });
  it("rejects a tampered secret, wrong keyId, malformed headers and a different pepper", async () => {
    const p = await api.project("AAA");
    const { key, keyId } = await mk([p.id]);
    const flip = key.slice(0, -1) + (key.endsWith("A") ? "B" : "A");
    expect(await verifyAgentKey(api.h.db, `Bearer ${flip}`, opts())).toBeNull();
    expect(await verifyAgentKey(api.h.db, `Bearer ${key.replace(keyId, "a".repeat(16))}`, opts())).toBeNull();
    for (const h of ["", "Bearer", "Bearer x", `Basic ${key}`, `Bearer ${key}x`, `Bearer ${key.slice(0, -1)}`, `bearer ${key}`.replace("bearer", "Bearer  ")])
      expect(await verifyAgentKey(api.h.db, h, opts()), h).toBeNull();
    expect(await verifyAgentKey(api.h.db, `Bearer ${key}`, { ...opts(), pepper: "z".repeat(40) })).toBeNull();
    expect(await verifyAgentKey(api.h.db, `Bearer ${key}`, opts())).not.toBeNull();
  });
  it("a revoked key no longer verifies", async () => {
    const p = await api.project("AAA");
    const { key, keyId } = await mk([p.id]);
    await api.h.db.update(agentKeys).set({ revokedAt: new Date() }).where(eq(agentKeys.keyId, keyId));
    expect(await verifyAgentKey(api.h.db, `Bearer ${key}`, opts())).toBeNull();
  });
  it("updates lastUsedAt at most once a minute", async () => {
    const p = await api.project("AAA");
    const { key, keyId } = await mk([p.id]);
    const last = async () => (await api.h.db.select().from(agentKeys).where(eq(agentKeys.keyId, keyId)))[0]!.lastUsedAt;
    expect(await last()).toBeNull();
    const t0 = new Date("2026-12-08T12:00:00Z");
    api.clock.t = t0;
    await verifyAgentKey(api.h.db, `Bearer ${key}`, opts());
    expect(await last()).toEqual(t0);
    api.clock.t = new Date(t0.getTime() + 30_000);
    await verifyAgentKey(api.h.db, `Bearer ${key}`, opts());
    expect(await last()).toEqual(t0);
    api.clock.t = new Date(t0.getTime() + 61_000);
    await verifyAgentKey(api.h.db, `Bearer ${key}`, opts());
    expect(await last()).toEqual(new Date(t0.getTime() + 61_000));
  });
  it("a failed verify logs nothing", async () => {
    const p = await api.project("AAA");
    const { key } = await mk([p.id]);
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    await verifyAgentKey(api.h.db, `Bearer ${key.slice(0, -2)}xx`, opts());
    await verifyAgentKey(api.h.db, `Bearer jade_live_${"a".repeat(16)}_${"b".repeat(43)}`, opts());
    await as(`${key.slice(0, -2)}xx`, "GET", "/v1/tasks");
    const logged = spies.flatMap((s) => s.mock.calls).flat().join(" ");
    spies.forEach((s) => s.mockRestore());
    expect(logged).toBe("");
  });
});

describe("agent requests", () => {
  it("an agent key reads and writes tasks of its project", async () => {
    const p = await api.project("AAA");
    const { key } = await mk([p.id]);
    const created = await as(key, "POST", "/v1/tasks", { projectId: p.id, title: "from agent" });
    expect(created.status).toBe(201);
    const list = await as(key, "GET", "/v1/tasks");
    expect(list.body.tasks.map((t: { title: string }) => t.title)).toEqual(["from agent"]);
    const feed = await api.get("owner", "/v1/changes");
    expect(feed.body.changes.at(-1).actor).toEqual({ type: "agent", id: expect.any(String) });
  });
  it("is limited to its projects: B's task is 404 and the list excludes B", async () => {
    const a = await api.project("AAA");
    const b = await api.project("BBB");
    const ta = await api.task(a.id, "in A");
    const tb = await api.task(b.id, "in B");
    const { key } = await mk([a.id]);
    expect((await as(key, "GET", `/v1/tasks/${tb.id}`)).status).toBe(404);
    expect((await as(key, "PATCH", `/v1/tasks/${tb.id}`, { title: "x" })).status).toBe(404);
    expect((await as(key, "GET", `/v1/tasks/${ta.id}`)).status).toBe(200);
    const list = await as(key, "GET", "/v1/tasks");
    expect(list.body.tasks.map((t: { id: string }) => t.id)).toEqual([ta.id]);
    expect((await as(key, "POST", "/v1/tasks", { projectId: b.id, title: "sneak" })).status).toBe(404);
  });
  it("GET /v1/projects and /v1/bootstrap show only the key's projects", async () => {
    const a = await api.project("AAA");
    const b = await api.project("BBB");
    await api.task(a.id);
    await api.task(b.id);
    const { key, keyId } = await mk([a.id]);
    const pr = await as(key, "GET", "/v1/projects");
    expect(pr.body.projects.map((p: { id: string }) => p.id)).toEqual([a.id]);
    const bs = await as(key, "GET", "/v1/bootstrap");
    expect(bs.status).toBe(200);
    expect(bs.body.projects.map((p: { id: string }) => p.id)).toEqual([a.id]);
    expect(bs.body.tasks).toHaveLength(1);
    expect(bs.body.me).toMatchObject({ id: keyId, name: "bot" });
    expect(bs.body.role).toBe("agent");
    const ch = await as(key, "GET", "/v1/changes");
    expect(JSON.stringify(ch.body)).not.toContain(b.id);
  });
  it("agents cannot change projects, and a key without tasks:write gets 403 on writes", async () => {
    const p = await api.project("AAA");
    const t = await api.task(p.id);
    const rw = await mk([p.id]);
    expect((await as(rw.key, "PATCH", `/v1/projects/${p.id}`, { name: "no" })).status).toBe(403);
    expect((await as(rw.key, "POST", "/v1/projects", { key: "NEW", name: "N" })).status).toBe(403);
    const ro = await mk([p.id], ["tasks:read"]);
    expect((await as(ro.key, "GET", "/v1/tasks")).status).toBe(200);
    expect((await as(ro.key, "POST", "/v1/tasks", { projectId: p.id, title: "x" })).status).toBe(403);
    expect((await as(ro.key, "PATCH", `/v1/tasks/${t.id}`, { title: "x" })).status).toBe(403);
    expect((await as(ro.key, "POST", "/v1/ops", { ops: [{ op: "task.update", id: t.id, patch: { title: "x" } }] })).status).toBe(403);
  });
  it("a key without tasks:read gets 403 on reads", async () => {
    const p = await api.project("AAA");
    const { key } = await mk([p.id], ["tasks:write"]);
    expect((await as(key, "GET", "/v1/tasks")).status).toBe(403);
    expect((await as(key, "GET", "/v1/bootstrap")).status).toBe(403);
  });
  it("a revoked key and a bad key get 401", async () => {
    const p = await api.project("AAA");
    const { key, keyId } = await mk([p.id]);
    expect((await as(key, "GET", "/v1/tasks")).status).toBe(200);
    expect((await api.del("owner", `/v1/agents/${keyId}`)).status).toBe(204);
    expect((await as(key, "GET", "/v1/tasks")).status).toBe(401);
    expect((await as("nonsense", "GET", "/v1/tasks")).status).toBe(401);
  });
  it("agents are 403 on setup, auth and agents routes", async () => {
    const p = await api.project("AAA");
    const { key } = await mk([p.id]);
    for (const [m, path, body] of [
      ["GET", "/v1/setup"], ["POST", "/v1/setup", {}], ["POST", "/v1/auth/login", {}], ["POST", "/v1/auth/logout", {}],
      ["GET", "/v1/auth/me"], ["GET", "/v1/agents"], ["POST", "/v1/agents", { name: "x", projectIds: [p.id] }], ["DELETE", "/v1/agents/abc"], ["PATCH", "/v1/agents/abc", { name: "x" }],
    ] as const)
      expect((await as(key, m, path, body)).status, `${m} ${path}`).toBe(403);
  });
  it("a request with both a session cookie and a Bearer key is 400", async () => {
    const p = await api.project("AAA");
    const { key } = await mk([p.id]);
    const r = await api.req("/v1/tasks", { cookie: api.cookies.owner, headers: { authorization: `Bearer ${key}` } });
    expect(r.status).toBe(400);
  });
  it("every data route still needs credentials", async () => {
    for (const [m, p] of [["GET", "/v1/bootstrap"], ["GET", "/v1/changes"], ["GET", "/v1/projects"], ["GET", "/v1/tasks"], ["GET", "/v1/trash"], ["POST", "/v1/ops"], ["POST", "/v1/undo/x"], ["GET", "/v1/agents"], ["POST", "/v1/agents"]] as const)
      expect((await api.call("anon", m, p, m === "POST" ? {} : undefined)).status, `${m} ${p}`).toBe(401);
  });
  it("limits each key to 120 requests a minute, with Retry-After; other keys are unaffected", async () => {
    const p = await api.project("AAA");
    const k1 = await mk([p.id]);
    const k2 = await mk([p.id]);
    api.clock.t = new Date();
    for (let i = 0; i < 120; i++) expect((await as(k1.key, "GET", "/v1/projects")).status).toBe(200);
    const over = await as(k1.key, "GET", "/v1/projects");
    expect(over.status).toBe(429);
    expect(Number(over.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    expect((await as(k2.key, "GET", "/v1/projects")).status).toBe(200);
    api.clock.t = new Date(api.clock.t.getTime() + 61_000);
    expect((await as(k1.key, "GET", "/v1/projects")).status).toBe(200);
  });
});

describe("rate limiter memory", () => {
  it("sweeps keys whose entries are older than the window", () => {
    let t = 1_000_000;
    const rl = createRateLimiter({ max: 5, windowMs: 60_000, now: () => new Date(t) });
    for (let i = 0; i < 1000; i++) rl.take(`agent:${i}`);
    expect(rl.size()).toBe(1000);
    t += 61_000;
    rl.take("agent:fresh");
    expect(rl.size()).toBe(1);
  });
});

describe("key management routes", () => {
  it("POST /v1/agents returns the key once; GET never shows key, secret or hash", async () => {
    const p = await api.project("AAA");
    const r = await api.post("owner", "/v1/agents", { name: "Unsung agent", projectIds: [p.id] });
    expect(r.status).toBe(201);
    expect(r.body.key).toMatch(KEY_RE);
    expect(r.body.agent).toMatchObject({ name: "Unsung agent", projectIds: [p.id], scopes: ["tasks:read", "tasks:write"], revokedAt: null, lastUsedAt: null });
    const secret = r.body.key.split("_").slice(3).join("_");
    const [row] = await api.h.db.select().from(agentKeys);
    for (const path of ["/v1/agents", "/v1/bootstrap"]) {
      const text = JSON.stringify((await api.get("owner", path)).body);
      expect(text).not.toContain(secret);
      expect(text).not.toContain(r.body.key);
      expect(text).not.toContain(row!.secretHash);
      expect(text).not.toMatch(/secretHash|secret_hash/);
    }
    const list = await api.get("owner", "/v1/agents");
    expect(list.body.agents).toHaveLength(1);
    expect(list.body.agents[0].keyId).toBe(r.body.agent.keyId);
  });
  it("validates the body and the scopes", async () => {
    const p = await api.project("AAA");
    for (const body of [{}, { name: "", projectIds: [p.id] }, { name: "x", projectIds: [] }, { name: "x", projectIds: ["nope"] }, { name: "x", projectIds: [p.id], scopes: ["admin"] }, { name: "x", projectIds: [p.id], scopes: [] }])
      expect((await api.post("owner", "/v1/agents", body)).status, JSON.stringify(body)).toBe(400);
    const ok = await api.post("owner", "/v1/agents", { name: "x", projectIds: [p.id], scopes: ["tasks:read", "docs:write"] });
    expect(ok.body.agent.scopes).toEqual(["tasks:read", "docs:write"]);
  });
  it("members can only give keys projects they can see; viewers get 403", async () => {
    const open = await api.project("OPN");
    const priv = await api.project("PRV", { private: true });
    expect((await api.post("member", "/v1/agents", { name: "m", projectIds: [open.id] })).status).toBe(201);
    expect((await api.post("member", "/v1/agents", { name: "m", projectIds: [priv.id] })).status).toBe(404);
    expect((await api.post("member", "/v1/agents", { name: "m", projectIds: [open.id, priv.id] })).status).toBe(404);
    expect((await api.post("viewer", "/v1/agents", { name: "v", projectIds: [open.id] })).status).toBe(403);
    expect((await api.get("viewer", "/v1/agents")).status).toBe(403);
    expect((await api.del("viewer", "/v1/agents/abc")).status).toBe(403);
  });
  it("members see and revoke only their own keys; the owner sees all", async () => {
    const p = await api.project("AAA");
    const own = (await api.post("owner", "/v1/agents", { name: "owner key", projectIds: [p.id] })).body.agent;
    const mem = (await api.post("member", "/v1/agents", { name: "member key", projectIds: [p.id] })).body.agent;
    expect((await api.get("member", "/v1/agents")).body.agents.map((a: { keyId: string }) => a.keyId)).toEqual([mem.keyId]);
    expect((await api.get("owner", "/v1/agents")).body.agents).toHaveLength(2);
    expect((await api.del("member", `/v1/agents/${own.keyId}`)).status).toBe(404);
    expect((await api.del("member", `/v1/agents/${mem.keyId}`)).status).toBe(204);
    expect((await api.del("owner", `/v1/agents/${own.keyId}`)).status).toBe(204);
    expect((await api.del("owner", `/v1/agents/${own.keyId}`)).status).toBe(204);
    expect((await api.del("owner", "/v1/agents/doesnotexist")).status).toBe(404);
    const list = (await api.get("owner", "/v1/agents")).body.agents;
    expect(list.every((a: { revokedAt: string | null }) => a.revokedAt)).toBe(true);
  });
});

describe("GET /v1/agents recent actions", () => {
  it("lists each key's last 3 writes, newest first, with the task's current ref and title", async () => {
    const p = await api.project("AAA");
    const r = await api.post("owner", "/v1/agents", { name: "Claude", projectIds: [p.id] });
    expect(r.body.agent.recent).toEqual([]);
    const key = r.body.key as string;
    const other = (await api.post("owner", "/v1/agents", { name: "Idle", projectIds: [p.id] })).body.agent;
    const t1 = (await as(key, "POST", "/v1/tasks", { projectId: p.id, title: "First" })).body.results[0];
    const t2 = (await as(key, "POST", "/v1/tasks", { projectId: p.id, title: "Second" })).body.results[0];
    await as(key, "PATCH", `/v1/tasks/${t1.id}`, { status: "done" });
    await as(key, "PATCH", `/v1/tasks/${t2.id}`, { title: "Second, renamed" });
    await api.patch("owner", `/v1/tasks/${t2.id}`, { priority: 4 }); // a person's write is not the agent's
    const list = (await api.get("owner", "/v1/agents")).body.agents as { keyId: string; recent: Record<string, unknown>[] }[];
    const mine = list.find((a) => a.keyId === r.body.agent.keyId)!;
    expect(mine.recent.map((x) => [x.action, x.ref, x.status, x.title])).toEqual([
      ["update", t2.ref, null, "Second, renamed"],
      ["update", t1.ref, "done", "First"],
      ["create", t2.ref, "todo", "Second, renamed"],
    ]);
    expect(mine.recent[0]!.fields).toEqual(["title"]);
    expect(typeof mine.recent[0]!.at).toBe("string");
    expect(list.find((a) => a.keyId === other.keyId)!.recent).toEqual([]);
  });

  it("hides the ref and title of a task the reader can no longer see", async () => {
    const p = await api.project("AAA");
    const r = await api.post("member", "/v1/agents", { name: "Claude", projectIds: [p.id] });
    await as(r.body.key, "POST", "/v1/tasks", { projectId: p.id, title: "Secret plan" });
    await api.patch("owner", `/v1/projects/${p.id}`, { private: true });
    const recent = (await api.get("member", "/v1/agents")).body.agents[0].recent;
    expect(recent).toHaveLength(1);
    expect(recent[0]).toMatchObject({ action: "create", ref: null, title: null });
    expect(JSON.stringify(recent)).not.toContain("Secret plan");
  });
});

describe("access follows the creator's current standing", () => {
  const mkBy = (who: "member" | "viewer" | "owner", projectIds: string[]) =>
    createAgentKey(api.h.db, api.workspaceId, { name: "bot", projectIds }, { ...opts(), createdBy: api.ids[who] });

  it("a project made private after creation drops out of a member's key", async () => {
    const p = await api.project("AAA");
    const q = await api.project("BBB");
    const t = await api.task(p.id);
    await api.task(q.id);
    const { key } = await mkBy("member", [p.id, q.id]);
    expect((await as(key, "GET", `/v1/tasks/${t.id}`)).status).toBe(200);
    await api.h.db.update(projects).set({ private: true }).where(eq(projects.id, p.id));
    expect((await as(key, "GET", `/v1/tasks/${t.id}`)).status).toBe(404);
    expect((await as(key, "PATCH", `/v1/tasks/${t.id}`, { title: "x" })).status).toBe(404);
    expect((await as(key, "POST", "/v1/tasks", { projectId: p.id, title: "x" })).status).toBe(404);
    expect((await as(key, "GET", "/v1/projects")).body.projects.map((x: { id: string }) => x.id)).toEqual([q.id]);
    expect((await as(key, "GET", "/v1/bootstrap")).body.tasks).toHaveLength(1);
  });
  it("an owner's key keeps private projects", async () => {
    const p = await api.project("AAA", { private: true });
    const t = await api.task(p.id);
    const { key } = await mkBy("owner", [p.id]);
    expect((await as(key, "GET", `/v1/tasks/${t.id}`)).status).toBe(200);
  });
  it("a key whose creator was deleted or removed from the workspace is dead (401)", async () => {
    const p = await api.project("AAA");
    const a = await mkBy("member", [p.id]);
    const b = await mkBy("viewer", [p.id]);
    expect((await as(a.key, "GET", "/v1/tasks")).status).toBe(200);
    await api.h.db.delete(members).where(eq(members.userId, api.ids.member!));
    expect((await as(a.key, "GET", "/v1/tasks")).status).toBe(401);
    await api.h.db.delete(users).where(eq(users.id, api.ids.viewer!)); // createdBy becomes null
    expect((await as(b.key, "GET", "/v1/tasks")).status).toBe(401);
  });
  it("a creator demoted to viewer leaves the key read-only", async () => {
    const p = await api.project("AAA");
    const t = await api.task(p.id);
    const { key } = await mkBy("member", [p.id]);
    expect((await as(key, "PATCH", `/v1/tasks/${t.id}`, { title: "ok" })).status).toBe(200);
    await api.h.db.update(members).set({ role: "viewer" }).where(eq(members.userId, api.ids.member!));
    expect((await as(key, "GET", `/v1/tasks/${t.id}`)).status).toBe(200);
    expect((await as(key, "PATCH", `/v1/tasks/${t.id}`, { title: "no" })).status).toBe(403);
  });
});

describe("hardening", () => {
  it("tasks:read is required on changes, trash and a single task", async () => {
    const p = await api.project("AAA");
    const t = await api.task(p.id);
    const { key } = await mk([p.id], ["tasks:write"]);
    for (const path of ["/v1/changes", "/v1/trash", `/v1/tasks/${t.id}`]) expect((await as(key, "GET", path)).status, path).toBe(403);
  });
  it("a project id from another workspace is 404 at key creation", async () => {
    const [w] = await api.h.db.insert(workspaces).values({ name: "Other" }).returning();
    const [op] = await api.h.db.insert(projects).values({ workspaceId: w!.id, key: "OTH", name: "Other", color: "#888888" }).returning();
    const r = await api.post("owner", "/v1/agents", { name: "x", projectIds: [op!.id] });
    expect(r.status).toBe(404);
  });
  it("accepts the Bearer scheme case-insensitively", async () => {
    const p = await api.project("AAA");
    const { key } = await mk([p.id]);
    expect(await verifyAgentKey(api.h.db, `bearer ${key}`, opts())).not.toBeNull();
  });
  it("skips the lastUsedAt write when it was updated within a minute", async () => {
    const p = await api.project("AAA");
    const { key, keyId } = await mk([p.id]);
    const t0 = new Date("2026-12-08T12:00:00Z");
    api.clock.t = t0;
    await verifyAgentKey(api.h.db, `Bearer ${key}`, opts());
    const spy = vi.spyOn(api.h.db, "update");
    api.clock.t = new Date(t0.getTime() + 10_000);
    await verifyAgentKey(api.h.db, `Bearer ${key}`, opts());
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
    expect((await api.h.db.select().from(agentKeys).where(eq(agentKeys.keyId, keyId)))[0]!.lastUsedAt).toEqual(t0);
  });
});

describe("edit a key (Ruling 47)", () => {
  const rows = (keyId: string) =>
    api.h.db
      .select()
      .from(activity)
      .where(and(eq(activity.entityType, "agent_key"), eq(activity.entityId, keyId)));

  it("the owner widens a key: the agent reaches the new project on its next request, and it is logged", async () => {
    const orb = await api.project("ORB");
    const lum = await api.project("LUM");
    const t = await api.task(lum.id, "In Lumen");
    const made = await api.post("owner", "/v1/agents", { name: "Claude · orbit-app", projectIds: [orb.id] });
    const { key } = made.body;
    const keyId = made.body.agent.keyId as string;
    expect(made.body.agent.canSee).toEqual([{ id: orb.id, key: "ORB" }]);
    expect((await as(key, "GET", `/v1/tasks/${t.id}`)).status).toBe(404);
    expect((await as(key, "POST", "/v1/tasks", { projectKey: "LUM", title: "x" })).status).toBe(404);

    const r = await api.patch("owner", `/v1/agents/${keyId}`, { projectIds: [orb.id, lum.id] });
    expect(r.status).toBe(200);
    expect(r.body.agent).toMatchObject({ keyId, name: "Claude · orbit-app", projectIds: [orb.id, lum.id], scopes: ["tasks:read", "tasks:write"] });
    expect(r.body.agent.canSee).toEqual([
      { id: orb.id, key: "ORB" },
      { id: lum.id, key: "LUM" },
    ]);
    // Same key, new reach: no re-issue.
    expect((await as(key, "GET", `/v1/tasks/${t.id}`)).status).toBe(200);
    expect((await as(key, "POST", "/v1/tasks", { projectKey: "LUM", title: "Hello from my agent" })).status).toBe(201);
    expect((await as(key, "GET", "/v1/projects")).body.projects.map((p: { key: string }) => p.key)).toEqual(["ORB", "LUM"]);
    const listed = (await api.get("owner", "/v1/agents")).body.agents.find((a: { keyId: string }) => a.keyId === keyId);
    expect(listed.canSee.map((p: { key: string }) => p.key)).toEqual(["ORB", "LUM"]);

    // Who changed which key's projects; nothing secret.
    const log = await rows(keyId);
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ actorType: "user", actorId: api.ids.owner, action: "update", before: { projectIds: [orb.id] }, after: { projectIds: [orb.id, lum.id] } });
    const secret = (key as string).slice(`jade_live_${keyId}_`.length);
    const [row] = await api.h.db.select().from(agentKeys).where(eq(agentKeys.keyId, keyId));
    expect(JSON.stringify(log)).not.toContain(secret);
    expect(JSON.stringify(log)).not.toContain(row!.secretHash);
    expect(JSON.stringify(r.body)).not.toContain(secret);
  });

  it("narrowing and read-only take effect at once; name, projects and scopes are each logged", async () => {
    const orb = await api.project("ORB");
    const lum = await api.project("LUM");
    const t = await api.task(lum.id);
    const made = await api.post("member", "/v1/agents", { name: "bot", projectIds: [orb.id, lum.id] });
    const { key } = made.body;
    const keyId = made.body.agent.keyId as string;
    expect((await as(key, "PATCH", `/v1/tasks/${t.id}`, { title: "ok" })).status).toBe(200);
    // The creator edits their own key.
    const r = await api.patch("member", `/v1/agents/${keyId}`, { name: "bot (read only)", projectIds: [lum.id], scopes: ["tasks:read"] });
    expect(r.status).toBe(200);
    expect(r.body.agent).toMatchObject({ name: "bot (read only)", projectIds: [lum.id], scopes: ["tasks:read"], canSee: [{ id: lum.id, key: "LUM" }] });
    expect((await as(key, "PATCH", `/v1/tasks/${t.id}`, { title: "no" })).status).toBe(403);
    expect((await as(key, "GET", `/v1/tasks/${t.id}`)).status).toBe(200);
    expect((await as(key, "GET", "/v1/projects")).body.projects.map((p: { key: string }) => p.key)).toEqual(["LUM"]);
    const [log] = await rows(keyId);
    expect(log).toMatchObject({
      actorId: api.ids.member,
      before: { name: "bot", projectIds: [orb.id, lum.id], scopes: ["tasks:read", "tasks:write"] },
      after: { name: "bot (read only)", projectIds: [lum.id], scopes: ["tasks:read"] },
    });
    // Sending what it already has changes and logs nothing.
    expect((await api.patch("member", `/v1/agents/${keyId}`, { projectIds: [lum.id], scopes: ["tasks:read"] })).status).toBe(200);
    expect(await rows(keyId)).toHaveLength(1);
  });

  it("owner or creator only: another member 404, a viewer 403, an agent key 403", async () => {
    const p = await api.project("ORB");
    const own = (await api.post("owner", "/v1/agents", { name: "owner key", projectIds: [p.id] })).body;
    const mem = (await api.post("member", "/v1/agents", { name: "member key", projectIds: [p.id] })).body;
    // A member can't see (or edit) the owner's key; the owner can edit the member's.
    expect((await api.patch("member", `/v1/agents/${own.agent.keyId}`, { name: "mine now" })).status).toBe(404);
    expect((await api.patch("owner", `/v1/agents/${mem.agent.keyId}`, { name: "renamed by owner" })).status).toBe(200);
    expect((await api.patch("viewer", `/v1/agents/${mem.agent.keyId}`, { name: "v" })).status).toBe(403);
    expect((await as(own.key, "PATCH", `/v1/agents/${own.agent.keyId}`, { projectIds: [p.id] })).status).toBe(403);
    expect((await as(mem.key, "PATCH", `/v1/agents/${mem.agent.keyId}`, { scopes: ["tasks:read", "tasks:write"] })).status).toBe(403);
    expect((await api.patch("owner", "/v1/agents/doesnotexist", { name: "x" })).status).toBe(404);
    const [o] = await api.h.db.select().from(agentKeys).where(eq(agentKeys.keyId, own.agent.keyId));
    expect(o!.name).toBe("owner key");
    expect(await rows(own.agent.keyId)).toHaveLength(0);
  });

  it("only projects the editor can see (404), a valid body (400), and never a revoked key (409)", async () => {
    const open = await api.project("OPN");
    const priv = await api.project("PRV", { private: true });
    const mem = (await api.post("member", "/v1/agents", { name: "m", projectIds: [open.id] })).body.agent;
    expect((await api.patch("member", `/v1/agents/${mem.keyId}`, { projectIds: [open.id, priv.id] })).status).toBe(404);
    const [w] = await api.h.db.insert(workspaces).values({ name: "Other" }).returning();
    const [other] = await api.h.db.insert(projects).values({ workspaceId: w!.id, key: "OTH", name: "Other", color: "#888888" }).returning();
    expect((await api.patch("owner", `/v1/agents/${mem.keyId}`, { projectIds: [other!.id] })).status).toBe(404);
    for (const body of [{}, { name: "" }, { projectIds: [] }, { projectIds: ["nope"] }, { scopes: [] }, { scopes: ["admin"] }, { name: "x", key: "jade_live_x" }])
      expect((await api.patch("owner", `/v1/agents/${mem.keyId}`, body)).status, JSON.stringify(body)).toBe(400);
    const [k] = await api.h.db.select().from(agentKeys).where(eq(agentKeys.keyId, mem.keyId));
    expect(k!.projectIds).toEqual([open.id]);
    expect((await api.del("owner", `/v1/agents/${mem.keyId}`)).status).toBe(204);
    const gone = await api.patch("owner", `/v1/agents/${mem.keyId}`, { name: "back" });
    expect(gone.status).toBe(409);
    expect(gone.body.code).toBe("revoked");
  });

  it("the owner can give a member's key a private project, but the key still reaches only what its creator sees", async () => {
    const open = await api.project("OPN");
    const priv = await api.project("PRV", { private: true });
    const t = await api.task(priv.id);
    const made = (await api.post("member", "/v1/agents", { name: "m", projectIds: [open.id] })).body;
    const r = await api.patch("owner", `/v1/agents/${made.agent.keyId}`, { projectIds: [open.id, priv.id] });
    expect(r.status).toBe(200);
    expect(r.body.agent.canSee.map((p: { key: string }) => p.key)).toEqual(["OPN"]);
    expect((await as(made.key, "GET", `/v1/tasks/${t.id}`)).status).toBe(404);
    // Once the member joins the project, the key reaches it on its next request.
    await api.addProjectMember(priv.id, "member");
    expect((await as(made.key, "GET", `/v1/tasks/${t.id}`)).status).toBe(200);
  });

  it("a key edit can't be undone or fed to the change feed", async () => {
    const p = await api.project("ORB");
    const q = await api.project("LUM");
    const mem = (await api.post("owner", "/v1/agents", { name: "m", projectIds: [p.id] })).body.agent;
    await api.patch("owner", `/v1/agents/${mem.keyId}`, { projectIds: [p.id, q.id] });
    const [log] = await rows(mem.keyId);
    expect((await api.post("owner", `/v1/undo/${log!.groupId}`, {})).status).toBe(404);
    const feed = await api.get("owner", "/v1/changes");
    expect(JSON.stringify(feed.body)).not.toContain(mem.keyId);
  });
});

describe("keys for all projects, including future ones (Task 17b)", () => {
  const keysOf = async (key: string) => ((await as(key, "GET", "/v1/projects")).body.projects as { key: string }[]).map((p) => p.key);

  it("a project made after the key is visible to it at once, with nothing to re-issue", async () => {
    await api.project("ORB");
    const made = await api.post("owner", "/v1/agents", { name: "Claude · orbit-app", allProjects: true });
    expect(made.status).toBe(201);
    const { key } = made.body;
    expect(made.body.agent).toMatchObject({ allProjects: true, projectIds: [] });
    // Every project the creator can see, the Inbox included.
    expect(made.body.agent.canSee.map((p: { key: string }) => p.key)).toEqual(["INB", "ORB"]);
    expect(await keysOf(key)).toEqual(["INB", "ORB"]);

    const lum = await api.project("LUM");
    const t = await api.task(lum.id, "Made after the key");
    expect(await keysOf(key)).toEqual(["INB", "ORB", "LUM"]);
    expect((await as(key, "GET", `/v1/tasks/${t.id}`)).status).toBe(200);
    expect((await as(key, "POST", "/v1/tasks", { projectKey: "LUM", title: "Hello from my agent" })).status).toBe(201);
    const listed = (await api.get("owner", "/v1/agents")).body.agents.find((a: { keyId: string }) => a.keyId === made.body.agent.keyId);
    expect(listed.allProjects).toBe(true);
    expect(listed.canSee.map((p: { key: string }) => p.key)).toEqual(["INB", "ORB", "LUM"]);
    // It can be given tasks in the new project too.
    const assignable = (await api.get("owner", "/v1/agents/assignable")).body.agents.find((a: { keyId: string }) => a.keyId === made.body.agent.keyId);
    expect(assignable.projectIds).toHaveLength(3);
    expect(assignable.projectIds).toContain(lum.id);
  });

  it("a project its creator loses access to is not visible to it", async () => {
    const open = await api.project("OPN");
    const priv = await api.project("PRV", { private: true });
    const t = await api.task(priv.id, "Secret");
    const made = (await api.post("member", "/v1/agents", { name: "m", allProjects: true })).body;
    // A member's all-projects key never sees what the member can't: the private project is out.
    expect(await keysOf(made.key)).toEqual(["INB", "OPN"]);
    expect((await as(made.key, "GET", `/v1/tasks/${t.id}`)).status).toBe(404);
    // The member joins the private project: the key reaches it on its next request.
    await api.addProjectMember(priv.id, "member");
    expect(await keysOf(made.key)).toEqual(["INB", "OPN", "PRV"]);
    expect((await as(made.key, "GET", `/v1/tasks/${t.id}`)).status).toBe(200);
    // ...and loses it with them.
    await api.h.db.delete(projectMembers).where(and(eq(projectMembers.projectId, priv.id), eq(projectMembers.userId, api.ids.member!)));
    expect(await keysOf(made.key)).toEqual(["INB", "OPN"]);
    expect((await as(made.key, "GET", `/v1/tasks/${t.id}`)).status).toBe(404);
    // A project made private later drops out too.
    expect((await api.patch("owner", `/v1/projects/${open.id}`, { private: true })).status).toBe(200);
    expect(await keysOf(made.key)).toEqual(["INB"]);
    // A creator who leaves the workspace takes the key with them.
    await api.h.db.delete(members).where(and(eq(members.workspaceId, api.workspaceId), eq(members.userId, api.ids.member!)));
    expect((await as(made.key, "GET", "/v1/projects")).status).toBe(401);
  });

  it("create: a list or all projects, not both and not neither (400)", async () => {
    const p = await api.project("ORB");
    for (const body of [
      { name: "x" },
      { name: "x", projectIds: [] },
      { name: "x", allProjects: false },
      { name: "x", allProjects: true, projectIds: [p.id] },
      { name: "x", allProjects: "yes" },
    ])
      expect((await api.post("owner", "/v1/agents", body)).status, JSON.stringify(body)).toBe(400);
    const listed = await api.post("owner", "/v1/agents", { name: "x", allProjects: false, projectIds: [p.id] });
    expect(listed.status).toBe(201);
    expect(listed.body.agent.allProjects).toBe(false);
  });

  it("edit: a list becomes all projects and back; each switch is logged; going back needs a list", async () => {
    const orb = await api.project("ORB");
    const lum = await api.project("LUM");
    const made = (await api.post("owner", "/v1/agents", { name: "bot", projectIds: [orb.id] })).body;
    const keyId = made.agent.keyId as string;
    const all = await api.patch("owner", `/v1/agents/${keyId}`, { allProjects: true });
    expect(all.status).toBe(200);
    expect(all.body.agent).toMatchObject({ allProjects: true, projectIds: [] });
    expect(all.body.agent.canSee.map((p: { key: string }) => p.key)).toEqual(["INB", "ORB", "LUM"]);
    expect(await keysOf(made.key)).toEqual(["INB", "ORB", "LUM"]);
    // Both at once, or back to a list without one, is refused and changes nothing.
    expect((await api.patch("owner", `/v1/agents/${keyId}`, { allProjects: true, projectIds: [orb.id] })).status).toBe(400);
    expect((await api.patch("owner", `/v1/agents/${keyId}`, { allProjects: false })).status).toBe(400);
    expect(await keysOf(made.key)).toEqual(["INB", "ORB", "LUM"]);
    // Sending projectIds alone to an all-projects key turns it back into a list key.
    const back = await api.patch("owner", `/v1/agents/${keyId}`, { projectIds: [lum.id] });
    expect(back.status).toBe(200);
    expect(back.body.agent).toMatchObject({ allProjects: false, projectIds: [lum.id] });
    expect(await keysOf(made.key)).toEqual(["LUM"]);
    const log = await api.h.db
      .select()
      .from(activity)
      .where(and(eq(activity.entityType, "agent_key"), eq(activity.entityId, keyId)))
      .orderBy(activity.id);
    expect(log.map((r) => [r.before, r.after])).toEqual([
      [{ allProjects: false, projectIds: [orb.id] }, { allProjects: true, projectIds: [] }],
      [{ allProjects: true, projectIds: [] }, { allProjects: false, projectIds: [lum.id] }],
    ]);
  });

  it("the owner switches a member's key to all projects: a private project the member can't see stays out (REST and MCP)", async () => {
    const open = await api.project("OPN");
    const priv = await api.project("PRV", { private: true });
    const t = await api.task(priv.id, "Secret");
    const made = (await api.post("member", "/v1/agents", { name: "m", projectIds: [open.id] })).body;
    const r = await api.patch("owner", `/v1/agents/${made.agent.keyId}`, { allProjects: true });
    expect(r.status).toBe(200);
    expect(r.body.agent.canSee.map((p: { key: string }) => p.key)).toEqual(["INB", "OPN"]);
    expect(await keysOf(made.key)).toEqual(["INB", "OPN"]);
    expect((await as(made.key, "GET", `/v1/tasks/${t.id}`)).status).toBe(404);
    // Over MCP too: list_projects and get_task.
    const mcp = async (name: string, args: Record<string, unknown>) => {
      const res = await api.req("/mcp", {
        method: "POST",
        body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
        headers: { authorization: `Bearer ${made.key}`, accept: "application/json, text/event-stream" },
        origin: null,
      });
      return JSON.parse(await res.text()).result as { isError?: boolean; structuredContent: Record<string, unknown> };
    };
    const listed = await mcp("list_projects", {});
    expect((listed.structuredContent.projects as { key: string }[]).map((p) => p.key)).toEqual(["INB", "OPN"]);
    const got = await mcp("get_task", { ref: t.ref });
    expect(got.isError).toBe(true);
    expect(got.structuredContent.error).toBe("not_found");
  });

  it("the database refuses a key for all projects that also keeps a list", async () => {
    const p = await api.project("ORB");
    const { keyId } = await createAgentKey(api.h.db, api.workspaceId, { name: "all", projectIds: [p.id], allProjects: true }, { ...opts(), createdBy: api.ids.owner });
    // The code drops the list itself...
    expect((await api.h.db.select().from(agentKeys).where(eq(agentKeys.keyId, keyId)))[0]!.projectIds).toEqual([]);
    // ...and the CHECK stops anything that doesn't.
    await expect(api.h.db.update(agentKeys).set({ projectIds: [p.id] }).where(eq(agentKeys.keyId, keyId))).rejects.toThrow();
  });
});

describe("a key's projects are never leaked to someone who can't see them", () => {
  it("GET and PATCH list only the projects the reader can see, and count the rest", async () => {
    const open = await api.project("OPN");
    const other = await api.project("OTH");
    const made = (await api.post("member", "/v1/agents", { name: "m", projectIds: [open.id, other.id] })).body.agent;
    expect(made).toMatchObject({ projectIds: [open.id, other.id], hiddenProjectCount: 0 });
    // The owner makes OTH private; the member isn't in it.
    expect((await api.patch("owner", `/v1/projects/${other.id}`, { private: true })).status).toBe(200);
    const listed = await api.get("member", "/v1/agents");
    const mine = listed.body.agents.find((a: { keyId: string }) => a.keyId === made.keyId);
    expect(mine).toMatchObject({ projectIds: [open.id], hiddenProjectCount: 1 });
    expect(JSON.stringify(listed.body)).not.toContain(other.id);
    const renamed = await api.patch("member", `/v1/agents/${made.keyId}`, { name: "m2" });
    expect(renamed.body.agent).toMatchObject({ name: "m2", projectIds: [open.id], hiddenProjectCount: 1 });
    expect(JSON.stringify(renamed.body)).not.toContain(other.id);
    // The owner sees everything.
    const owner = (await api.get("owner", "/v1/agents")).body.agents.find((a: { keyId: string }) => a.keyId === made.keyId);
    expect(owner).toMatchObject({ projectIds: [open.id, other.id], hiddenProjectCount: 0 });
  });
});

describe("a key's edit history (Task 28)", () => {
  it("lists who changed what and when, newest first, with creation and revocation; projects by key", async () => {
    const orb = await api.project("ORB");
    const lum = await api.project("LUM");
    const made = (await api.post("owner", "/v1/agents", { name: "Claude · orbit-app", projectIds: [orb.id] })).body;
    const keyId = made.agent.keyId as string;
    const empty = await api.get("owner", `/v1/agents/${keyId}/history`);
    expect(empty.status).toBe(200);
    expect(empty.body).toMatchObject({ keyId, created: { by: { type: "user", id: api.ids.owner, name: "Robin" } }, revokedAt: null, edits: [] });
    expect(Date.parse(empty.body.created.at)).not.toBeNaN();

    expect((await api.patch("owner", `/v1/agents/${keyId}`, { name: "Claude · orbit-web" })).status).toBe(200);
    expect((await api.patch("owner", `/v1/agents/${keyId}`, { projectIds: [orb.id, lum.id], scopes: ["tasks:read"] })).status).toBe(200);
    expect((await api.patch("owner", `/v1/agents/${keyId}`, { allProjects: true })).status).toBe(200);
    // A no-op edit logs nothing.
    expect((await api.patch("owner", `/v1/agents/${keyId}`, { allProjects: true })).status).toBe(200);
    expect((await api.del("owner", `/v1/agents/${keyId}`)).status).toBe(204);

    const h = (await api.get("owner", `/v1/agents/${keyId}/history`)).body;
    expect(h.revokedAt).not.toBeNull();
    expect(h.edits.map((e: { changes: unknown }) => e.changes)).toEqual([
      [
        { field: "allProjects", before: false, after: true },
        { field: "projects", before: ["ORB", "LUM"], after: [], hiddenBefore: 0, hiddenAfter: 0 },
      ],
      [
        { field: "projects", before: ["ORB"], after: ["ORB", "LUM"], hiddenBefore: 0, hiddenAfter: 0 },
        { field: "scopes", before: ["tasks:read", "tasks:write"], after: ["tasks:read"] },
      ],
      [{ field: "name", before: "Claude · orbit-app", after: "Claude · orbit-web" }],
    ]);
    for (const e of h.edits) expect(e.by).toEqual({ type: "user", id: api.ids.owner, name: "Robin" });
    // Never a secret or a hash.
    const text = JSON.stringify(h);
    expect(text).not.toContain(made.key);
    expect(text).not.toMatch(/hash|secret/i);
  });

  it("same reach as editing: the owner any key, a member their own; others 404, viewers and agents 403", async () => {
    const opn = await api.project("OPN");
    const priv = await api.project("PRV", { private: true });
    const mine = (await api.post("member", "/v1/agents", { name: "m", projectIds: [opn.id] })).body;
    const owners = (await api.post("owner", "/v1/agents", { name: "o", projectIds: [opn.id] })).body;
    expect((await api.get("member", `/v1/agents/${mine.agent.keyId}/history`)).status).toBe(200);
    expect((await api.get("owner", `/v1/agents/${mine.agent.keyId}/history`)).status).toBe(200);
    expect((await api.get("member", `/v1/agents/${owners.agent.keyId}/history`)).status).toBe(404);
    expect((await api.get("member", "/v1/agents/nosuchkey/history")).status).toBe(404);
    expect((await api.get("viewer", `/v1/agents/${mine.agent.keyId}/history`)).status).toBe(403);
    expect((await as(mine.key, "GET", `/v1/agents/${mine.agent.keyId}/history`)).status).toBe(403);
    // A private project the member can't see is counted, never named.
    expect((await api.patch("owner", `/v1/agents/${mine.agent.keyId}`, { projectIds: [opn.id, priv.id] })).status).toBe(200);
    const asMember = (await api.get("member", `/v1/agents/${mine.agent.keyId}/history`)).body;
    expect(asMember.edits[0].changes).toEqual([{ field: "projects", before: ["OPN"], after: ["OPN"], hiddenBefore: 0, hiddenAfter: 1 }]);
    expect(JSON.stringify(asMember)).not.toContain(priv.id);
    const asOwner = (await api.get("owner", `/v1/agents/${mine.agent.keyId}/history`)).body;
    expect(asOwner.edits[0].changes[0].after).toEqual(["OPN", "PRV"]);
  });
});
