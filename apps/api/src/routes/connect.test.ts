import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cookieOf, makeApp, peer } from "../auth/auth.test-util.js";
import { COOKIE, hashToken } from "../auth/sessions.js";
import { secretHash } from "../auth/secrets.js";
import { agentKeys, connectRequests, sessions, users } from "../db/schema.js";
import { type Api, makeApi } from "./routes.test-util.js";
import { CONNECT_STARTS_PER_HOUR, normalizeUserCode, sweepConnectRequests } from "./connect.js";

/**
 * `npx jadectl connect` (Task 35): device authorization. The CLI starts (no cookie, no Origin) and polls; a signed-in
 * owner or member approves on /connect; one key per tool comes back on exactly one poll.
 */

let api: Api;
let ip = 0;
const nextIp = () => `198.51.100.${++ip}`;
beforeAll(async () => {
  api = await makeApi();
});
afterAll(async () => {
  await api.h.close();
});

type J = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
/** The CLI's calls: no cookie and no Origin header, like Node's fetch. */
async function cli(a: { app: Api["app"] }, path: string, body: unknown, from = nextIp()) {
  const r = await a.app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }, peer(from));
  return { status: r.status, body: (await r.json()) as J, headers: r.headers };
}
const start = (tools = ["claude-code", "codex", "cursor"], a: { app: Api["app"] } = api) =>
  cli(a, "/v1/connect/start", { client_name: "jadectl", hostname: "sams-mbp", tools }).then((r) => {
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return r.body as { device_code: string; user_code: string; verification_url: string; expires_in: number; interval: number };
  });
const tick = (s: number, a: { clock: { t: Date } } = api) => {
  a.clock.t = new Date(a.clock.t.getTime() + s * 1000);
};
const poll = (deviceCode: string, a: { app: Api["app"] } = api) => cli(a, "/v1/connect/poll", { device_code: deviceCode });
/** Approve, typing the code (the CLI started from another address than the browser's, as in most of these tests). */
const approve = (who: "owner" | "member" | "viewer", body: J) => api.post(who, "/v1/connect/approve", { workspaceId: api.workspaceId, allProjects: true, confirmCode: body.code, ...body });

describe("start", () => {
  it("answers a device code, an XXXX-XXXX user code, the URL to open, 600 s and 3 s; stores only the device code's hash", async () => {
    const s = await start();
    expect(s.user_code).toMatch(/^[BCDFGHJKMNPQRTWXYZ2346789]{4}-[BCDFGHJKMNPQRTWXYZ2346789]{4}$/);
    expect(s.device_code.length).toBeGreaterThanOrEqual(43);
    expect(s.verification_url).toBe(`https://jade.example.com/connect?code=${s.user_code}`);
    expect(s).toMatchObject({ expires_in: 600, interval: 3 });
    const [row] = await api.h.db.select().from(connectRequests).where(eq(connectRequests.userCode, normalizeUserCode(s.user_code)!));
    expect(row).toMatchObject({ status: "pending", hostname: "sams-mbp", clientName: "jadectl", tools: ["claude-code", "codex", "cursor"], workspaceId: null });
    expect(row!.deviceCodeHash).toBe(secretHash("test-pepper-0123456789-abcdefghijklmnop", "connect", s.device_code));
    expect(JSON.stringify(row)).not.toContain(s.device_code);
  });

  it("validates the body and cleans the hostname", async () => {
    expect((await cli(api, "/v1/connect/start", { hostname: "x", tools: ["vim"] })).status).toBe(400);
    expect((await cli(api, "/v1/connect/start", { hostname: "x", tools: [] })).status).toBe(400);
    expect((await cli(api, "/v1/connect/start", { hostname: "‮\u0007", tools: ["codex"] })).status).toBe(400);
    const r = await cli(api, "/v1/connect/start", { hostname: "evil‮host<b>", tools: ["codex"] });
    const [row] = await api.h.db.select().from(connectRequests).where(eq(connectRequests.userCode, normalizeUserCode(r.body.user_code)!));
    expect(row!.hostname).toBe("evilhostb");
  });

  it(`allows ${CONNECT_STARTS_PER_HOUR} starts an hour per address, then 429`, async () => {
    const from = nextIp();
    for (let i = 0; i < CONNECT_STARTS_PER_HOUR; i++) expect((await cli(api, "/v1/connect/start", { hostname: "h", tools: ["codex"] }, from)).status).toBe(200);
    const over = await cli(api, "/v1/connect/start", { hostname: "h", tools: ["codex"] }, from);
    expect(over.status).toBe(429);
    expect(Number(over.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await cli(api, "/v1/connect/start", { hostname: "h", tools: ["codex"] })).status).toBe(200);
  });
});

