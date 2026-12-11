import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createAgentKey } from "../agents/keys.js";
import { PEPPER } from "../auth/auth.test-util.js";
import { waitlist } from "../db/schema.js";
import { type Api, makeApi } from "./routes.test-util.js";
import { WAITLIST_PER_HOUR } from "./waitlist.js";

// Ruling 48: Request access from the public landing page. POST is public but Origin-checked and limited to
// 5 an hour per address; it never echoes the email. Listing and deleting are for the owner only.

const apis: Api[] = [];
let api: Api;
let ip = 0;
/** A fresh client address per call site, so one test's submissions don't spend another's hourly allowance. */
const nextIp = () => `198.51.100.${++ip}`;

beforeEach(async () => {
  api = await makeApi();
  apis.push(api);
});
afterAll(async () => {
  for (const a of apis) await a.h.close();
});

const submit = (body: unknown, opts: { ip?: string; origin?: string | null; headers?: Record<string, string>; cookie?: string } = {}) =>
  api.req("/v1/waitlist", { method: "POST", body, ip: opts.ip ?? nextIp(), origin: opts.origin, headers: opts.headers, cookie: opts.cookie });

describe("POST /v1/waitlist", () => {
  it("stores a request from the web origin without a session and never echoes the email", async () => {
    const r = await submit({ email: " Sam@Example.com ", note: "Two repos, one agent." });
    expect(r.status).toBe(202);
    const text = await r.text();
    expect(JSON.parse(text)).toEqual({ ok: true });
    expect(text.toLowerCase()).not.toContain("sam@example.com");
    const rows = await api.h.db.select().from(waitlist);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ email: "sam@example.com", note: "Two repos, one agent." });
  });

  it("treats a repeat email as a silent no-op", async () => {
    expect((await submit({ email: "sam@example.com" })).status).toBe(202);
    expect((await submit({ email: "SAM@example.com", note: "again" })).status).toBe(202);
    const rows = await api.h.db.select().from(waitlist);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.note).toBeNull();
  });

  it("refuses other origins, a missing Origin and Bearer requests", async () => {
    expect((await submit({ email: "sam@example.com" }, { origin: "https://evil.example" })).status).toBe(403);
    expect((await submit({ email: "sam@example.com" }, { origin: null })).status).toBe(403);
    const bearer = await submit({ email: "sam@example.com" }, { headers: { authorization: "Bearer jade_live_x_y" } });
    expect(bearer.status).toBe(403);
    expect(await api.h.db.select().from(waitlist)).toHaveLength(0);
  });

  it("validates the body", async () => {
    const bad = await submit({ email: "not-an-email" });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: "invalid_body", issues: ["email"] });
    expect((await submit({ email: "sam@example.com", note: "x".repeat(501) })).status).toBe(400);
    expect((await submit({ email: "sam@example.com", admin: true })).status).toBe(400);
    expect(await api.h.db.select().from(waitlist)).toHaveLength(0);
  });

  it(`allows ${WAITLIST_PER_HOUR} an hour per address, then 429 with Retry-After`, async () => {
    const from = nextIp();
    for (let i = 0; i < WAITLIST_PER_HOUR; i++) expect((await submit({ email: `p${i}@example.com` }, { ip: from })).status).toBe(202);
    const over = await submit({ email: "late@example.com" }, { ip: from });
    expect(over.status).toBe(429);
    expect(Number(over.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await over.json()).toEqual({ error: "rate_limited" });
    // Another address is unaffected; the first one is allowed again after the hour.
    expect((await submit({ email: "other@example.com" })).status).toBe(202);
    api.clock.t = new Date(api.clock.t.getTime() + 3_600_001);
    expect((await submit({ email: "late@example.com" }, { ip: from })).status).toBe(202);
  });
});

describe("GET and DELETE /v1/waitlist (owner only)", () => {
  it("lists requests newest first for the owner, and nobody else", async () => {
    await submit({ email: "first@example.com" });
    await new Promise((r) => setTimeout(r, 5));
    await submit({ email: "second@example.com", note: "Hi" });
    const list = await api.get("owner", "/v1/waitlist");
    expect(list.status).toBe(200);
    expect(list.body.requests.map((r: { email: string }) => r.email)).toEqual(["second@example.com", "first@example.com"]);
    expect(list.body.requests[0]).toMatchObject({ note: "Hi", id: expect.any(String), createdAt: expect.any(String) });
    expect((await api.get("member", "/v1/waitlist")).status).toBe(403);
    expect((await api.get("viewer", "/v1/waitlist")).status).toBe(403);
    expect((await api.get("anon", "/v1/waitlist")).status).toBe(401);
    const { key } = await createAgentKey(api.h.db, api.workspaceId, { name: "Claude", projectIds: [] }, { pepper: PEPPER, createdBy: api.ids.owner! });
    const agent = await api.req("/v1/waitlist", { headers: { authorization: `Bearer ${key}` }, origin: null });
    expect(agent.status).toBe(403);
  });

  it("deletes a request for the owner only", async () => {
    await submit({ email: "gone@example.com" });
    const [row] = await api.h.db.select().from(waitlist);
    expect((await api.del("member", `/v1/waitlist/${row!.id}`)).status).toBe(403);
    expect((await api.del("anon", `/v1/waitlist/${row!.id}`)).status).toBe(401);
    expect((await api.del("owner", `/v1/waitlist/${row!.id}`)).status).toBe(204);
    expect((await api.del("owner", `/v1/waitlist/${row!.id}`)).status).toBe(404);
    expect((await api.del("owner", "/v1/waitlist/not-a-uuid")).status).toBe(404);
    expect(await api.h.db.select().from(waitlist)).toHaveLength(0);
  });
});
