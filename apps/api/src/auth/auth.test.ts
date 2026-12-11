import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { members, projects, sessions, users } from "../db/schema.js";
import { PW, cookieOf, makeApp } from "./auth.test-util.js";

const argon = vi.hoisted(() => ({ verifies: 0, hashes: 0 }));
vi.mock("@node-rs/argon2", async (orig) => {
  const m = await orig<typeof import("@node-rs/argon2")>();
  return { ...m, hash: (...a: Parameters<typeof m.hash>) => (argon.hashes++, m.hash(...a)), verify: (...a: Parameters<typeof m.verify>) => (argon.verifies++, m.verify(...a)) };
});

let t: Awaited<ReturnType<typeof makeApp>>;
beforeEach(async () => {
  t = await makeApp();
});
afterEach(() => t.h.close());

describe("setup token (Ruling 40)", () => {
  const TOKEN = "Zm9yLXRlc3RzLW9ubHktbm90LWEtcmVhbC10b2tlbjEy";
  it("production with no token configured: setup is refused, and GET says a code is needed", async () => {
    const p = await makeApp({ nodeEnv: "production" });
    try {
      expect(await (await p.req("/v1/setup")).json()).toEqual({ needed: true, tokenRequired: true });
      const r = await p.setup({ token: "anything-at-all-anything-at-all" });
      expect(r.status).toBe(403);
      expect(await r.json()).toMatchObject({ error: "setup_token_invalid" });
    } finally {
      await p.h.close();
    }
  });
  it("production: a missing token → 403, a wrong one → 403, the right one → 201, then 409 whatever the token", async () => {
    const p = await makeApp({ nodeEnv: "production", setupToken: TOKEN });
    try {
      const missing = await p.setup();
      expect(missing.status).toBe(403);
      expect(await missing.json()).toMatchObject({ error: "setup_token_required" });
      const wrong = await p.setup({ token: `${TOKEN.slice(0, -1)}x` });
      expect(wrong.status).toBe(403);
      expect(await wrong.json()).toMatchObject({ error: "setup_token_invalid" });
      expect((await p.setup({ token: "short" })).status).toBe(403);
      expect(await p.h.db.select().from(users)).toHaveLength(0);
      expect((await p.setup({ token: TOKEN })).status).toBe(201);
      expect((await p.setup({ email: "b@example.com", token: TOKEN })).status).toBe(409);
      expect((await p.setup({ email: "c@example.com" })).status).toBe(409);
      expect((await p.setup({ email: "d@example.com", token: "wrong" })).status).toBe(409);
      expect(await (await p.req("/v1/setup")).json()).toEqual({ needed: false, tokenRequired: true });
    } finally {
      await p.h.close();
    }
  });
  it("dev/test: no token needed unless SETUP_TOKEN is set", async () => {
    expect(await (await t.req("/v1/setup")).json()).toEqual({ needed: true, tokenRequired: false });
    const d = await makeApp({ nodeEnv: "development", setupToken: TOKEN });
    try {
      expect(await (await d.req("/v1/setup")).json()).toEqual({ needed: true, tokenRequired: true });
      expect((await d.setup()).status).toBe(403);
      expect((await d.setup({ token: TOKEN })).status).toBe(201);
    } finally {
      await d.h.close();
    }
  });
});

describe("setup", () => {
  it("works once, then 409; GET reports need", async () => {
    expect(await (await t.req("/v1/setup")).json()).toEqual({ needed: true, tokenRequired: false });
    const r = await t.setup();
    expect(r.status).toBe(201);
    const body = (await r.json()) as { user: { email: string }; workspace: { name: string } };
    expect(body.user.email).toBe("robin@example.com");
    expect(body.workspace.name).toBe("Robin's workspace");
    expect((await t.setup({ email: "b@example.com" })).status).toBe(409);
    expect(await (await t.req("/v1/setup")).json()).toEqual({ needed: false, tokenRequired: false });
  });
  it("creates owner membership and the Inbox project", async () => {
    await t.setup({ workspaceName: "Mine" });
    const [m] = await t.h.db.select().from(members);
    expect(m?.role).toBe("owner");
    const [p] = await t.h.db.select().from(projects);
    expect(p).toMatchObject({ key: "INB", name: "Inbox", color: "#8a8984", workspaceId: m!.workspaceId });
    const [u] = await t.h.db.select().from(users);
    expect(u?.passwordHash).toMatch(/^\$argon2id\$/);
  });
  it("rejects a short password", async () => {
    expect((await t.setup({ password: "short" })).status).toBe(400);
  });
});