describe("approve and poll", () => {
  it("poll before approval is authorization_pending; polling too fast is slow_down", async () => {
    const s = await start();
    expect((await poll(s.device_code)).body).toEqual({ error: "authorization_pending" });
    expect((await poll(s.device_code)).body).toEqual({ error: "slow_down" });
    tick(3);
    expect((await poll(s.device_code)).body).toEqual({ error: "authorization_pending" });
    expect((await poll("not-a-real-device-code-at-all-000000")).body).toEqual({ error: "expired_token" });
  });

  it("shows the request to a signed-in person: hostname, tools, workspaces with projects; never to anyone signed out", async () => {
    const orb = await api.project("ORB");
    const s = await start(["codex"]);
    const r = await api.get("owner", `/v1/connect/request?code=${s.user_code.toLowerCase()}`);
    expect(r.status).toBe(200);
    expect(r.body.request).toMatchObject({ code: s.user_code, hostname: "sams-mbp", tools: ["codex"] });
    expect(r.body.workspaces[0]).toMatchObject({ id: api.workspaceId, role: "owner", active: true, canApprove: true, keysLeft: null });
    expect(r.body.workspaces[0].projects.map((p: J) => p.id)).toContain(orb.id);
    expect((await api.get("viewer", `/v1/connect/request?code=${s.user_code}`)).body.workspaces[0]).toMatchObject({ canApprove: false, reason: "viewer" });
    expect((await api.get("anon", `/v1/connect/request?code=${s.user_code}`)).status).toBe(401);
    expect((await api.get("owner", "/v1/connect/request?code=BBBB-BBBB")).status).toBe(404);
  });

  it("approval makes one key per tool, returned on exactly one poll; the keys work for /mcp and REST", async () => {
    const s = await start();
    const ok = await approve("member", { code: s.user_code });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.created.map((k: J) => k.name)).toEqual(["Claude Code on sams-mbp", "Codex on sams-mbp", "Cursor on sams-mbp"]);
    expect(ok.body.skipped).toEqual([]);
    expect(JSON.stringify(ok.body)).not.toContain("jade_live_");
    // Sealed at rest, never the plaintext.
    const [row] = await api.h.db.select().from(connectRequests).where(eq(connectRequests.userCode, normalizeUserCode(s.user_code)!));
    expect(row!.status).toBe("approved");
    expect(row!.keysCiphertext!.toString("utf8")).not.toContain("jade_live_");
    // The keys are the member's, listed on the Agents page.
    const listed = (await api.get("member", "/v1/agents")).body.agents.map((k: J) => k.name);
    expect(listed).toEqual(expect.arrayContaining(["Claude Code on sams-mbp", "Codex on sams-mbp", "Cursor on sams-mbp"]));

    tick(3);
    const got = await poll(s.device_code);
    expect(got.status).toBe(200);
    expect(got.body.server).toBe("https://jade.example.com");
    expect(got.body.keys.map((k: J) => k.tool)).toEqual(["claude-code", "codex", "cursor"]);
    for (const k of got.body.keys) expect(k.key).toMatch(/^jade_live_[a-z2-7]{16}_[A-Za-z0-9_-]{43}$/);
    tick(3);
    expect((await poll(s.device_code)).body).toEqual({ error: "expired_token" });
    const [after] = await api.h.db.select().from(connectRequests).where(eq(connectRequests.id, row!.id));
    expect(after).toMatchObject({ status: "consumed", keysCiphertext: null, keysIv: null, keysTag: null });
    // A used code can't be approved again.
    expect((await approve("owner", { code: s.user_code })).status).toBe(404);

    const key = got.body.keys[0].key as string;
    const rest = await api.app.request("/v1/agents/me/tasks", { headers: { authorization: `Bearer ${key}` } }, peer("203.0.113.9"));
    expect(rest.status).toBe(200);
    const fetcher = async (input: string | URL | Request, init?: RequestInit) =>
      api.app.request(new Request(input, { ...init, headers: { ...Object.fromEntries(new Headers(init?.headers)), authorization: `Bearer ${key}` } }), undefined, peer("203.0.113.9"));
    const client = new Client({ name: "connect-test", version: "1" });
    await client.connect(new StreamableHTTPClientTransport(new URL("http://jade.test/mcp"), { fetch: fetcher as typeof fetch }));
    expect((await client.listTools()).tools.map((t) => t.name)).toContain("next_task");
    await client.close();
  });

  it("chosen projects and read-only access carry onto the keys", async () => {
    const p = await api.project("LUM");
    const s = await start(["cursor"]);
    const ok = await approve("owner", { code: s.user_code, allProjects: false, projectIds: [p.id], scopes: ["tasks:read"] });
    expect(ok.status).toBe(200);
    const [k] = await api.h.db.select().from(agentKeys).where(eq(agentKeys.keyId, ok.body.created[0].keyId));
    expect(k).toMatchObject({ allProjects: false, projectIds: [p.id], scopes: ["tasks:read"], createdBy: api.ids.owner });
  });

  it("a viewer or a non-member can't approve (403); a wrong code is 404; Origin is checked; an agent key is refused", async () => {
    const s = await start(["codex"]);
    expect((await approve("viewer", { code: s.user_code })).status).toBe(403);
    // Someone signed in who isn't a member of this workspace, and a workspace the owner isn't in.
    const [u] = await api.h.db.insert(users).values({ name: "Out", email: "out@example.com" }).returning();
    const token = randomBytes(24).toString("base64url");
    await api.h.db.insert(sessions).values({ userId: u!.id, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + 86_400_000) });
    const outsider = await api.req("/v1/connect/approve", { body: { code: s.user_code, confirmCode: s.user_code, workspaceId: api.workspaceId, allProjects: true }, cookie: `${COOKIE}=${token}` });
    expect(outsider.status).toBe(403);
    expect((await approve("owner", { code: s.user_code, workspaceId: randomUUID() })).status).toBe(403);
    expect((await approve("owner", { code: "BBBB-BBBB" })).status).toBe(404);
    expect((await api.call("owner", "POST", "/v1/connect/approve", { code: s.user_code, confirmCode: s.user_code, workspaceId: api.workspaceId, allProjects: true }, { origin: "https://evil.example" })).status).toBe(403);
    expect((await api.call("anon", "POST", "/v1/connect/approve", { code: s.user_code, workspaceId: api.workspaceId, allProjects: true })).status).toBe(401);
    // Still open after all that.
    expect((await approve("owner", { code: s.user_code })).status).toBe(200);
  });

  it("an expired code can't be approved and polls expired_token; denied polls access_denied", async () => {
    const s = await start(["codex"]);
    tick(601);
    expect((await approve("owner", { code: s.user_code })).status).toBe(404);
    expect((await poll(s.device_code)).body).toEqual({ error: "expired_token" });

    const d = await start(["codex"]);
    expect((await api.post("owner", "/v1/connect/deny", { code: d.user_code })).status).toBe(204);
    expect((await poll(d.device_code)).body).toEqual({ error: "access_denied" });
    expect((await approve("owner", { code: d.user_code })).status).toBe(404);
  });

  it("keys never collected are revoked when the approval runs out (poll or worker sweep)", async () => {
    const s = await start(["codex"]);
    const ok = await approve("owner", { code: s.user_code });
    tick(301);
    expect((await poll(s.device_code)).body).toEqual({ error: "expired_token" });
    const [k] = await api.h.db.select().from(agentKeys).where(eq(agentKeys.keyId, ok.body.created[0].keyId));
    expect(k!.revokedAt).not.toBeNull();

    const s2 = await start(["cursor"]);
    const ok2 = await approve("owner", { code: s2.user_code });
    tick(301);
    expect(await sweepConnectRequests(api.h.db, api.clock.t)).toBeGreaterThanOrEqual(1);
    const [k2] = await api.h.db.select().from(agentKeys).where(eq(agentKeys.keyId, ok2.body.created[0].keyId));
    expect(k2!.revokedAt).not.toBeNull();
    const [r2] = await api.h.db.select().from(connectRequests).where(eq(connectRequests.keyIds, [ok2.body.created[0].keyId]));
    expect(r2).toMatchObject({ status: "expired", keysCiphertext: null });
  });
});