describe("login and sessions", () => {
  beforeEach(async () => {
    await t.setup();
    await t.h.db.delete(sessions); // drop the session setup created; tests below count their own
  });
  const login = (over: Record<string, unknown> = {}, ip?: string) =>
    t.req("/v1/auth/login", { body: { email: "robin@example.com", password: PW, ...over }, ip });

  it("logs in with the right password and /me shows workspace and role", async () => {
    const r = await login();
    expect(r.status).toBe(204);
    const me = await t.req("/v1/auth/me", { cookie: cookieOf(r) });
    expect(me.status).toBe(200);
    const body = (await me.json()) as { role: string; workspace: { name: string }; user: { email: string } };
    expect(body.role).toBe("owner");
    expect(body.workspace.name).toBe("Robin's workspace");
    expect(body.user.email).toBe("robin@example.com");
  });
  it("sets a correct cookie and stores only the hash", async () => {
    const r = await login();
    const raw = r.headers.get("set-cookie")!;
    expect(raw).toMatch(/^jade_session=/);
    expect(raw).toMatch(/HttpOnly/i);
    expect(raw).toMatch(/Secure/);
    expect(raw).toMatch(/SameSite=Lax/i);
    expect(raw).toMatch(/Path=\//);
    expect(raw).toMatch(/Max-Age=2592000/);
    const token = cookieOf(r).split("=")[1]!;
    const rows = await t.h.db.select().from(sessions);
    expect(rows.some((s) => s.tokenHash === token)).toBe(false);
    expect(rows.every((s) => /^[0-9a-f]{64}$/.test(s.tokenHash))).toBe(true);
  });
  it("401 identical for unknown email and wrong password", async () => {
    const a = await login({ password: "wrong password!!" });
    const b = await login({ email: "nobody@example.com" });
    expect(a.status).toBe(401);
    expect(b.status).toBe(401);
    expect(await a.text()).toBe(await b.text());
  });
  it("rate-limits to 5 failures per minute per IP, even for the right password", async () => {
    for (let i = 0; i < 5; i++) expect((await login({ password: "nope nope nope" })).status).toBe(401);
    const blocked = await login();
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await login({}, "198.51.100.7")).status).toBe(204); // other IP unaffected
    t.clock.t = new Date(t.clock.t.getTime() + 61_000);
    expect((await login()).status).toBe(204);
  });
  it("a forged X-Forwarded-For from an untrusted peer does not dodge the limit", async () => {
    for (let i = 0; i < 5; i++) {
      await t.req("/v1/auth/login", {
        body: { email: "robin@example.com", password: "nope nope nope" },
        headers: { "x-forwarded-for": `10.9.9.${i}` },
      });
    }
    const r = await t.req("/v1/auth/login", { body: { email: "robin@example.com", password: PW }, headers: { "x-forwarded-for": "10.1.1.1" } });
    expect(r.status).toBe(429);
  });
  it("logout invalidates the session", async () => {
    const cookie = cookieOf(await login());
    const out = await t.req("/v1/auth/logout", { method: "POST", cookie });
    expect(out.status).toBe(204);
    expect(await t.h.db.select().from(sessions)).toHaveLength(0);
    expect((await t.req("/v1/auth/me", { cookie })).status).toBe(401);
  });
  it("an expired session gives 401 and is deleted", async () => {
    const cookie = cookieOf(await login());
    t.clock.t = new Date(t.clock.t.getTime() + 31 * 24 * 3600 * 1000);
    expect((await t.req("/v1/auth/me", { cookie })).status).toBe(401);
    expect(await t.h.db.select().from(sessions)).toHaveLength(0);
  });
  it("slides expiry and re-sets the cookie after 24h", async () => {
    const cookie = cookieOf(await login());
    t.clock.t = new Date(t.clock.t.getTime() + 25 * 3600 * 1000);
    const r = await t.req("/v1/auth/me", { cookie });
    expect(r.status).toBe(200);
    expect(r.headers.get("set-cookie")).toMatch(/jade_session=/);
    const [s] = await t.h.db.select().from(sessions);
    expect(s!.expiresAt.getTime()).toBe(t.clock.t.getTime() + 30 * 24 * 3600 * 1000);
  });
  it("me without a cookie is 401", async () => {
    expect((await t.req("/v1/auth/me")).status).toBe(401);
  });
});