describe("approving from another network (phishing hardening)", () => {
  it("stores where start came from; the same network approves with the code prefilled", async () => {
    const r = await cli(api, "/v1/connect/start", { hostname: "sams-mbp", tools: ["codex"] }, "203.0.113.9");
    const s = r.body as { user_code: string; device_code: string };
    const [row] = await api.h.db.select().from(connectRequests).where(eq(connectRequests.userCode, normalizeUserCode(s.user_code)!));
    expect(row).toMatchObject({ clientIp: "203.0.113.9", clientNet: "203.0.113.9" });
    // The browser (the test's default address) is on that network.
    expect((await api.get("owner", `/v1/connect/request?code=${s.user_code}`)).body.request.sameNetwork).toBe(true);
    const ok = await api.post("owner", "/v1/connect/approve", { code: s.user_code, workspaceId: api.workspaceId, allProjects: true });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
  });

  it("from another network: sameNetwork false, and approval needs the code typed (missing or wrong → 400, request stays open)", async () => {
    const s = await start(["codex"]);
    expect((await api.get("owner", `/v1/connect/request?code=${s.user_code}`)).body.request.sameNetwork).toBe(false);
    const bare = await api.post("owner", "/v1/connect/approve", { code: s.user_code, workspaceId: api.workspaceId, allProjects: true });
    expect(bare).toMatchObject({ status: 400, body: { error: "validation", issues: ["confirmCode"] } });
    const wrong = await api.post("owner", "/v1/connect/approve", { code: s.user_code, confirmCode: "BBBB-BBBB", workspaceId: api.workspaceId, allProjects: true });
    expect(wrong).toMatchObject({ status: 400, body: { issues: ["confirmCode"] } });
    const typed = await api.post("owner", "/v1/connect/approve", { code: s.user_code, confirmCode: s.user_code.toLowerCase().replace("-", " "), workspaceId: api.workspaceId, allProjects: true });
    expect(typed.status).toBe(200);
  });

  it("an IPv6 client is matched by its /64", async () => {
    const r = await cli(api, "/v1/connect/start", { hostname: "h", tools: ["codex"] }, "2001:db8:1:2::5");
    const [row] = await api.h.db.select().from(connectRequests).where(eq(connectRequests.userCode, normalizeUserCode(r.body.user_code)!));
    expect(row).toMatchObject({ clientIp: "2001:db8:1:2::5", clientNet: "2001:db8:1:2::/64" });
    const res = await api.app.request(`/v1/connect/request?code=${r.body.user_code}`, { headers: { cookie: api.cookies.owner! } }, peer("2001:db8:1:2:ffff::9"));
    expect(((await res.json()) as J).request.sameNetwork).toBe(true);
  });
});