describe("csrf", () => {
  it("foreign or missing Origin gives 403 on cookie requests and on login/setup", async () => {
    await t.setup();
    const r = await t.req("/v1/auth/login", { body: { email: "robin@example.com", password: PW } });
    const cookie = cookieOf(r);
    expect((await t.req("/v1/auth/logout", { method: "POST", cookie, origin: "https://evil.example" })).status).toBe(403);
    expect((await t.req("/v1/auth/logout", { method: "DELETE", cookie, origin: null })).status).toBe(403);
    expect((await t.req("/v1/auth/login", { body: { email: "a@b.co", password: PW }, origin: "https://evil.example" })).status).toBe(403);
    expect((await t.req("/v1/setup", { body: {}, origin: "https://evil.example" })).status).toBe(403);
    expect(await t.h.db.select().from(sessions)).toHaveLength(2); // setup + login sessions survive the forged logout
  });
  it("Bearer requests without a cookie skip the check", async () => {
    const r = await t.req("/v1/nothing", { method: "POST", origin: null, headers: { authorization: "Bearer jade_live_x" } });
    expect(r.status).toBe(404); // got past CSRF
  });
  it("allows localhost:3000 outside production only", async () => {
    expect((await t.req("/v1/setup", { body: {}, origin: "http://localhost:3000" })).status).toBe(400);
    const p = await makeApp({ nodeEnv: "production" });
    expect((await p.req("/v1/setup", { body: {}, origin: "http://localhost:3000" })).status).toBe(403);
    await p.h.close();
  });
  it("Secure is omitted for an http WEB_ORIGIN", async () => {
    const p = await makeApp({ origin: "http://localhost:3000" });
    const r = await p.setup();
    expect(r.headers.get("set-cookie")).not.toMatch(/Secure/);
    await p.h.close();
  });
});

it("setup is needed again if every user is gone", async () => {
  await t.setup();
  await t.h.db.delete(users).where(eq(users.email, "robin@example.com"));
  expect(await (await t.req("/v1/setup")).json()).toEqual({ needed: true, tokenRequired: false });
});

describe("hardening", () => {
  it("parallel bad logins from one IP: at most 5 reach verification, rest 429", async () => {
    await t.setup();
    argon.verifies = 0;
    const rs = await Promise.all(
      Array.from({ length: 10 }, () => t.req("/v1/auth/login", { body: { email: "robin@example.com", password: "nope nope nope" } })),
    );
    const codes = rs.map((r) => r.status);
    expect(codes.filter((c) => c === 401).length).toBeLessThanOrEqual(5);
    expect(codes.filter((c) => c === 429).length).toBeGreaterThanOrEqual(5);
    expect(argon.verifies).toBeLessThanOrEqual(5);
  });
  it("a successful login does not consume the budget", async () => {
    await t.setup();
    for (let i = 0; i < 8; i++) {
      expect((await t.req("/v1/auth/login", { body: { email: "robin@example.com", password: PW } })).status).toBe(204);
    }
  });
  it("login password over 1024 chars is 401 without verification", async () => {
    await t.setup();
    argon.verifies = 0;
    const r = await t.req("/v1/auth/login", { body: { email: "robin@example.com", password: "a".repeat(1025) } });
    expect(r.status).toBe(401);
    expect(argon.verifies).toBe(0);
  });
  it("oversize bodies get 413 on auth and setup", async () => {
    const big = { email: "a@b.co", password: "x".repeat(20_000) };
    expect((await t.req("/v1/auth/login", { body: big })).status).toBe(413);
    expect((await t.req("/v1/setup", { body: { ...big, name: "n" } })).status).toBe(413);
  });
  it("setup answers 409 before hashing once a user exists", async () => {
    await t.setup();
    argon.hashes = 0;
    expect((await t.setup({ email: "b@example.com" })).status).toBe(409);
    expect(argon.hashes).toBe(0);
  });
  it("500 handler logs no params or hashes", async () => {
    await t.setup();
    const [u] = await t.h.db.select().from(users);
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    // break the sessions table so the login insert fails with params attached
    await t.h.db.execute(sql`ALTER TABLE sessions RENAME TO sessions_x`);
    const r = await t.req("/v1/auth/login", { body: { email: "robin@example.com", password: PW } });
    expect(r.status).toBe(500);
    expect(await r.json()).toEqual({ error: "internal_error" });
    const out = JSON.stringify([...spy.mock.calls, ...log.mock.calls]);
    expect(out).not.toContain(u!.passwordHash!);
    expect(out).not.toMatch(/params|insert into|sessions/i);
    expect(out).toContain("/v1/auth/login");
    spy.mockRestore();
    log.mockRestore();
  });
});