describe("Free (hosted, billing set up)", () => {
  it("makes the keys that fit Free's 2 and says which tools were skipped; with none left, refuses and keeps the request open", async () => {
    const h = await makeApp({ hosted: true, billingEnv: true });
    h.clock.t = new Date();
    await h.setup({ email: "admin@example.com" });
    const res = await h.codeSignIn("sam@example.com", { ip: "198.51.100.200" });
    const cookie = cookieOf(res);
    const call = async (method: string, path: string, body?: unknown) => {
      const r = await h.req(path, { method, body, cookie });
      return { status: r.status, body: (await r.json().catch(() => null)) as J };
    };
    const ws = (await call("GET", "/v1/workspaces/current")).body.id as string;
    const s = await start(["claude-code", "codex", "cursor"], h);
    const view = await call("GET", `/v1/connect/request?code=${s.user_code}`);
    expect(view.status, JSON.stringify(view.body)).toBe(200);
    expect(view.body.workspaces[0]).toMatchObject({ keysLeft: 2, canApprove: true });
    const ok = await call("POST", "/v1/connect/approve", { code: s.user_code, confirmCode: s.user_code, workspaceId: ws, allProjects: true });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.created.map((k: J) => k.tool)).toEqual(["claude-code", "codex"]);
    expect(ok.body.skipped).toEqual([{ tool: "cursor", name: "Cursor", reason: "plan_limit", message: expect.stringContaining("Free includes 2 agent keys") }]);
    expect(ok.body.upgradeUrl).toBe("https://jade.example.com/settings/billing");
    h.clock.t = new Date(h.clock.t.getTime() + 3000);
    const got = await poll(s.device_code, h);
    expect(got.body.keys).toHaveLength(2);
    expect(got.body.skipped).toEqual([{ tool: "cursor", reason: "plan_limit", message: expect.any(String) }]);

    const s2 = await start(["cursor"], h);
    const refused = await call("POST", "/v1/connect/approve", { code: s2.user_code, confirmCode: s2.user_code, workspaceId: ws, allProjects: true });
    expect(refused).toMatchObject({ status: 402, body: { error: "plan_limit", limit: "keys" } });
    expect((await call("GET", `/v1/connect/request?code=${s2.user_code}`)).status).toBe(200);
    await h.h.close();
  });
});
