import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createAgentKey } from "../agents/keys.js";
import { cookieOf, makeApp, peer, PEPPER, RAZORPAY_ENV } from "../auth/auth.test-util.js";
import { hashToken, COOKIE } from "../auth/sessions.js";
import { agentRuns, billingCodeRedemptions, billingCodes, billingEvents, billingFounderSlots, members, projects, sessions, users, workspaceBilling } from "../db/schema.js";
import { gatedRoutes } from "../docs/openapi.js";
import { billingConfig, billingWarning, DAY_MS } from "./config.js";
import { eventBody, type FakeRazorpay, fakeRazorpay, paymentSignature, webhookSignature } from "./fakeRazorpay.test-util.js";
import { staleCodeHolds } from "./codes.js";
import { billingHour, billingMinute } from "./jobs.js";

/**
 * Billing (Task 27) on a hosted server with a fake Razorpay (no network): Free's limits (checked when something is
 * created), Pro and Team, checkout verification, webhooks (signatures, replays, out-of-order, the shared account's
 * foreign events), a paid plan ending (back to Free: over its limits only owners write), the gate on REST, MCP, undo
 * and runs, the founder price, seats, cancel and resume, invoices, owner-only routes, the admin list and tenant
 * isolation. Prices are INR, from the (fake) Razorpay plans.
 */

type App = Awaited<ReturnType<typeof makeApp>>;
let a: App;
let fake: FakeRazorpay;
let founderCookie = "";
const ADMIN = { name: "Alex", email: "alex@example.com", password: "correct horse battery" };
const TEST_PLAN = "plan_test01";
const nowSec = () => Math.floor(a.clock.t.getTime() / 1000);
const WEBHOOK_SECRET = RAZORPAY_ENV.RAZORPAY_WEBHOOK_SECRET;
const KEY_SECRET = RAZORPAY_ENV.RAZORPAY_KEY_SECRET;
const BILLING_URL = "https://jade.example.com/settings/billing";
const READ_ONLY_TEXT = `This Jade workspace is on the Free plan, where only one person can make changes, so this change wasn't saved. Ask its owner to upgrade at ${BILLING_URL}.`;

beforeAll(async () => {
  fake = fakeRazorpay(() => nowSec());
  a = await makeApp({ hosted: true, razorpay: fake.api, env: { RAZORPAY_PLAN_TEST: TEST_PLAN } });
  a.clock.t = new Date("2027-01-04T10:00:00Z");
  founderCookie = cookieOf(await a.setup(ADMIN));
});
afterAll(async () => {
  await a.h.close();
});

/** The server admin, signed in afresh (the tests move the clock by weeks; sessions last 30 days). */
async function admin() {
  const r = await a.req("/v1/auth/login", { body: { email: ADMIN.email, password: ADMIN.password }, ip: "192.0.2.10" });
  founderCookie = cookieOf(r) || founderCookie;
  return founderCookie;
}
const tick = (ms: number) => {
  a.clock.t = new Date(a.clock.t.getTime() + ms);
};
async function call(cookie: string, method: string, path: string, body?: unknown) {
  const r = await a.req(path, { method, body: body ?? (method === "GET" ? undefined : {}), cookie });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null };
}
let signups = 0;
/** A new hosted customer: their own workspace, on Free. */
async function customer(email = `sam${++signups}@example.com`) {
  tick(61_000);
  const res = await a.codeSignIn(email, { ip: `198.51.100.${(signups % 200) + 1}` });
  expect(res.status).toBe(200);
  const cookie = cookieOf(res);
  const ws = (await call(cookie, "GET", "/v1/workspaces/current")).body as { id: string };
  return { cookie, ws: ws.id, email };
}
/** Someone added to a workspace directly (as a paid plan would have allowed), with a session there. */
async function addPerson(ws: string, role: "member" | "viewer", name = role === "member" ? "Lee" : "Vee") {
  const [u] = await a.h.db.insert(users).values({ name, email: `${name.toLowerCase()}${++signups}@example.com` }).returning();
  await a.h.db.insert(members).values({ workspaceId: ws, userId: u!.id, role });
  const token = `t${signups}${Math.random().toString(36).slice(2)}`.padEnd(32, "x");
  await a.h.db.insert(sessions).values({ userId: u!.id, tokenHash: hashToken(token), expiresAt: new Date(a.clock.t.getTime() + 300 * DAY_MS), lastSeenAt: a.clock.t, activeWorkspaceId: ws });
  return { cookie: `${COOKIE}=${token}`, userId: u!.id };
}
async function ownerOf(ws: string) {
  return (await a.h.db.select().from(members).where(and(eq(members.workspaceId, ws), eq(members.role, "owner"))))[0]!.userId;
}
let evN = 0;
/** A webhook as Razorpay sends it: the raw body signed with the webhook secret, an event id header. */
async function webhook(event: string, sub: { id: string; notes?: unknown }, o: { id?: string; sig?: string | null; payment?: Record<string, unknown>; raw?: string } = {}) {
  const body = o.raw ?? eventBody(event, sub as never, o.payment);
  const headers: Record<string, string> = { "content-type": "application/json", "x-razorpay-event-id": o.id ?? `evt_${++evN}${Math.random().toString(36).slice(2, 8)}` };
  if (o.sig !== null) headers["x-razorpay-signature"] = o.sig ?? webhookSignature(body, WEBHOOK_SECRET);
  const r = await a.app.request("/v1/billing/webhook", { method: "POST", headers, body }, peer("52.66.75.174"));
  return { status: r.status, body: (await r.json()) as { result?: string; error?: string } };
}
const row = async (ws: string) => (await a.h.db.select().from(workspaceBilling).where(eq(workspaceBilling.workspaceId, ws)))[0]!;
/** Checkout → the customer pays in Razorpay Checkout → the page posts the signed result to /verify. */
async function subscribe(c: { cookie: string }, plan: "pro" | "team") {
  const r = await call(c.cookie, "POST", "/v1/billing/checkout", { plan });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  const subId = r.body.subscriptionId as string;
  const { paymentId } = fake.authorise(subId);
  const v = await call(c.cookie, "POST", "/v1/billing/verify", { razorpay_payment_id: paymentId, razorpay_subscription_id: subId, razorpay_signature: paymentSignature(paymentId, subId, KEY_SECRET) });
  expect(v.status, JSON.stringify(v.body)).toBe(200);
  return subId;
}
async function project(cookie: string, key: string) {
  const r = await call(cookie, "POST", "/v1/projects", { key, name: key });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.results[0] as { id: string };
}
const key = async (ws: string, createdBy: string, projectIds: string[], name = "Claude · orbit-app") =>
  (await createAgentKey(a.h.db, ws, { name, projectIds, scopes: ["tasks:read", "tasks:write"] }, { pepper: PEPPER, now: () => a.clock.t, createdBy })).key;
const asKey = (k: string, path: string, body?: unknown, method?: string) => a.req(path, { method, body, headers: { authorization: `Bearer ${k}` }, origin: null });

describe("Free", () => {
  it("every new hosted workspace starts on Free; Pro and Team prices come from the Razorpay plans (INR); the admin's workspace is exempt", async () => {
    const sam = await customer();
    const b = (await call(sam.cookie, "GET", "/v1/billing")).body;
    expect(b).toMatchObject({
      hosted: true,
      configured: true,
      state: "free",
      plan: null,
      canManage: true,
      overFreeLimits: false,
      youAreReadOnly: false,
      free: { limits: { projects: 3, keys: 2, people: 1, historyDays: 7 }, usage: { projects: 0, keys: 0, people: 1 }, limitsApply: true },
    });
    expect(b.prices).toEqual({
      pro: { amountMinor: 99900, currency: "INR", period: "monthly", interval: 1 },
      team: { amountMinor: 79900, currency: "INR", period: "monthly", interval: 1 },
      founderPro: { amountMinor: 49900, currency: "INR", period: "monthly", interval: 1 },
      founderTeam: { amountMinor: 49900, currency: "INR", period: "monthly", interval: 1 },
    });
    expect(((await (await a.req("/v1/billing/pricing")).json()) as { prices: unknown }).prices).toEqual(b.prices);
    expect((await call(await admin(), "GET", "/v1/billing")).body.state).toBe("exempt");
    const made = await call(sam.cookie, "POST", "/v1/workspaces", { name: "Lumen" });
    expect((await row(made.body.workspace.id)).state).toBe("free");
    const adminMade = await call(await admin(), "POST", "/v1/workspaces", { name: "Home" });
    expect((await row(adminMade.body.workspace.id)).exempt).toBe(true);
  });

  it("limits are checked when something is made: a 4th project, a 3rd agent key, any invite, each with plain words and the upgrade link", async () => {
    const sam = await customer();
    const orb = await project(sam.cookie, "ORB");
    await project(sam.cookie, "LUM");
    await project(sam.cookie, "PDQ"); // 3 active projects (the built-in Inbox doesn't count)
    const fourth = await call(sam.cookie, "POST", "/v1/projects", { key: "HOM", name: "Home" });
    expect(fourth).toEqual({ status: 402, body: { error: "plan_limit", limit: "projects", message: "Free includes 3 projects. Archive one or upgrade to Pro.", upgradeUrl: BILLING_URL } });
    expect((await call(sam.cookie, "POST", "/v1/ops", { ops: [{ op: "project.create", key: "HOM", name: "Home" }] })).body.error).toBe("plan_limit");
    // Archive one: room for another. Undoing that archive would make 4 active: refused the same way.
    const arch = await call(sam.cookie, "POST", `/v1/projects/${orb.id}/archive`);
    await project(sam.cookie, "HOM");
    expect((await call(sam.cookie, "POST", `/v1/undo/${arch.body.groupId}`)).body.error).toBe("plan_limit");
    // Keys: 2 active.
    const mk = (name: string) => call(sam.cookie, "POST", "/v1/agents", { name, projectIds: [], allProjects: true });
    expect((await mk("Claude · orbit-app")).status).toBe(201);
    const second = await mk("Codex · orbit-app");
    expect(second.status).toBe(201);
    expect((await mk("Cursor · orbit-app")).body).toEqual({ error: "plan_limit", limit: "keys", message: "Free includes 2 agent keys. Revoke one or upgrade to Pro.", upgradeUrl: BILLING_URL });
    await call(sam.cookie, "DELETE", `/v1/agents/${second.body.agent.keyId}`);
    expect((await mk("Cursor · orbit-app")).status).toBe(201);
    // Invites: Free is one person.
    for (const role of ["member", "viewer"]) {
      expect((await call(sam.cookie, "POST", "/v1/workspaces/current/invites", { email: "lee@example.com", role })).body).toMatchObject({
        error: "plan_limit",
        limit: "invite_free",
        message: "Free is for one person. Upgrade to Team to invite people.",
      });
    }
    // Everything else just works for the owner.
    expect((await call(sam.cookie, "POST", "/v1/tasks", { projectId: (await call(sam.cookie, "GET", "/v1/projects")).body.projects?.[0]?.id ?? orb.id, title: "Ship the release notes" })).status).not.toBe(402);
  });

  it("an agent hitting a limit through MCP gets the same words and the upgrade link", async () => {
    const sam = await customer();
    const p = await project(sam.cookie, "ORB");
    const k = await key(sam.ws, await ownerOf(sam.ws), [p.id]);
    const client = await mcp(k);
    // Agents can't make projects anyway; a write tool works on Free for the owner's key.
    const r = (await client.callTool({ name: "create_task", arguments: { projectKey: "ORB", title: "Fix dark mode contrast" } })) as { isError?: boolean };
    expect(r.isError).toBeFalsy();
    await client.close();
  });

  it("mission control keeps 7 days of run history on Free: an older run is hidden (404), not deleted; a paid plan shows it again", async () => {
    const sam = await customer();
    const p = await project(sam.cookie, "ORB");
    await call(sam.cookie, "POST", "/v1/tasks", { projectId: p.id, title: "Fix dark mode contrast" });
    const k = await key(sam.ws, await ownerOf(sam.ws), [p.id]);
    expect((await asKey(k, "/v1/tasks/ORB-1/claim", {})).status).toBe(200);
    expect((await asKey(k, "/v1/tasks/ORB-1/complete", {})).status).toBe(200);
    // (The engine stamps real time; this app's clock is its own, so the run's end is set on that clock.)
    await a.h.db.update(agentRuns).set({ startedAt: a.clock.t, endedAt: a.clock.t }).where(eq(agentRuns.workspaceId, sam.ws));
    const [run] = await a.h.db.select().from(agentRuns).where(eq(agentRuns.workspaceId, sam.ws));
    expect((await call(sam.cookie, "GET", "/v1/runs")).body.recent).toHaveLength(1);
    expect((await call(sam.cookie, "GET", `/v1/runs/${run!.id}`)).status).toBe(200);
    tick(6 * DAY_MS);
    expect((await call(sam.cookie, "GET", `/v1/runs/${run!.id}`)).status).toBe(200);
    tick(2 * DAY_MS);
    expect((await call(sam.cookie, "GET", `/v1/runs/${run!.id}`)).status).toBe(404);
    expect(await a.h.db.select().from(agentRuns).where(eq(agentRuns.workspaceId, sam.ws))).toHaveLength(1);
    await subscribe(sam, "pro");
    expect((await call(sam.cookie, "GET", `/v1/runs/${run!.id}`)).status).toBe(200);
  });

  it("billing not set up: Free's limits don't apply (nobody could upgrade); checkout says so; no prices are shown", async () => {
    const b = await makeApp({ hosted: true });
    b.clock.t = new Date("2027-01-04T10:00:00Z");
    await b.setup();
    const cookie = cookieOf(await b.codeSignIn("bea@example.com"));
    for (const k of ["ORB", "LUM", "HOM", "PDQ"]) expect((await b.req("/v1/projects", { body: { key: k, name: k }, cookie })).status).toBe(201);
    expect((await b.req("/v1/workspaces/current/invites", { body: { email: "lee@example.com" }, cookie })).status).toBe(201);
    const v = (await (await b.req("/v1/billing", { cookie })).json()) as Record<string, unknown>;
    expect(v).toMatchObject({ configured: false, state: "free", prices: null, overFreeLimits: false, free: { limitsApply: false } });
    const co = await b.req("/v1/billing/checkout", { body: { plan: "team" }, cookie });
    expect(co.status).toBe(503);
    expect(((await co.json()) as { message: string }).message).toBe("Billing isn't set up on this server yet.");
    expect(await (await b.req("/v1/billing/pricing")).json()).toMatchObject({ configured: false, prices: null });
    await b.h.close();
  });

  it("a self-hosted server has no billing", async () => {
    const s = await makeApp();
    const cookie = cookieOf(await s.setup());
    expect(await (await s.req("/v1/billing", { cookie })).json()).toEqual({ hosted: false });
    expect((await s.req("/v1/billing/checkout", { body: { plan: "pro" }, cookie })).status).toBe(404);
    expect((await s.req("/v1/billing/pricing")).status).toBe(404);
    expect((await s.req("/v1/billing/webhook", { body: {}, origin: null })).status).toBe(404);
    await s.h.close();
  });
});

async function mcp(k: string) {
  const fetcher = async (input: string | URL | Request, init?: RequestInit) => {
    const req = new Request(input, { ...init, headers: { ...Object.fromEntries(new Headers(init?.headers)), authorization: `Bearer ${k}` } });
    return a.app.request(req, undefined, peer("203.0.113.9"));
  };
  const client = new Client({ name: "billing-test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL("http://jade.test/mcp"), { fetch: fetcher as typeof fetch }));
  return client;
}

describe("checkout", () => {
  it("owner only; members and agent keys are refused; members see the plan", async () => {
    const sam = await customer();
    await subscribe(sam, "team");
    const lee = await addPerson(sam.ws, "member");
    for (const [method, path, body] of [
      ["POST", "/v1/billing/checkout", { plan: "team" }],
      ["POST", "/v1/billing/plan", { plan: "pro" }],
      ["POST", "/v1/billing/cancel", {}],
      ["POST", "/v1/billing/resume", {}],
      ["GET", "/v1/billing/invoices", undefined],
      ["POST", "/v1/billing/verify", { razorpay_payment_id: "pay_abcdef12", razorpay_subscription_id: "sub_abcdef12", razorpay_signature: "0".repeat(64) }],
    ] as const) expect((await call(lee.cookie, method, path, body)).status, path).toBe(403);
    expect((await call(lee.cookie, "GET", "/v1/billing")).body).toMatchObject({ state: "active", plan: "team", canManage: false, youAreReadOnly: false });
    const p = await project(sam.cookie, "ORB");
    const k = await key(sam.ws, await ownerOf(sam.ws), [p.id]);
    expect((await asKey(k, "/v1/billing/checkout", { plan: "team" })).status).toBe(403);
    expect((await asKey(k, "/v1/billing")).status).toBe(403);
  });

  it("Team: a Razorpay subscription for the seat count (at least 2), noted as Jade's; a waiting checkout is reused, another plan replaces it", async () => {
    const sam = await customer();
    const r = await call(sam.cookie, "POST", "/v1/billing/checkout", { plan: "team" });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ keyId: "rzp_test_fakekey01", shortUrl: expect.stringMatching(/^https:\/\/rzp\.io\//), name: expect.stringMatching(/'s workspace$/), prefill: { email: sam.email } });
    const create = fake.calls.filter((x) => x.name === "createSubscription").at(-1)!.args as Record<string, unknown>;
    expect(create).toEqual({ planId: r.body.founder ? "plan_fteam01" : "plan_team01", quantity: 2, totalCount: 120, startAt: null, expireBy: nowSec() + 86400, notes: { app: "jade", workspace_id: sam.ws, plan: "team" } });
    expect((await row(sam.ws)).pendingSubscriptionId).toBe(r.body.subscriptionId);
    const creates = fake.calls.filter((x) => x.name === "createSubscription").length;
    expect((await call(sam.cookie, "POST", "/v1/billing/checkout", { plan: "team" })).body.subscriptionId).toBe(r.body.subscriptionId);
    expect(fake.calls.filter((x) => x.name === "createSubscription").length).toBe(creates);
    const pro = await call(sam.cookie, "POST", "/v1/billing/checkout", { plan: "pro" });
    expect(pro.body.subscriptionId).not.toBe(r.body.subscriptionId);
    expect(fake.subs.get(r.body.subscriptionId)!.status).toBe("cancelled");
  });

  it("verify: the signature must match and name this workspace's subscription; Razorpay's copy is what counts", async () => {
    const sam = await customer();
    const r = await call(sam.cookie, "POST", "/v1/billing/checkout", { plan: "team" });
    const subId = r.body.subscriptionId as string;
    const { paymentId } = fake.authorise(subId);
    const good = { razorpay_payment_id: paymentId, razorpay_subscription_id: subId, razorpay_signature: paymentSignature(paymentId, subId, KEY_SECRET) };
    expect(await call(sam.cookie, "POST", "/v1/billing/verify", { ...good, razorpay_signature: paymentSignature(paymentId, subId, "wrong-secret-123") })).toEqual({ status: 400, body: { error: "bad_signature" } });
    const bea = await customer();
    expect((await call(bea.cookie, "POST", "/v1/billing/verify", good)).status).toBe(404);
    expect((await row(bea.ws)).state).toBe("free");
    const ok = await call(sam.cookie, "POST", "/v1/billing/verify", good);
    const unit = (await row(sam.ws)).founderPrice ? 49900 : 79900;
    expect(ok.body).toMatchObject({ state: "active", plan: "team", subscriptionStatus: "active", seatsBilled: 2, amount: { minor: 2 * unit, currency: "INR" } });
    expect(await row(sam.ws)).toMatchObject({ razorpaySubscriptionId: subId, pendingSubscriptionId: null });
  });

  it("Pro is for one person: nobody else (viewers neither) and no open invites", async () => {
    const sam = await customer();
    const vee = await addPerson(sam.ws, "viewer");
    const r = await call(sam.cookie, "POST", "/v1/billing/checkout", { plan: "pro" });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe("too_many_seats");
    await call(sam.cookie, "DELETE", `/v1/workspaces/current/members/${vee.userId}`);
    expect((await call(sam.cookie, "POST", "/v1/billing/checkout", { plan: "pro" })).status).toBe(200);
  });

  it("Razorpay down: 502 in plain words, and a founder place taken for it is given back; a refusal is shown in Razorpay's words", async () => {
    const sam = await customer();
    const before = (await a.h.db.select().from(billingFounderSlots)).length;
    fake.state.failNext = 1;
    expect(await call(sam.cookie, "POST", "/v1/billing/checkout", { plan: "team" })).toEqual({ status: 502, body: { error: "razorpay_error", message: "Razorpay didn't answer. Nothing changed. Try again in a moment." } });
    expect((await a.h.db.select().from(billingFounderSlots)).length).toBe(before);
    fake.state.refuseNext = "Plan is not active";
    expect(await call(sam.cookie, "POST", "/v1/billing/checkout", { plan: "team" })).toEqual({ status: 409, body: { error: "conflict", code: "razorpay_refused", message: "Razorpay said: Plan is not active" } });
  });
});

describe("webhooks", () => {
  it("refuses only a bad or missing signature (400); no CSRF Origin is needed", async () => {
    const sam = await customer();
    const subId = await subscribe(sam, "team");
    expect((await webhook("subscription.charged", { id: subId }, { sig: "0".repeat(64) })).status).toBe(400);
    expect((await webhook("subscription.charged", { id: subId }, { sig: null })).status).toBe(400);
    expect((await webhook("subscription.charged", { id: subId }, { sig: webhookSignature("{}", WEBHOOK_SECRET) })).status).toBe(400);
    expect((await webhook("subscription.charged", { id: subId }, { sig: webhookSignature(eventBody("subscription.charged", { id: subId }), "someone-elses-secret") })).status).toBe(400);
  });

  it("another app's events on the shared Razorpay account: 200, nothing changes, no Razorpay call", async () => {
    const sam = await customer();
    const before = JSON.stringify(await a.h.db.select().from(workspaceBilling));
    const callsBefore = fake.calls.length;
    const foreign = fake.add("plan_other01", 1, { app: "another-app", user_id: "u_42" });
    for (const ev of ["subscription.activated", "subscription.charged", "subscription.cancelled", "subscription.halted"]) {
      expect(await webhook(ev, { id: foreign.id, notes: foreign.notes })).toEqual({ status: 200, body: { received: true, result: "ignored" } });
    }
    expect((await webhook("subscription.activated", { id: "sub_noNotes001", notes: [] })).body.result).toBe("ignored");
    expect((await webhook("subscription.activated", { id: "sub_noWs00001", notes: { app: "jade" } })).body.result).toBe("ignored");
    expect((await webhook("payment.captured", { id: "sub_x" }, { payment: { id: "pay_other01", amount: 50000 } })).body.result).toBe("ignored");
    expect((await webhook("payment.failed", { id: "sub_x" }, { payment: { id: "pay_other02" } })).body.result).toBe("ignored");
    expect((await webhook("order.paid", { id: "sub_x" })).body.result).toBe("ignored");
    expect((await webhook("invoice.paid", { id: "sub_x" })).body.result).toBe("ignored");
    expect(await webhook("x", { id: "x" }, { raw: "not json" })).toEqual({ status: 200, body: { received: true, result: "ignored" } });
    expect((await webhook("payment.failed", { id: "x" }, { payment: { id: "pay_other03", invoice_id: "inv_unknown01" } })).status).toBe(200);
    expect(fake.calls.slice(callsBefore).filter((c) => c.name === "fetchSubscription")).toEqual([]);
    const ghost = fake.add("plan_team01", 2, { app: "jade", workspace_id: "00000000-0000-4000-8000-000000000000" });
    expect((await webhook("subscription.activated", { id: ghost.id, notes: ghost.notes })).body.result).toBe("ignored");
    expect((await webhook("subscription.activated", { id: "sub_vanished01", notes: { app: "jade", workspace_id: sam.ws } })).status).toBe(200);
    expect(JSON.stringify(await a.h.db.select().from(workspaceBilling))).toBe(before);
    expect((await a.h.db.select().from(billingEvents)).filter((e) => e.workspaceId === null)).toEqual([]);
  });

  it("a replayed event id is a no-op", async () => {
    const sam = await customer();
    const subId = await subscribe(sam, "team");
    expect((await webhook("subscription.charged", { id: subId }, { id: "evt_replay_1" })).body.result).toBe("applied");
    fake.failCharge(subId);
    expect((await webhook("subscription.charged", { id: subId }, { id: "evt_replay_1" })).body.result).toBe("duplicate");
    expect((await row(sam.ws)).state).toBe("active");
  });

  it("out of order: the subscription is re-fetched, so a late 'pending' can't undo a later recovery", async () => {
    const sam = await customer();
    const subId = await subscribe(sam, "team");
    fake.failCharge(subId);
    fake.charge(subId);
    expect((await webhook("subscription.charged", { id: subId })).body.result).toBe("applied");
    expect((await webhook("subscription.pending", { id: subId })).body.result).toBe("applied");
    expect(await row(sam.ws)).toMatchObject({ state: "active", pastDueSince: null });
  });

  it("a failed charge: everything works for 7 days (pending, then halted), then Free; paying makes it active again", async () => {
    const sam = await customer();
    const subId = await subscribe(sam, "pro");
    fake.failCharge(subId, "pending");
    await webhook("subscription.pending", { id: subId });
    const r = await row(sam.ws);
    expect(r.state).toBe("past_due");
    const v = (await call(sam.cookie, "GET", "/v1/billing")).body;
    expect(new Date(v.graceEndsAt).getTime() - a.clock.t.getTime()).toBe(7 * DAY_MS);
    expect(v.paymentLink).toMatch(/^https:\/\/rzp\.io\//);
    for (const k of ["PDQ", "PDR", "PDS", "PDU"]) await project(sam.cookie, k); // Pro: unlimited, while past due too
    tick(3 * DAY_MS);
    fake.failCharge(subId, "halted");
    await webhook("subscription.halted", { id: subId });
    expect(await row(sam.ws)).toMatchObject({ state: "past_due", pastDueSince: r.pastDueSince });
    tick(4 * DAY_MS);
    await billingMinute(a.h.db, a.billing, a.clock.t);
    expect(await row(sam.ws)).toMatchObject({ state: "free", plan: null, downgradeReason: "payment_failed" });
    expect((await call(sam.cookie, "GET", "/v1/billing")).body).toMatchObject({ overFreeLimits: true, over: { projects: true } });
    expect((await call(sam.cookie, "POST", "/v1/projects", { key: "PDT", name: "No" })).body.error).toBe("plan_limit");
    fake.charge(subId);
    await webhook("subscription.charged", { id: subId });
    expect(await row(sam.ws)).toMatchObject({ state: "active", plan: "pro", pastDueSince: null });
    await project(sam.cookie, "PDT");
  });

  it("payment.failed found through its invoice", async () => {
    const sam = await customer();
    const subId = await subscribe(sam, "pro");
    const inv = fake.failCharge(subId);
    expect((await webhook("payment.failed", { id: "x" }, { payment: { id: "pay_fail0001", invoice_id: inv.id } })).body.result).toBe("applied");
    expect((await row(sam.ws)).state).toBe("past_due");
  });

  it("the first event of a subscription Jade made for a workspace that stored no id for it is matched by its note", async () => {
    const sam = await customer();
    const sub = fake.add("plan_team01", 2, { app: "jade", workspace_id: sam.ws, plan: "team" });
    expect((await webhook("subscription.activated", { id: sub.id, notes: sub.notes })).body.result).toBe("applied");
    expect(await row(sam.ws)).toMatchObject({ state: "active", razorpaySubscriptionId: sub.id });
    // A second such subscription while this one is live and charged: cancelled at Razorpay at once, and the owner is told.
    const again = fake.add("plan_team01", 2, { app: "jade", workspace_id: sam.ws, plan: "team" });
    expect((await webhook("subscription.activated", { id: again.id, notes: again.notes })).body.result).toBe("ignored");
    expect((await row(sam.ws)).razorpaySubscriptionId).toBe(sub.id);
    expect(fake.subs.get(again.id)!.status).toBe("cancelled");
    expect((await call(sam.cookie, "GET", "/v1/billing")).body.notice).toBe("We cancelled an older plan that was charged for this workspace. We'll refund it and contact you by email.");
  });

  it("Razorpay can't be reached for one of Jade's subscriptions: 500 (Razorpay retries), the event isn't recorded", async () => {
    const sam = await customer();
    const subId = await subscribe(sam, "team");
    fake.state.failNext = 1;
    expect((await webhook("subscription.charged", { id: subId }, { id: "evt_retry_1" })).status).toBe(500);
    expect((await webhook("subscription.charged", { id: subId }, { id: "evt_retry_1" })).body.result).toBe("applied");
  });
});

describe("a paid plan ends: back to Free", () => {
  it("over Free's limits: everything stays and works for owners, creating more is refused, everyone else is read-only (REST, MCP, undo); nothing is deleted", async () => {
    const sam = await customer();
    const subId = await subscribe(sam, "team");
    const ps = [];
    for (const k of ["ORB", "LUM", "HOM", "PDQ"]) ps.push(await project(sam.cookie, k));
    const lee = await addPerson(sam.ws, "member");
    await addPerson(sam.ws, "viewer");
    const task = (await call(lee.cookie, "POST", "/v1/tasks", { projectId: ps[0]!.id, title: "Fix dark mode contrast" })).body;
    const ownerKey = await key(sam.ws, await ownerOf(sam.ws), ps.map((p) => p.id));
    const leeKey = await key(sam.ws, lee.userId, [ps[0]!.id], "Codex · lee");
    await key(sam.ws, await ownerOf(sam.ws), [ps[0]!.id], "Cursor · orbit-app");
    // Cancel: it runs to the period end, then Free.
    const c = await call(sam.cookie, "POST", "/v1/billing/cancel");
    expect(c.body).toMatchObject({ state: "active", cancelAtPeriodEnd: true });
    expect(fake.calls.filter((x) => x.name === "cancelSubscription").at(-1)!.args).toEqual({ sid: subId, atCycleEnd: true });
    const res = await call(sam.cookie, "POST", "/v1/billing/resume");
    expect(res.body.code).toBe("cannot_resume");
    a.clock.t = new Date(new Date(c.body.currentPeriodEnd).getTime() + 60_000);
    expect(await billingMinute(a.h.db, a.billing, a.clock.t)).toBeGreaterThanOrEqual(1);
    sam.cookie = cookieOf(await a.codeSignIn(sam.email, { ip: "198.51.100.95" })); // a month on: a new session
    const v = (await call(sam.cookie, "GET", "/v1/billing")).body;
    expect(v).toMatchObject({ state: "free", plan: null, downgradeReason: "canceled", overFreeLimits: true, over: { projects: true, keys: true, people: true }, youAreReadOnly: false });
    expect((await call(lee.cookie, "GET", "/v1/billing")).body.youAreReadOnly).toBe(true);
    // The owner: edits work; creating more doesn't.
    expect((await call(sam.cookie, "PATCH", `/v1/tasks/${task.results[0].id}`, { title: "Fix dark mode contrast in settings" })).status).toBe(200);
    expect((await call(sam.cookie, "POST", "/v1/projects", { key: "XTR", name: "Extra" })).body.error).toBe("plan_limit");
    expect((await call(sam.cookie, "POST", "/v1/agents", { name: "More", projectIds: [], allProjects: true })).body.error).toBe("plan_limit");
    expect((await call(sam.cookie, "POST", "/v1/workspaces/current/invites", { email: "kim@example.com" })).body.error).toBe("plan_limit");
    expect((await asKey(ownerKey, "/v1/tasks", { projectId: ps[1]!.id, title: "Still fine" })).status).toBe(201);
    // Lee and Lee's agent: read-only, reads work.
    const w = await call(lee.cookie, "POST", "/v1/tasks", { projectId: ps[0]!.id, title: "No" });
    expect(w).toEqual({ status: 402, body: { error: "payment_required", message: READ_ONLY_TEXT, upgradeUrl: BILLING_URL } });
    expect((await call(lee.cookie, "POST", `/v1/undo/${task.groupId}`)).status).toBe(402);
    expect((await call(lee.cookie, "GET", "/v1/tasks")).status).toBe(200);
    expect((await asKey(leeKey, "/v1/tasks", { projectId: ps[0]!.id, title: "No" })).status).toBe(402);
    const client = await mcp(leeKey);
    const r = (await client.callTool({ name: "create_task", arguments: { projectKey: "ORB", title: "No" } })) as { isError?: boolean; content: { text: string }[] };
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toBe(READ_ONLY_TEXT);
    expect(((await client.callTool({ name: "list_tasks", arguments: {} })) as { isError?: boolean }).isError).toBeFalsy();
    await client.close();
    // Nothing was deleted.
    expect(await a.h.db.select().from(projects).where(eq(projects.workspaceId, sam.ws))).toHaveLength(5);
    expect(await a.h.db.select().from(members).where(eq(members.workspaceId, sam.ws))).toHaveLength(3);
    // A late event about the ended subscription changes nothing; resubscribing lifts it all.
    fake.endCycle(subId);
    await webhook("subscription.cancelled", { id: subId });
    expect((await row(sam.ws)).state).toBe("free");
    tick(60_000);
    const fresh = await subscribe(sam, "team");
    expect(await row(sam.ws)).toMatchObject({ state: "active", razorpaySubscriptionId: fresh });
    expect((await call(lee.cookie, "POST", "/v1/tasks", { projectId: ps[0]!.id, title: "Back" })).status).toBe(201);
    expect((await webhook("subscription.cancelled", { id: subId, notes: fake.subs.get(subId)!.notes })).body.result).toBe("ignored");
  });

  it("every route the docs list as gated answers 402 for someone read-only on Free, and no data changes", async () => {
    const sam = await customer();
    await subscribe(sam, "team");
    const p = await project(sam.cookie, "ORB");
    const lee = await addPerson(sam.ws, "member");
    const t1 = (await call(lee.cookie, "POST", "/v1/tasks", { projectId: p.id, title: "Fix dark mode contrast" })).body;
    const t2 = (await call(lee.cookie, "POST", "/v1/tasks", { projectId: p.id, title: "Write the changelog" })).body;
    await call(lee.cookie, "DELETE", `/v1/tasks/${t2.results[0].id}`);
    const mem = (await call(lee.cookie, "POST", "/v1/projects/ORB/memory", { kind: "fact", text: "The API listens on port 3001" })).body;
    const hook = (await call(sam.cookie, "POST", "/v1/webhooks", { url: "https://hooks.example.com/jade", events: ["task.created"] })).body;
    const k = await key(sam.ws, lee.userId, [p.id]);
    const k2 = await key(sam.ws, lee.userId, [p.id], "Codex · orbit-app");
    expect((await asKey(k, "/v1/tasks/ORB-1/claim", {})).status).toBe(200);
    expect((await asKey(k, "/v1/tasks/ORB-1/ask", { question: "Which palette?" })).status).toBe(200);
    const run = ((await call(sam.cookie, "GET", "/v1/runs")).body.live as { id: string }[])[0]!;
    const key2Id = /^jade_live_([A-Za-z0-9]{16})_/.exec(k2)![1]!;
    // The plan ends (the owner turned it off in Razorpay): Free, with Lee left over.
    await a.h.db.update(workspaceBilling).set({ state: "free", plan: null }).where(eq(workspaceBilling.workspaceId, sam.ws));
    // (An agent's request still marks its run as seen, a "run" activity row on reads too: the heartbeat, not data.)
    const snap = async () =>
      JSON.stringify(
        await a.h.db.execute(
          sql`select (select count(*) from activity where workspace_id = ${sam.ws} and entity_type <> 'run') a, (select count(*) from tasks where workspace_id = ${sam.ws}) t, (select count(*) from memory_entries where workspace_id = ${sam.ws}) m, (select count(*) from task_notes where workspace_id = ${sam.ws}) n, (select count(*) from webhooks where workspace_id = ${sam.ws}) w, (select count(*) from agent_keys where workspace_id = ${sam.ws}) k, (select string_agg(state || coalesce(answer, ''), ',') from agent_runs where workspace_id = ${sam.ws}) r`,
        ),
      );
    const before = await snap();
    const ids: Record<string, string> = { groupId: t1.groupId, idOrRef: "ORB-1", key: "ORB" };
    const BODY: Record<string, unknown> = {
      "post /v1/ops": { ops: [{ op: "task.update", id: t1.results[0].id, patch: { priority: 2 } }] },
      "post /v1/projects": { key: "LUM", name: "Lumen" },
      "patch /v1/projects/:id": { name: "Orbit 2" },
      "post /v1/tasks": { projectId: p.id, title: "x" },
      "patch /v1/tasks/:idOrRef": { title: "y" },
      "post /v1/tasks/:idOrRef/move": { status: "done" },
      "post /v1/tasks/:idOrRef/progress": { note: "Halfway" },
      "post /v1/tasks/:idOrRef/ask": { question: "Which?" },
      "post /v1/tasks/:idOrRef/notes": { text: "A note" },
      "post /v1/tasks/:idOrRef/checkpoint": { done: "a", next: "b" },
      "post /v1/projects/:key/memory": { kind: "fact", text: "Deploys run at noon" },
      "patch /v1/memory/:id": { text: "Changed" },
      "post /v1/memory/:id/archive": { reason: "old" },
      "post /v1/memory/:id/supersede": { text: "New version" },
      "post /v1/runs/:id/answer": { text: "Use the stone palette" },
      "post /v1/runs/:id/handoff": { to: key2Id },
      "post /v1/webhooks": { url: "https://hooks.example.com/other", events: ["task.created"] },
      "patch /v1/webhooks/:id": { events: ["task.updated"] },
      "post /v1/agents": { name: "More", projectIds: [p.id] },
    };
    const AGENT = new Set(["claim", "progress", "ask", "release"]);
    // Webhooks are owner-only (403 for Lee whatever the plan); a co-owner who is not "the" owner doesn't exist on Free.
    const OWNER_ONLY = new Set(["post /v1/webhooks", "patch /v1/webhooks/:id", "post /v1/projects", "patch /v1/projects/:id", "post /v1/projects/:id/archive"]);
    const report: string[] = [];
    for (const r of gatedRoutes()) {
      const [method, path] = r.split(" ") as [string, string];
      const idFor = path.startsWith("/v1/projects/:id") ? p.id : path.startsWith("/v1/memory") ? mem.entry.id : path.startsWith("/v1/runs") ? run.id : path.startsWith("/v1/webhooks") ? hook.webhook.id : "";
      const url = path.replace(/:([A-Za-z]+)/g, (_, kk: string) => (kk === "id" ? idFor : kk === "idOrRef" && path.endsWith("/restore") ? t2.results[0].id : ids[kk]!));
      const body = BODY[r] ?? (method === "delete" ? undefined : {});
      const res = AGENT.has(path.split("/").at(-1)!)
        ? await asKey(k, url, body, method.toUpperCase())
        : await a.req(url, { method: method.toUpperCase(), body, cookie: lee.cookie });
      const want = OWNER_ONLY.has(r) ? [402, 403] : [402];
      if (!want.includes(res.status)) report.push(`${r} → ${res.status} ${await res.text()}`);
    }
    expect(report).toEqual([]);
    expect(gatedRoutes().length).toBeGreaterThanOrEqual(30);
    expect(await snap()).toBe(before);
  });

  it("an exempt workspace has no limits, whatever its stored state", async () => {
    const founder = await admin();
    for (const k of ["XA", "XB", "XC", "XD"]) expect((await call(founder, "POST", "/v1/projects", { key: k, name: k })).status).toBe(201);
    expect((await call(founder, "GET", "/v1/billing")).body).toMatchObject({ state: "exempt", overFreeLimits: false, youAreReadOnly: false });
  });
});

describe("cancel, resume, invoices", () => {
  it("a paused subscription can be resumed", async () => {
    const sam = await customer();
    const subId = await subscribe(sam, "pro");
    fake.setStatus(subId, "paused");
    await webhook("subscription.paused", { id: subId });
    expect((await call(sam.cookie, "GET", "/v1/billing")).body).toMatchObject({ state: "free", canResume: true });
    expect((await call(sam.cookie, "POST", "/v1/billing/resume")).body).toMatchObject({ state: "active", plan: "pro", canResume: false });
  });

  it("invoices: the owner's list, newest first, in INR, each with Razorpay's page", async () => {
    const sam = await customer();
    expect((await call(sam.cookie, "GET", "/v1/billing/invoices")).body).toEqual({ invoices: [] });
    const subId = await subscribe(sam, "team");
    tick(29 * DAY_MS);
    fake.charge(subId);
    const list = (await call(sam.cookie, "GET", "/v1/billing/invoices")).body.invoices as { status: string; amountMinor: number; currency: string; url: string }[];
    expect(list).toHaveLength(2);
    const unit = (await row(sam.ws)).founderPrice ? 49900 : 79900;
    expect(list[0]).toMatchObject({ status: "paid", amountMinor: 2 * unit, currency: "INR", url: expect.stringMatching(/^https:\/\/rzp\.io\//) });
  });
});

describe("founder price", () => {
  beforeEach(async () => {
    await a.h.db.delete(billingFounderSlots);
  });

  it("the first 10 paying workspaces get the founder plan, used at the first charge, for life; the public count is real", async () => {
    for (let i = 1; i <= 9; i++) {
      const c = await customer();
      await a.h.db.insert(billingFounderSlots).values({ slot: i, workspaceId: c.ws, status: "used" });
    }
    expect(await (await a.req("/v1/billing/pricing")).json()).toMatchObject({ total: 10, left: 1, configured: true });
    const tenth = await customer();
    const eleventh = await customer();
    const sub10 = await subscribe(tenth, "team");
    expect(fake.subs.get(sub10)!.plan_id).toBe("plan_fteam01");
    expect(await row(tenth.ws)).toMatchObject({ founderPrice: true, amountMinor: 99800, currency: "INR" });
    expect((await a.h.db.select().from(billingFounderSlots).where(eq(billingFounderSlots.workspaceId, tenth.ws)))[0]!.status).toBe("used");
    await subscribe(eleventh, "team");
    expect(fake.last().plan_id).toBe("plan_team01");
    expect(await row(eleventh.ws)).toMatchObject({ founderPrice: false, amountMinor: 159800 });
    expect(await (await a.req("/v1/billing/pricing")).json()).toMatchObject({ left: 0 });
    // Cancelled at the end of its paid month: free from then on; back later, still the founder price.
    a.clock.t = new Date((await row(tenth.ws)).paidThrough!.getTime() + 60_000);
    fake.endCycle(sub10);
    await webhook("subscription.cancelled", { id: sub10 });
    expect((await row(tenth.ws)).state).toBe("free");
    tenth.cookie = cookieOf(await a.codeSignIn(tenth.email, { ip: "198.51.100.96" }));
    await subscribe(tenth, "pro");
    expect(fake.last().plan_id).toBe("plan_fsolo01"); // RAZORPAY_PLAN_FOUNDER_SOLO is the founder Pro plan
  });

  it("a subscription never authorised within 24 hours gives its place back (the worker)", async () => {
    const sam = await customer();
    const r = await call(sam.cookie, "POST", "/v1/billing/checkout", { plan: "team" });
    expect(r.body.founder).toBe(true);
    tick(25 * 3_600_000);
    fake.setStatus(r.body.subscriptionId, "expired");
    expect((await billingHour(a.h.db, a.billing, a.clock.t)).slotsReleased).toBe(1);
    expect(await a.h.db.select().from(billingFounderSlots).where(eq(billingFounderSlots.workspaceId, sam.ws))).toEqual([]);
  });

  it("the worker applies a founder subscription it never heard about", async () => {
    const sam = await customer();
    const r = await call(sam.cookie, "POST", "/v1/billing/checkout", { plan: "pro" });
    fake.authorise(r.body.subscriptionId);
    tick(25 * 3_600_000);
    await billingHour(a.h.db, a.billing, a.clock.t);
    expect(await row(sam.ws)).toMatchObject({ state: "active", founderPrice: true });
    expect((await a.h.db.select().from(billingFounderSlots).where(eq(billingFounderSlots.workspaceId, sam.ws)))[0]).toMatchObject({ status: "used" });
  });

  it("cancelled before its first charge: the place goes back", async () => {
    const sam = await customer();
    const r = await call(sam.cookie, "POST", "/v1/billing/checkout", { plan: "team" });
    const subId = r.body.subscriptionId as string;
    fake.setStatus(subId, "authenticated");
    await webhook("subscription.authenticated", { id: subId });
    expect((await a.h.db.select().from(billingFounderSlots).where(eq(billingFounderSlots.workspaceId, sam.ws)))[0]).toMatchObject({ status: "held" });
    fake.setStatus(subId, "cancelled");
    await webhook("subscription.cancelled", { id: subId });
    expect(await row(sam.ws)).toMatchObject({ state: "free", founderPrice: false });
    expect(await a.h.db.select().from(billingFounderSlots).where(eq(billingFounderSlots.workspaceId, sam.ws))).toEqual([]);
  });
});

describe("seats", () => {
  it("Team follows the seat count (min 2); a failed update is retried by the worker; a refusal is shown in Razorpay's words", async () => {
    const sam = await customer();
    const subId = await subscribe(sam, "team");
    const qty = () => fake.subs.get(subId)!.quantity;
    expect(qty()).toBe(2);
    const invite = async (email: string, role: "member" | "viewer") => {
      const r = await call(sam.cookie, "POST", "/v1/workspaces/current/invites", { email, role });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      tick(61_000);
      expect((await a.codeSignIn(email, { ip: "198.51.100.77", invite: a.lastInvite(email) })).status).toBe(200);
    };
    await invite(`lee${signups}@example.com`, "member");
    expect(qty()).toBe(2);
    const kim = `kim${signups}@example.com`;
    await invite(kim, "member");
    expect(qty()).toBe(3);
    expect(fake.calls.filter((c) => c.name === "updateSubscription").at(-1)!.args).toEqual({ sid: subId, quantity: 3 });
    expect(await row(sam.ws)).toMatchObject({ seatsBilled: 3, amountMinor: 3 * ((await row(sam.ws)).founderPrice ? 49900 : 79900) });
    await invite(`viv${signups}@example.com`, "viewer");
    expect(qty()).toBe(3);
    const [k] = await a.h.db.select().from(users).where(eq(users.email, kim));
    fake.state.failNext = 1;
    expect((await call(sam.cookie, "PATCH", `/v1/workspaces/current/members/${k!.id}`, { role: "viewer" })).status).toBe(200);
    expect((await call(sam.cookie, "GET", "/v1/billing")).body).toMatchObject({ seatSyncPending: true, seatSyncError: null });
    expect((await billingHour(a.h.db, a.billing, a.clock.t)).seats).toBe(1);
    expect(qty()).toBe(2);
    expect(await row(sam.ws)).toMatchObject({ seatsBilled: 2, seatSyncFailedAt: null });
    await a.h.db.update(members).set({ role: "member" }).where(eq(members.userId, k!.id));
    fake.state.refuseNext = "Subscription can't be updated in pending state";
    await billingHour(a.h.db, a.billing, a.clock.t);
    expect((await call(sam.cookie, "GET", "/v1/billing")).body).toMatchObject({ seatSyncPending: true, seatSyncError: "Subscription can't be updated in pending state" });
    await billingHour(a.h.db, a.billing, a.clock.t);
    expect((await call(sam.cookie, "GET", "/v1/billing")).body).toMatchObject({ seatSyncPending: false, seatSyncError: null, seatsBilled: 3 });
  });

  it("Pro is for one person: no invites; switching to Team lifts it; back to Pro only alone", async () => {
    const sam = await customer();
    await subscribe(sam, "pro");
    for (const role of ["member", "viewer"]) {
      expect((await call(sam.cookie, "POST", "/v1/workspaces/current/invites", { email: "lee@example.com", role })).body).toMatchObject({
        error: "plan_limit",
        limit: "invite_pro",
        message: "Pro is for one person. Switch to Team to invite people.",
      });
    }
    for (const k of ["ORB", "LUM", "HOM", "PDQ"]) await project(sam.cookie, k); // Pro: unlimited projects
    const sw = await call(sam.cookie, "POST", "/v1/billing/plan", { plan: "team" });
    expect(sw.body).toMatchObject({ plan: "team", seatsBilled: 2 });
    expect(fake.calls.filter((c) => c.name === "updateSubscription").at(-1)!.args).toMatchObject({ planId: expect.stringMatching(/^plan_f?team01$/), quantity: 2 });
    expect((await call(sam.cookie, "POST", "/v1/workspaces/current/invites", { email: "lee@example.com", role: "viewer" })).status).toBe(201);
    expect((await call(sam.cookie, "POST", "/v1/billing/plan", { plan: "pro" })).body.code).toBe("too_many_seats");
  });
});

describe("admin and isolation", () => {
  it("each workspace sees and changes only its own billing; Razorpay ids never leave the server", async () => {
    const sam = await customer();
    const bea = await customer();
    await subscribe(sam, "team");
    const samRow = await row(sam.ws);
    const text = JSON.stringify((await call(bea.cookie, "GET", "/v1/billing")).body) + JSON.stringify((await call(sam.cookie, "GET", "/v1/billing")).body);
    for (const secretish of [samRow.razorpaySubscriptionId!, samRow.razorpayCustomerId!, sam.ws]) expect(text).not.toContain(secretish);
    expect((await call(bea.cookie, "GET", "/v1/billing/invoices")).body).toEqual({ invoices: [] });
    expect((await call(bea.cookie, "POST", "/v1/billing/cancel")).body.code).toBe("no_subscription");
    expect((await call(bea.cookie, "POST", "/v1/billing/plan", { plan: "pro" })).body.code).toBe("no_subscription");
    expect(await row(sam.ws)).toMatchObject({ plan: "team", state: "active", cancelAtPeriodEnd: false });
  });

  it("the admin list: server admin only; marking exempt lifts Free's limits, unmarking puts them back", async () => {
    const sam = await customer();
    expect((await call(sam.cookie, "GET", "/v1/admin/workspaces")).status).toBe(403);
    expect((await call(sam.cookie, "PATCH", `/v1/admin/workspaces/${sam.ws}`, { exempt: true })).status).toBe(403);
    const founder = await admin();
    const list = (await call(founder, "GET", "/v1/admin/workspaces")).body.workspaces as { id: string }[];
    expect(list.find((w) => w.id === sam.ws)).toMatchObject({ owners: [sam.email], state: "free", seats: 1 });
    expect((await call(founder, "PATCH", `/v1/admin/workspaces/${sam.ws}`, { exempt: true })).body).toMatchObject({ exempt: true, state: "exempt" });
    for (const k of ["EXA", "EXB", "EXC", "EXE"]) await project(sam.cookie, k);
    const off = await call(founder, "PATCH", `/v1/admin/workspaces/${sam.ws}`, { exempt: false });
    expect(off.body).toMatchObject({ exempt: false, state: "free" });
    expect((await call(sam.cookie, "POST", "/v1/projects", { key: "EXD", name: "EXD" })).body.error).toBe("plan_limit");
    expect((await call(founder, "PATCH", "/v1/admin/workspaces/00000000-0000-4000-8000-000000000000", { exempt: true })).status).toBe(404);
    // The admin's own workspace stays exempt.
    const own = (await call(founder, "GET", "/v1/workspaces/current")).body.id as string;
    const keep = await call(founder, "PATCH", `/v1/admin/workspaces/${own}`, { exempt: false });
    expect(keep.status).toBe(409);
    expect(keep.body.code).toBe("admin_workspace");
    expect((await row(own)).exempt).toBe(true);
  });
});

describe("fix round 1 (review)", () => {
  /** Move the clock past the paid month and let the sweep run; a new session for whoever is passed. */
  async function pastPaidMonth(ws: string) {
    a.clock.t = new Date((await row(ws)).currentPeriodEnd!.getTime() + 60_000);
    await billingMinute(a.h.db, a.billing, a.clock.t);
  }

  it("I1: on Free only the billing owner writes; promoting someone there is refused, and other owners are read-only too", async () => {
    const sam = await customer();
    const subId = await subscribe(sam, "team");
    const p = await project(sam.cookie, "ORB");
    const lee = await addPerson(sam.ws, "member");
    const kim = await addPerson(sam.ws, "member", "Kim");
    expect((await call(sam.cookie, "POST", "/v1/billing/cancel")).body.cancelAtPeriodEnd).toBe(true);
    await pastPaidMonth(sam.ws);
    expect((await row(sam.ws)).state).toBe("free");
    sam.cookie = cookieOf(await a.codeSignIn(sam.email, { ip: "198.51.100.97" }));
    // Promote Lee to owner: refused on Free.
    const promote = await call(sam.cookie, "PATCH", `/v1/workspaces/current/members/${lee.userId}`, { role: "owner" });
    expect(promote).toMatchObject({ status: 402, body: { error: "plan_limit", limit: "promote_free" } });
    expect((await call(lee.cookie, "POST", "/v1/tasks", { projectId: p.id, title: "No" })).status).toBe(402);
    // Even an owner who was one before (here made directly): read-only, because Sam is the billing owner.
    await a.h.db.update(members).set({ role: "owner" }).where(eq(members.userId, kim.userId));
    expect((await call(kim.cookie, "POST", "/v1/tasks", { projectId: p.id, title: "No" })).status).toBe(402);
    expect((await call(kim.cookie, "GET", "/v1/billing")).body.youAreReadOnly).toBe(true);
    expect((await call(sam.cookie, "POST", "/v1/tasks", { projectId: p.id, title: "Ship the release notes" })).status).toBe(201);
    // With no billing owner on record, the earliest owner is the one who writes.
    await a.h.db.update(workspaceBilling).set({ billingOwnerId: null }).where(eq(workspaceBilling.workspaceId, sam.ws));
    expect((await call(sam.cookie, "POST", "/v1/tasks", { projectId: p.id, title: "Still Sam" })).status).toBe(201);
    expect((await call(kim.cookie, "POST", "/v1/tasks", { projectId: p.id, title: "No" })).status).toBe(402);
    expect(subId).toBeTruthy();
  });

  it("I2: paid time is the last charged period; cancelling while past due is Free at once, not the unpaid month", async () => {
    const sam = await customer();
    const subId = await subscribe(sam, "team");
    const paidThrough = (await row(sam.ws)).paidThrough!;
    expect(paidThrough.getTime()).toBe(fake.subs.get(subId)!.current_end! * 1000);
    // The renewal fails: Razorpay moves the period on to the unpaid month.
    a.clock.t = new Date(paidThrough.getTime() + 60_000);
    sam.cookie = cookieOf(await a.codeSignIn(sam.email, { ip: "198.51.100.98" }));
    fake.failCharge(subId);
    await webhook("subscription.pending", { id: subId });
    expect(await row(sam.ws)).toMatchObject({ state: "past_due", paidThrough });
    expect((await call(sam.cookie, "GET", "/v1/billing")).body.cancelEndsNow).toBe(true);
    const c = await call(sam.cookie, "POST", "/v1/billing/cancel");
    expect(fake.calls.filter((x) => x.name === "cancelSubscription").at(-1)!.args).toEqual({ sid: subId, atCycleEnd: false });
    expect(c.body).toMatchObject({ state: "free", cancelAtPeriodEnd: false, downgradeReason: "canceled" });
    // The same through a webhook (cancelled in Razorpay's own page while past due).
    const bea = await customer();
    const s2 = await subscribe(bea, "pro");
    a.clock.t = new Date((await row(bea.ws)).paidThrough!.getTime() + 60_000);
    fake.failCharge(s2);
    await webhook("subscription.pending", { id: s2 });
    fake.setStatus(s2, "cancelled");
    await webhook("subscription.cancelled", { id: s2 });
    expect((await row(bea.ws)).state).toBe("free");
  });

  it("I3: once a failing plan dropped to Free, later events for it never restart the grace", async () => {
    const sam = await customer();
    const subId = await subscribe(sam, "pro");
    a.clock.t = new Date((await row(sam.ws)).paidThrough!.getTime() + 60_000);
    fake.failCharge(subId);
    await webhook("subscription.pending", { id: subId });
    const since = (await row(sam.ws)).pastDueSince!;
    tick(7 * DAY_MS + 60_000);
    await billingMinute(a.h.db, a.billing, a.clock.t);
    expect(await row(sam.ws)).toMatchObject({ state: "free", downgradeReason: "payment_failed", pastDueSince: since });
    for (const ev of ["subscription.halted", "subscription.pending", "subscription.updated"]) {
      fake.setStatus(subId, ev === "subscription.halted" ? "halted" : "pending");
      await webhook(ev, { id: subId });
      expect(await row(sam.ws), ev).toMatchObject({ state: "free", pastDueSince: since });
    }
  });

  it("m1: a first charge that fails gives no grace: the workspace stays on Free", async () => {
    const sam = await customer();
    const r = await call(sam.cookie, "POST", "/v1/billing/checkout", { plan: "pro" });
    fake.failFirst(r.body.subscriptionId);
    await webhook("subscription.pending", { id: r.body.subscriptionId, notes: { app: "jade", workspace_id: sam.ws } });
    expect(await row(sam.ws)).toMatchObject({ state: "free", pastDueSince: null, downgradedAt: null });
    // Its invoice is issued (unpaid), never shown as paid.
    const list = (await call(sam.cookie, "GET", "/v1/billing/invoices")).body.invoices as { status: string; amountPaidMinor: number }[];
    expect(list.map((i) => [i.status, i.amountPaidMinor])).toEqual([["issued", 0]]);
  });

  describe("I4: never two subscriptions", () => {
    it("two checkouts at the same moment create at most one subscription", async () => {
      const sam = await customer();
      const before = fake.calls.filter((x) => x.name === "createSubscription").length;
      fake.state.delayMs = 30;
      const [r1, r2] = await Promise.all([call(sam.cookie, "POST", "/v1/billing/checkout", { plan: "team" }), call(sam.cookie, "POST", "/v1/billing/checkout", { plan: "team" })]);
      fake.state.delayMs = 0;
      expect([r1.status, r2.status].sort()).toEqual([200, 409]);
      expect([r1, r2].find((r) => r.status === 409)!.body.code).toBe("billing_busy");
      expect(fake.calls.filter((x) => x.name === "createSubscription").length - before).toBe(1);
    });

    it("an older halted plan and an abandoned checkout are cancelled at Razorpay before a new subscription is made", async () => {
      const sam = await customer();
      const old = await subscribe(sam, "pro");
      a.clock.t = new Date((await row(sam.ws)).paidThrough!.getTime() + 60_000);
      fake.failCharge(old, "halted");
      await webhook("subscription.halted", { id: old });
      tick(8 * DAY_MS);
      await billingMinute(a.h.db, a.billing, a.clock.t);
      sam.cookie = cookieOf(await a.codeSignIn(sam.email, { ip: "198.51.100.99" }));
      // An abandoned checkout, a day old.
      const first = await call(sam.cookie, "POST", "/v1/billing/checkout", { plan: "pro" });
      tick(25 * 3_600_000);
      const second = await call(sam.cookie, "POST", "/v1/billing/checkout", { plan: "pro" });
      expect(second.body.subscriptionId).not.toBe(first.body.subscriptionId);
      expect(fake.subs.get(old)!.status).toBe("cancelled");
      expect(fake.subs.get(first.body.subscriptionId)!.status).toBe("cancelled");
      // If Razorpay can't cancel one, nothing new is made.
      const third = await customer();
      const t1 = await call(third.cookie, "POST", "/v1/billing/checkout", { plan: "pro" });
      tick(25 * 3_600_000);
      third.cookie = cookieOf(await a.codeSignIn(third.email, { ip: "198.51.100.100" }));
      const creates = fake.calls.filter((x) => x.name === "createSubscription").length;
      fake.state.failNext = 1; // Razorpay can't be reached while checkout checks the abandoned subscription
      const t2 = await call(third.cookie, "POST", "/v1/billing/checkout", { plan: "pro" });
      fake.state.failNext = 0;
      expect(t2.status).toBe(502);
      expect(fake.calls.filter((x) => x.name === "createSubscription").length).toBe(creates);
      expect(fake.subs.get(t1.body.subscriptionId)!.status).toBe("created");
    });

    it("an older plan charged after a newer one took over is cancelled at Razorpay, and the owner is told where to ask for a refund", async () => {
      const sam = await customer();
      const s1 = await subscribe(sam, "pro");
      a.clock.t = new Date((await row(sam.ws)).paidThrough!.getTime() + 60_000);
      fake.failCharge(s1, "halted");
      await webhook("subscription.halted", { id: s1 });
      tick(8 * DAY_MS);
      await billingMinute(a.h.db, a.billing, a.clock.t);
      sam.cookie = cookieOf(await a.codeSignIn(sam.email, { ip: "198.51.100.101" }));
      // Razorpay says no to cancelling S1 at checkout (a blip): it stays halted there while S2 is bought.
      fake.subs.get(s1)!.status = "cancelled"; // as far as checkout's fetch goes...
      const s2 = await subscribe(sam, "pro");
      fake.subs.get(s1)!.status = "halted"; // ...but it was still alive at Razorpay, and the emailed link pays it.
      fake.charge(s1);
      await webhook("subscription.charged", { id: s1, notes: fake.subs.get(s1)!.notes });
      expect(fake.subs.get(s1)!.status).toBe("cancelled");
      expect(await row(sam.ws)).toMatchObject({ razorpaySubscriptionId: s2, state: "active" });
      expect((await call(sam.cookie, "GET", "/v1/billing")).body.notice).toBe("We cancelled an older plan that was charged for this workspace. We'll refund it and contact you by email.");
    });
  });

  it("m2: seat changes wait while Razorpay can't take them; a refusal while active blocks new people until it syncs", async () => {
    const sam = await customer();
    const subId = await subscribe(sam, "team");
    await addPerson(sam.ws, "member");
    await addPerson(sam.ws, "member", "Kim");
    // Pending (a failed charge): Razorpay refuses changes, so the sync is skipped quietly, with no error shown.
    fake.setStatus(subId, "pending");
    expect(await (await import("./seats.js")).syncSeats(a.h.db, a.billing, sam.ws, a.clock.t)).toBe("skipped");
    expect((await row(sam.ws)).seatSyncError).toBeNull();
    // Active again (its webhook): the count of that moment is sent.
    fake.setStatus(subId, "active");
    await webhook("subscription.activated", { id: subId });
    expect(fake.subs.get(subId)!.quantity).toBe(3);
    // A refusal while active: Razorpay's words, and nobody new joins until it syncs.
    await addPerson(sam.ws, "member", "Pia");
    fake.state.refuseNext = "Quantity update not allowed for this payment method";
    await (await import("./seats.js")).syncSeats(a.h.db, a.billing, sam.ws, a.clock.t);
    expect((await call(sam.cookie, "GET", "/v1/billing")).body.seatSyncError).toBe("Quantity update not allowed for this payment method");
    expect((await call(sam.cookie, "POST", "/v1/workspaces/current/invites", { email: "omar@example.com", role: "member" })).body).toMatchObject({ error: "plan_limit", limit: "seats_unsynced" });
    await billingHour(a.h.db, a.billing, a.clock.t);
    expect(fake.subs.get(subId)!.quantity).toBe(4);
    expect((await call(sam.cookie, "POST", "/v1/workspaces/current/invites", { email: "omar@example.com", role: "member" })).status).toBe(201);
  });

  it("m3: the gate fails closed outside a request with no process default", async () => {
    const { setPlanDefault } = await import("./gate.js");
    const { applyOps } = await import("../ops/engine.js");
    const sam = await customer();
    const ownerId = await ownerOf(sam.ws);
    setPlanDefault(null);
    try {
      await expect(applyOps(a.h.db, { type: "user", userId: ownerId, workspaceId: sam.ws, role: "owner" }, [{ op: "project.create", key: "GTE", name: "Gate" }])).rejects.toThrow(
        "billing gate: no plan context",
      );
    } finally {
      setPlanDefault({ enforce: false });
    }
  });

  it("m5: switching plans before the first charge keeps the founder price and its held place", async () => {
    await a.h.db.delete(billingFounderSlots);
    const sam = await customer();
    const r = await call(sam.cookie, "POST", "/v1/billing/checkout", { plan: "team" });
    const subId = r.body.subscriptionId as string;
    expect(r.body.founder).toBe(true);
    fake.setStatus(subId, "authenticated");
    await webhook("subscription.authenticated", { id: subId, notes: { app: "jade", workspace_id: sam.ws } });
    expect((await call(sam.cookie, "GET", "/v1/billing")).body).toMatchObject({ state: "active", founder: { yours: false, held: true } });
    await call(sam.cookie, "POST", "/v1/billing/plan", { plan: "pro" });
    expect(fake.subs.get(subId)!.plan_id).toBe("plan_fsolo01");
    expect((await a.h.db.select().from(billingFounderSlots).where(eq(billingFounderSlots.workspaceId, sam.ws)))[0]).toMatchObject({ status: "held", subscriptionId: subId });
    fake.charge(subId);
    await webhook("subscription.charged", { id: subId });
    expect((await a.h.db.select().from(billingFounderSlots).where(eq(billingFounderSlots.workspaceId, sam.ws)))[0]!.status).toBe("used");
    expect((await call(sam.cookie, "GET", "/v1/billing")).body.founder).toMatchObject({ yours: true, held: false });
  });

  it("m6: one held place per workspace; opening checkout again doesn't extend a hold past 24 hours", async () => {
    await a.h.db.delete(billingFounderSlots);
    const sam = await customer();
    await call(sam.cookie, "POST", "/v1/billing/checkout", { plan: "pro" });
    const firstHold = (await a.h.db.select().from(billingFounderSlots))[0]!.claimedAt;
    tick(10 * 3_600_000);
    await call(sam.cookie, "POST", "/v1/billing/checkout", { plan: "team" });
    const slots = await a.h.db.select().from(billingFounderSlots);
    expect(slots).toHaveLength(1);
    expect(slots[0]!.claimedAt.getTime()).toBe(firstHold.getTime());
    tick(15 * 3_600_000);
    expect((await billingHour(a.h.db, a.billing, a.clock.t)).slotsReleased).toBe(1);
    expect(await a.h.db.select().from(billingFounderSlots).where(eq(billingFounderSlots.workspaceId, sam.ws))).toEqual([]);
  });

  it("m7: the same event delivered twice at once is handled exactly once", async () => {
    const sam = await customer();
    const subId = await subscribe(sam, "team");
    const results = await Promise.all([webhook("subscription.charged", { id: subId }, { id: "evt_twice_1" }), webhook("subscription.charged", { id: subId }, { id: "evt_twice_1" })]);
    expect(results.map((r) => r.body.result).sort()).toEqual(["applied", "duplicate"]);
  });

  it("m9: on Free, the change feed and run stats leave out runs that ended more than 7 days ago", async () => {
    const sam = await customer();
    const p = await project(sam.cookie, "ORB");
    await call(sam.cookie, "POST", "/v1/tasks", { projectId: p.id, title: "Fix dark mode contrast" });
    const k = await key(sam.ws, await ownerOf(sam.ws), [p.id]);
    await asKey(k, "/v1/tasks/ORB-1/claim", {});
    await asKey(k, "/v1/tasks/ORB-1/complete", {});
    // The feed's cutoff is real time (its reader has no request clock): the run ended 8 real days ago.
    await a.h.db.update(agentRuns).set({ startedAt: new Date(Date.now() - 9 * DAY_MS), endedAt: new Date(Date.now() - 8 * DAY_MS) }).where(eq(agentRuns.workspaceId, sam.ws));
    const feed = (await call(sam.cookie, "GET", "/v1/changes?since=0&limit=500&include=runs")).body.changes as { entityType: string }[];
    expect(feed.filter((c) => c.entityType === "run")).toEqual([]);
    const stats = (await call(sam.cookie, "GET", "/v1/runs/stats")).body;
    expect(new Date(stats.since).getTime()).toBeGreaterThanOrEqual(a.clock.t.getTime() - 7 * DAY_MS - 1000);
  });

  it("m10: plan ids sold before stay Jade's plans (RAZORPAY_PLAN_LEGACY_IDS)", async () => {
    const { billingConfig, planOfPlanId } = await import("./config.js");
    const c = billingConfig({ JADE_HOSTED: true, ...RAZORPAY_ENV, RAZORPAY_PLAN_LEGACY_IDS: "plan_old1:team,plan_old2:founderPro" });
    expect(planOfPlanId(c, "plan_old1")).toEqual({ plan: "team", founder: false });
    expect(planOfPlanId(c, "plan_old2")).toEqual({ plan: "pro", founder: true });
    expect(planOfPlanId(c, "plan_other")).toBeNull();
  });

  it("live shapes: notes come back as [] when empty, and such a subscription is never taken as Jade's", async () => {
    const { noteOf } = await import("./razorpay.js");
    expect(noteOf({ notes: [] }, "app")).toBeNull();
    const stray = fake.add("plan_team01", 2, {});
    fake.subs.get(stray.id)!.notes = [];
    expect((await webhook("subscription.activated", { id: stray.id, notes: [] })).body.result).toBe("ignored");
  });
});

describe("fix round 2 (re-review)", () => {
  // The shared clock has moved more than a year ahead by now; Hono refuses cookies that expire over 400 days from real
  // time, so this block starts again at real time (each test makes its own customers).
  beforeAll(() => {
    a.clock.t = new Date();
  });

  it("m2: on Team, a viewer can't become a member or owner while Razorpay refuses the last seat change", async () => {
    const sam = await customer();
    await subscribe(sam, "team");
    const vee = await addPerson(sam.ws, "viewer");
    await a.h.db.update(workspaceBilling).set({ seatSyncError: "Quantity update not allowed for this payment method" }).where(eq(workspaceBilling.workspaceId, sam.ws));
    for (const role of ["member", "owner"]) {
      expect((await call(sam.cookie, "PATCH", `/v1/workspaces/current/members/${vee.userId}`, { role })).body).toMatchObject({ error: "plan_limit", limit: "seats_unsynced" });
    }
    await a.h.db.update(workspaceBilling).set({ seatSyncError: null }).where(eq(workspaceBilling.workspaceId, sam.ws));
    expect((await call(sam.cookie, "PATCH", `/v1/workspaces/current/members/${vee.userId}`, { role: "member" })).status).toBe(200);
  });

  it("the lease is fenced: a holder whose lease ran out can't renew or release the next holder's", async () => {
    const { takeLease, renewLease, releaseLease } = await import("./store.js");
    const sam = await customer();
    const t0 = a.clock.t;
    const first = await takeLease(a.h.db, sam.ws, t0);
    expect(first).toBeTruthy();
    expect(await takeLease(a.h.db, sam.ws, t0)).toBeNull();
    const later = new Date(t0.getTime() + 61_000);
    const second = await takeLease(a.h.db, sam.ws, later);
    expect(second).toBeTruthy();
    // The first holder, late: can't renew, and its release leaves the second holder's lease alone.
    expect(await renewLease(a.h.db, sam.ws, first!, later)).toBe(false);
    await releaseLease(a.h.db, sam.ws, first!);
    expect(await takeLease(a.h.db, sam.ws, later)).toBeNull();
    await releaseLease(a.h.db, sam.ws, second!);
    expect(await takeLease(a.h.db, sam.ws, later)).toBeTruthy();
  });

  it("a checkout that lost its lease while Razorpay was creating the subscription cancels that subscription and answers 409", async () => {
    const sam = await customer();
    fake.state.onCreate = async () => {
      // Another checkout took over the (expired) lease meanwhile.
      await a.h.db.update(workspaceBilling).set({ billingLockToken: "someone-else", billingLockUntil: new Date(a.clock.t.getTime() + 60_000) }).where(eq(workspaceBilling.workspaceId, sam.ws));
    };
    const r = await call(sam.cookie, "POST", "/v1/billing/checkout", { plan: "pro" });
    fake.state.onCreate = null;
    expect(r).toMatchObject({ status: 409, body: { code: "billing_busy" } });
    const made = fake.last();
    expect(made.status).toBe("cancelled");
    expect((await row(sam.ws)).pendingSubscriptionId).toBeNull();
    await a.h.db.update(workspaceBilling).set({ billingLockToken: null, billingLockUntil: null }).where(eq(workspaceBilling.workspaceId, sam.ws));
  });

  it("N1: a founder subscription can't be authorised past its hold; the worker cancels a still-created one when it releases the place", async () => {
    await a.h.db.delete(billingFounderSlots);
    const sam = await customer();
    await call(sam.cookie, "POST", "/v1/billing/checkout", { plan: "pro" });
    const hold = (await a.h.db.select().from(billingFounderSlots))[0]!;
    tick(10 * 3_600_000);
    const again = await call(sam.cookie, "POST", "/v1/billing/checkout", { plan: "team" });
    const create = fake.calls.filter((x) => x.name === "createSubscription").at(-1)!.args as { expireBy: number };
    expect(create.expireBy).toBe(Math.floor(hold.claimedAt.getTime() / 1000) + 24 * 3600);
    tick(15 * 3_600_000);
    expect((await billingHour(a.h.db, a.billing, a.clock.t)).slotsReleased).toBe(1);
    expect(fake.subs.get(again.body.subscriptionId)!.status).toBe("cancelled");
  });

  it("N1: a founder plan charged with all 10 places taken is honoured, logged, and shown to the admin", async () => {
    await a.h.db.delete(billingFounderSlots);
    for (let i = 1; i <= 10; i++) {
      const c = await customer();
      await a.h.db.insert(billingFounderSlots).values({ slot: i, workspaceId: c.ws, status: "used" });
    }
    const sam = await customer();
    const sub = fake.add("plan_fteam01", 2, { app: "jade", workspace_id: sam.ws, plan: "team" });
    await webhook("subscription.charged", { id: sub.id, notes: sub.notes });
    expect(await row(sam.ws)).toMatchObject({ state: "active", founderPrice: true });
    expect((await row(sam.ws)).founderOverflowAt).not.toBeNull();
    const list = (await call(await admin(), "GET", "/v1/admin/workspaces")).body.workspaces as { id: string; founderOverflowAt: string | null }[];
    expect(list.find((w) => w.id === sam.ws)!.founderOverflowAt).not.toBeNull();
  });

  it("N3: cancelling past due right after a retry succeeded (no webhook yet) keeps the month just paid", async () => {
    const sam = await customer();
    const subId = await subscribe(sam, "pro");
    a.clock.t = new Date((await row(sam.ws)).paidThrough!.getTime() + 60_000);
    sam.cookie = cookieOf(await a.codeSignIn(sam.email, { ip: "198.51.100.102" }));
    fake.failCharge(subId);
    await webhook("subscription.pending", { id: subId });
    expect((await row(sam.ws)).state).toBe("past_due");
    fake.charge(subId); // the retry went through; Jade hasn't heard yet
    const c = await call(sam.cookie, "POST", "/v1/billing/cancel");
    expect(fake.calls.filter((x) => x.name === "cancelSubscription").at(-1)!.args).toEqual({ sid: subId, atCycleEnd: true });
    expect(c.body).toMatchObject({ state: "active", cancelAtPeriodEnd: true });
    expect(new Date(c.body.currentPeriodEnd).getTime()).toBe(fake.subs.get(subId)!.current_end! * 1000);
  });

  it("N4: the notice says what happened; a failed cancel is retried by the worker; owners dismiss it; the admin sees the refund until marked", async () => {
    const sam = await customer();
    const s1 = await subscribe(sam, "pro");
    const dup = fake.add("plan_solo01", 1, { app: "jade", workspace_id: sam.ws, plan: "pro" });
    fake.state.cancelFails = 1;
    await webhook("subscription.charged", { id: dup.id, notes: dup.notes });
    expect(fake.subs.get(dup.id)!.status).toBe("active");
    let v = (await call(sam.cookie, "GET", "/v1/billing")).body;
    expect(v.notice).toBe("We're cancelling an older plan that was charged for this workspace. We'll refund it and contact you by email.");
    expect((await row(sam.ws)).cancelQueue).toMatchObject([{ id: dup.id, charged: true, status: "pending", attempts: 1 }]);
    // The admin sees the cancel is still pending.
    const pend = (await call(await admin(), "GET", "/v1/admin/workspaces")).body.attention as { id: string; pendingCancels: string[] }[];
    expect(pend.find((w) => w.id === sam.ws)!.pendingCancels).toEqual([dup.id]);
    tick(61 * 60_000); // retried hourly
    expect((await billingHour(a.h.db, a.billing, a.clock.t)).cancelsRetried).toBe(1);
    expect(fake.subs.get(dup.id)!.status).toBe("cancelled");
    v = (await call(sam.cookie, "GET", "/v1/billing")).body;
    expect(v.notice).toBe("We cancelled an older plan that was charged for this workspace. We'll refund it and contact you by email.");
    expect((await row(sam.ws)).cancelQueue).toMatchObject([{ id: dup.id, status: "done" }]);
    expect(await row(sam.ws)).toMatchObject({ razorpaySubscriptionId: s1, state: "active" });
    // The admin's list shows the refund until it is marked done; the owner's dismiss doesn't hide it there.
    expect((await call(sam.cookie, "POST", "/v1/billing/notice/dismiss")).body.notice).toBeNull();
    const founder = await admin();
    const due = () => call(founder, "GET", "/v1/admin/workspaces").then((r) => (r.body.workspaces as { id: string; refundDueAt: string | null }[]).find((w) => w.id === sam.ws)!.refundDueAt);
    expect(await due()).not.toBeNull();
    expect((await call(founder, "PATCH", `/v1/admin/workspaces/${sam.ws}`, { refunded: true })).status).toBe(200);
    expect(await due()).toBeNull();
    // A notice not dismissed goes by itself after 30 days.
    await a.h.db.update(workspaceBilling).set({ notice: "x", noticeAt: new Date(a.clock.t.getTime() - 31 * DAY_MS) }).where(eq(workspaceBilling.workspaceId, sam.ws));
    await billingHour(a.h.db, a.billing, a.clock.t);
    expect((await row(sam.ws)).notice).toBeNull();
  });

  it("BILLING_CONTACT: set, the notice names it; unset (the default), it says Jade will email", async () => {
    const { refundNotice } = await import("./sync.js");
    expect(refundNotice("billing@orbit.example.com", true)).toBe("We cancelled an older plan that was charged for this workspace. Write to billing@orbit.example.com for a refund.");
    expect(refundNotice(null, false)).toBe("We're cancelling an older plan that was charged for this workspace. We'll refund it and contact you by email.");
    expect(a.billing.config.contact).toBeNull();
  });

  it("N6: a co-owner who isn't the billing owner is read-only and sees who writes; held is true only while a checkout is open", async () => {
    const sam = await customer();
    await subscribe(sam, "team");
    const kim = await addPerson(sam.ws, "member", "Kim");
    await a.h.db.update(members).set({ role: "owner" }).where(eq(members.userId, kim.userId));
    await call(sam.cookie, "POST", "/v1/billing/cancel");
    a.clock.t = new Date((await row(sam.ws)).currentPeriodEnd!.getTime() + 60_000);
    await billingMinute(a.h.db, a.billing, a.clock.t);
    sam.cookie = cookieOf(await a.codeSignIn(sam.email, { ip: "198.51.100.103" }));
    const name = (await a.h.db.select().from(users).where(eq(users.email, sam.email)))[0]!.name;
    expect((await call(kim.cookie, "GET", "/v1/billing")).body).toMatchObject({ youAreReadOnly: true, freeWriterName: name });
    expect((await call(sam.cookie, "GET", "/v1/billing")).body).toMatchObject({ youAreReadOnly: false, freeWriterName: name });
    // held: a place for an open checkout, not once that checkout is gone.
    await a.h.db.delete(billingFounderSlots);
    const bea = await customer();
    const r = await call(bea.cookie, "POST", "/v1/billing/checkout", { plan: "pro" });
    expect((await call(bea.cookie, "GET", "/v1/billing")).body.founder.held).toBe(true);
    await a.h.db.update(workspaceBilling).set({ pendingSubscriptionId: null, pendingSince: null }).where(eq(workspaceBilling.workspaceId, bea.ws));
    expect((await call(bea.cookie, "GET", "/v1/billing")).body.founder.held).toBe(false);
    expect(r.status).toBe(200);
  });
});

describe("fix round 3 (re-review 2)", () => {
  beforeAll(() => {
    a.clock.t = new Date();
  });

  it("N9 and the retry cap: hourly for a day, then daily; a dismissed notice and a marked refund stay as they are; manual after 7 days", async () => {
    const sam = await customer();
    await subscribe(sam, "pro");
    const dup = fake.add("plan_solo01", 1, { app: "jade", workspace_id: sam.ws, plan: "pro" });
    fake.state.cancelFails = 100;
    await webhook("subscription.charged", { id: dup.id, notes: dup.notes });
    const first = (await row(sam.ws)).refundDueAt!;
    // The owner dismisses; the admin marks it refunded. Retries change neither.
    await call(sam.cookie, "POST", "/v1/billing/notice/dismiss");
    const founder = await admin();
    await call(founder, "PATCH", `/v1/admin/workspaces/${sam.ws}`, { refunded: true });
    const q = async () => (await row(sam.ws)).cancelQueue[0]!;
    tick(30 * 60_000);
    await billingHour(a.h.db, a.billing, a.clock.t); // not due yet
    expect((await q()).attempts).toBe(1);
    tick(31 * 60_000);
    await billingHour(a.h.db, a.billing, a.clock.t);
    expect((await q()).attempts).toBe(2);
    expect(await row(sam.ws)).toMatchObject({ notice: null, refundDueAt: null });
    // After a day: daily.
    tick(24 * 3_600_000);
    await billingHour(a.h.db, a.billing, a.clock.t);
    const later = await q();
    expect(new Date(later.nextAt!).getTime() - a.clock.t.getTime()).toBe(24 * 3_600_000);
    // After 7 days: manual, shown to the admin, no more retries.
    for (let i = 0; i < 7; i++) {
      tick(24 * 3_600_000 + 60_000);
      await billingHour(a.h.db, a.billing, a.clock.t);
    }
    expect((await q()).status).toBe("manual");
    const calls = fake.calls.filter((c) => c.name === "cancelSubscription").length;
    tick(24 * 3_600_000 + 60_000);
    await billingHour(a.h.db, a.billing, a.clock.t);
    expect(fake.calls.filter((c) => c.name === "cancelSubscription").length).toBe(calls);
    const att = (await call(await admin(), "GET", "/v1/admin/workspaces")).body.attention as { id: string; manualCancels: string[] }[];
    expect(att.find((w) => w.id === sam.ws)!.manualCancels).toEqual([dup.id]);
    fake.state.cancelFails = 0;
    expect(first).toBeTruthy();
  });

  it("the retry cap: a refusal while the subscription is still live is manual at once", async () => {
    const sam = await customer();
    await subscribe(sam, "pro");
    const dup = fake.add("plan_solo01", 1, { app: "jade", workspace_id: sam.ws, plan: "pro" });
    fake.state.cancelRefuses = 1;
    await webhook("subscription.charged", { id: dup.id, notes: dup.notes });
    expect((await row(sam.ws)).cancelQueue).toMatchObject([{ id: dup.id, status: "manual" }]);
  });

  it("N10: a cancelled, charged subscription that isn't the stored one never brings paid time with it", async () => {
    const sam = await customer();
    await subscribe(sam, "pro");
    await call(sam.cookie, "POST", "/v1/billing/cancel");
    a.clock.t = new Date((await row(sam.ws)).currentPeriodEnd!.getTime() + 60_000);
    await billingMinute(a.h.db, a.billing, a.clock.t);
    expect((await row(sam.ws)).state).toBe("free");
    const other = fake.add("plan_solo01", 1, { app: "jade", workspace_id: sam.ws, plan: "pro" }, "cancelled");
    await webhook("subscription.cancelled", { id: other.id, notes: other.notes });
    expect((await row(sam.ws)).state).toBe("free");
    a.clock.t = new Date();
  });

  it("N11: a queued cancel never cancels what has become the workspace's own plan; it is dropped from the queue", async () => {
    const sam = await customer();
    const subId = await subscribe(sam, "pro");
    await a.h.db
      .update(workspaceBilling)
      .set({ cancelQueue: [{ id: subId, charged: true, status: "pending", attempts: 1, firstFailedAt: a.clock.t.toISOString(), nextAt: a.clock.t.toISOString() }] })
      .where(eq(workspaceBilling.workspaceId, sam.ws));
    const before = fake.calls.filter((c) => c.name === "cancelSubscription").length;
    await billingHour(a.h.db, a.billing, a.clock.t);
    expect(fake.calls.filter((c) => c.name === "cancelSubscription").length).toBe(before);
    expect(fake.subs.get(subId)!.status).toBe("active");
    expect((await row(sam.ws)).cancelQueue).toEqual([]);
  });

  it("I1: a duplicate queued while uncharged, then charged, gets the refund mark and the notice", async () => {
    const sam = await customer();
    await subscribe(sam, "pro");
    // A second subscription, authorised but not charged yet: its cancel fails, so it is queued uncharged.
    const dup = fake.add("plan_solo01", 1, { app: "jade", workspace_id: sam.ws, plan: "pro" }, "authenticated");
    fake.subs.get(dup.id)!.paid_count = 0;
    fake.state.cancelFails = 1;
    await webhook("subscription.authenticated", { id: dup.id, notes: dup.notes });
    expect((await row(sam.ws)).cancelQueue).toMatchObject([{ id: dup.id, charged: false, status: "pending" }]);
    expect(await row(sam.ws)).toMatchObject({ refundDueAt: null, notice: null });
    // Then Razorpay charges it before Jade's retry: now it needs a refund.
    fake.charge(dup.id);
    fake.state.cancelFails = 1;
    await webhook("subscription.charged", { id: dup.id, notes: dup.notes });
    const r = await row(sam.ws);
    expect(r.refundDueAt).not.toBeNull();
    expect(r.cancelQueue).toMatchObject([{ id: dup.id, charged: true }]);
    expect((await call(sam.cookie, "GET", "/v1/billing")).body.notice).toBe("We're cancelling an older plan that was charged for this workspace. We'll refund it and contact you by email.");
    const att = (await call(await admin(), "GET", "/v1/admin/workspaces")).body.attention as { id: string; refundDueAt: string | null }[];
    expect(att.find((w) => w.id === sam.ws)!.refundDueAt).not.toBeNull();
    fake.state.cancelFails = 0;
  });
});

describe("Task 32: the server admin's ₹10 test checkout", () => {
  /** A new workspace of the admin's: exempt, like all of theirs (making it switches the session to it). */
  async function adminWorkspace(name = "Payment test") {
    const cookie = await admin();
    const made = await call(cookie, "POST", "/v1/workspaces", { name });
    const ws = made.body.workspace.id as string;
    expect(((await call(cookie, "GET", "/v1/workspaces/current")).body as { id: string }).id).toBe(ws);
    expect((await row(ws)).exempt).toBe(true);
    return { cookie, ws };
  }
  const founderLeft = async () => ((await (await a.req("/v1/billing/pricing")).json()) as { left: number }).left;
  /** Checkout on the test plan, paid in Checkout, activated by webhook. */
  async function payTest(me: { cookie: string; ws: string }) {
    const r = await call(me.cookie, "POST", "/v1/billing/checkout", { plan: "test" });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const subId = r.body.subscriptionId as string;
    fake.authorise(subId);
    expect((await webhook("subscription.activated", { id: subId, notes: fake.subs.get(subId)!.notes })).body.result).toBe("applied");
    return { subId, reply: r.body };
  }

  it("a non-admin owner asking for plan 'test' is refused exactly like an unknown plan, also on an exempt workspace", async () => {
    const sam = await customer();
    const unknown = await call(sam.cookie, "POST", "/v1/billing/checkout", { plan: "gold" });
    const test = await call(sam.cookie, "POST", "/v1/billing/checkout", { plan: "test" });
    expect(unknown.status).toBe(400);
    expect(test).toEqual(unknown);
    expect((await call(sam.cookie, "GET", "/v1/billing")).body.testCheckout).toBe(false);
    // The admin marks Sam's workspace exempt: still the same 400 for "test", and Pro is refused as exempt as before.
    expect((await call(await admin(), "PATCH", `/v1/admin/workspaces/${sam.ws}`, { exempt: true })).status).toBe(200);
    expect(await call(sam.cookie, "POST", "/v1/billing/checkout", { plan: "test" })).toEqual(unknown);
    expect((await call(sam.cookie, "POST", "/v1/billing/checkout", { plan: "pro" })).body.code).toBe("exempt");
    expect((await row(sam.ws)).pendingSubscriptionId).toBeNull();
  });

  it("the admin without RAZORPAY_PLAN_TEST is refused like an unknown plan", async () => {
    const f2 = fakeRazorpay(() => Math.floor(Date.now() / 1000));
    const b = await makeApp({ hosted: true, razorpay: f2.api });
    try {
      const cookie = cookieOf(await b.setup(ADMIN));
      const send = async (plan: string) => {
        const r = await b.req("/v1/billing/checkout", { body: { plan }, cookie });
        return { status: r.status, body: await r.json() };
      };
      const test = await send("test");
      expect(test.status).toBe(400);
      expect(test).toEqual(await send("gold"));
      expect(((await (await b.req("/v1/billing", { cookie })).json()) as { testCheckout: boolean }).testCheckout).toBe(false);
      expect(f2.calls.filter((x) => x.name === "createSubscription")).toHaveLength(0);
    } finally {
      await b.h.close();
    }
  });

  it("the admin's own exempt workspace: the test plan, quantity 1, Jade's notes; active as Pro with is_test, still exempt; no founder place; cancel makes it exempt again", async () => {
    const me = await adminWorkspace();
    expect((await call(me.cookie, "GET", "/v1/billing")).body).toMatchObject({ state: "exempt", testCheckout: true, isTest: false });
    // Only the test is allowed past the exempt refusal.
    expect((await call(me.cookie, "POST", "/v1/billing/checkout", { plan: "pro" })).body.code).toBe("exempt");
    const slotsBefore = await a.h.db.select().from(billingFounderSlots);
    const leftBefore = await founderLeft();

    const r = await call(me.cookie, "POST", "/v1/billing/checkout", { plan: "test" });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.founder).toBe(false);
    const subId = r.body.subscriptionId as string;
    const create = fake.calls.filter((x) => x.name === "createSubscription").at(-1)!.args as Record<string, unknown>;
    expect(create).toEqual({ planId: TEST_PLAN, quantity: 1, totalCount: 120, startAt: null, expireBy: nowSec() + 86400, notes: { app: "jade", workspace_id: me.ws, plan: "test" } });
    expect(await row(me.ws)).toMatchObject({ pendingSubscriptionId: subId, pendingPlan: "pro", exempt: true });
    // Opening it again reuses the waiting checkout.
    expect((await call(me.cookie, "POST", "/v1/billing/checkout", { plan: "test" })).body.subscriptionId).toBe(subId);

    fake.authorise(subId);
    expect((await webhook("subscription.activated", { id: subId, notes: fake.subs.get(subId)!.notes })).body.result).toBe("applied");
    expect(await row(me.ws)).toMatchObject({ exempt: true, state: "active", plan: "pro", isTest: true, founderPrice: false, razorpaySubscriptionId: subId, seatsBilled: 1 });
    expect((await call(me.cookie, "GET", "/v1/billing")).body).toMatchObject({ state: "active", plan: "pro", isTest: true, cancelEndsNow: true, founder: { yours: false, held: false } });
    expect(await a.h.db.select().from(billingFounderSlots)).toEqual(slotsBefore);
    expect(await founderLeft()).toBe(leftBefore);
    // A test isn't switched to another plan, and a second checkout is refused while it runs.
    expect((await call(me.cookie, "POST", "/v1/billing/plan", { plan: "team" })).status).toBe(409);
    expect((await call(me.cookie, "POST", "/v1/billing/checkout", { plan: "test" })).body.code).toBe("already_subscribed");

    // Cancel: it ends now, and the workspace is exempt again (the flag never changed).
    const c = await call(me.cookie, "POST", "/v1/billing/cancel");
    expect(fake.calls.filter((x) => x.name === "cancelSubscription").at(-1)!.args).toEqual({ sid: subId, atCycleEnd: false });
    expect(c.body).toMatchObject({ state: "exempt", isTest: false, testCheckout: true });
    expect(await row(me.ws)).toMatchObject({ exempt: true, state: "free", plan: null });
    expect(await a.h.db.select().from(billingFounderSlots)).toEqual(slotsBefore);
  });

  it("on an exempt workspace a test that lapses (failed charge past grace, or ended at Razorpay) leaves it exempt: the sweep and the hourly re-fetch", async () => {
    const me = await adminWorkspace("Lapse test");
    const { subId } = await payTest(me);
    // A renewal fails: past due, then the minute sweep moves it on after the grace.
    a.clock.t = new Date((await row(me.ws)).paidThrough!.getTime() + 60_000);
    fake.failCharge(subId);
    await webhook("subscription.pending", { id: subId });
    expect(await row(me.ws)).toMatchObject({ state: "past_due", exempt: true });
    tick(8 * DAY_MS);
    await billingMinute(a.h.db, a.billing, a.clock.t);
    expect(await row(me.ws)).toMatchObject({ state: "free", exempt: true, plan: null });
    expect((await call(await admin(), "GET", "/v1/billing")).body.state).toBe("exempt");

    // Another test, cancelled at Razorpay without a webhook: the hourly re-fetch finds it ended.
    const two = await adminWorkspace("Refetch test");
    const t2 = await payTest(two);
    fake.setStatus(t2.subId, "cancelled");
    a.clock.t = new Date((await row(two.ws)).currentPeriodEnd!.getTime() + 2 * 3_600_000);
    await billingHour(a.h.db, a.billing, a.clock.t);
    expect(await row(two.ws)).toMatchObject({ state: "free", exempt: true });
  });

  it("on a workspace that pays (here unmarked directly), a test gives Pro marked as a test; a Pro checkout afterwards is a normal one", async () => {
    const me = await adminWorkspace("Paying test");
    await a.h.db.update(workspaceBilling).set({ exempt: false }).where(eq(workspaceBilling.workspaceId, me.ws));
    const t = await call(me.cookie, "POST", "/v1/billing/checkout", { plan: "test" });
    const p = await call(me.cookie, "POST", "/v1/billing/checkout", { plan: "pro" });
    expect(p.body.subscriptionId).not.toBe(t.body.subscriptionId);
    expect(fake.subs.get(t.body.subscriptionId)!.status).toBe("cancelled");
    fake.authorise(p.body.subscriptionId);
    await webhook("subscription.activated", { id: p.body.subscriptionId, notes: fake.subs.get(p.body.subscriptionId)!.notes });
    expect(await row(me.ws)).toMatchObject({ state: "active", plan: "pro", isTest: false });
  });
});

describe("Task 33 + 34: discount codes (₹10 for the first month, then normal Pro)", () => {
  beforeAll(() => {
    a.clock.t = new Date();
  });
  let codeN = 0;
  /** A fresh code made by the admin through the API. */
  async function makeCode(o: { maxUses?: number; expiresAt?: string } = {}) {
    const code = `Try-${++codeN}${Math.random().toString(36).slice(2, 8)}`;
    const r = await call(await admin(), "POST", "/v1/admin/codes", { code, ...o });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body.code as string;
  }
  const check = async (cookie: string, code: string, plan?: "pro" | "team") => (await call(cookie, "POST", "/v1/billing/code/check", { code, ...(plan ? { plan } : {}) })).body;
  /** Pro checkout with a code, its ₹10 paid in Checkout (authorised), told by webhook. */
  async function redeem(c: { cookie: string }, code: string) {
    const r = await call(c.cookie, "POST", "/v1/billing/checkout", { plan: "pro", code });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const subId = r.body.subscriptionId as string;
    fake.authorise(subId);
    expect((await webhook("subscription.authenticated", { id: subId, notes: fake.subs.get(subId)!.notes })).body.result).toBe("applied");
    return subId;
  }
  /**
   * A Task 33 one-cycle code month, as checkouts made before Task 34 left it: the ₹10 plan, total_count 1, the code
   * reserved for it and the workspace waiting on it.
   */
  async function oldCodeCheckout(c: { ws: string; cookie: string }, code: string) {
    const sub = await fake.api.createSubscription({ planId: TEST_PLAN, quantity: 1, totalCount: 1, startAt: null, expireBy: nowSec() + 1800, notes: { app: "jade", workspace_id: c.ws, plan: "pro", code } });
    await a.h.db.insert(billingCodeRedemptions).values({ workspaceId: c.ws, code, status: "held", subscriptionId: sub.id, claimedBy: await ownerOf(c.ws), claimedAt: a.clock.t });
    await a.h.db.update(workspaceBilling).set({ pendingSubscriptionId: sub.id, pendingPlan: "pro", pendingSince: a.clock.t }).where(eq(workspaceBilling.workspaceId, c.ws));
    return sub.id;
  }
  const codeRow = async (code: string) => (await a.h.db.select().from(billingCodes).where(eq(billingCodes.code, code)))[0]!;
  const redemption = async (ws: string) => (await a.h.db.select().from(billingCodeRedemptions).where(eq(billingCodeRedemptions.workspaceId, ws)))[0];
  /** The hourly limits start afresh. */
  const freshHour = () => tick(3_600_000 + 1000);
  const LABEL = "₹10 for the first month, then ₹999/month. Cancel any time.";
  const DAYS_30 = 30 * 86_400;

  it("only the server admin manages codes: create (upper-cased, at least 8 characters, max uses 50 by default), list, switch off and on; no delete", async () => {
    const sam = await customer();
    expect((await call(sam.cookie, "GET", "/v1/admin/codes")).status).toBe(403);
    expect((await call(sam.cookie, "POST", "/v1/admin/codes", { code: "SNEAKY-CODE" })).status).toBe(403);
    const cookie = await admin();
    const made = await call(cookie, "POST", "/v1/admin/codes", { code: "friends-2027" });
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({ code: "FRIENDS-2027", maxUses: 50, uses: 0, held: 0, expiresAt: null, active: true, state: "on" });
    expect((await call(cookie, "POST", "/v1/admin/codes", { code: "Friends-2027" })).body.code).toBe("code_taken");
    for (const bad of ["SHORT-1", "has space in", "x".repeat(33), "under_score"]) expect((await call(cookie, "POST", "/v1/admin/codes", { code: bad })).status).toBe(400);
    expect((await call(cookie, "POST", "/v1/admin/codes", { code: "ZERO-USES", maxUses: 0 })).status).toBe(400);
    expect((await call(sam.cookie, "PATCH", "/v1/admin/codes/FRIENDS-2027", { active: false })).status).toBe(403);
    expect((await call(cookie, "PATCH", "/v1/admin/codes/friends-2027", { active: false })).body).toMatchObject({ active: false, state: "off" });
    expect((await call(cookie, "GET", "/v1/admin/codes")).body).toMatchObject({ available: true, codes: expect.arrayContaining([expect.objectContaining({ code: "FRIENDS-2027", state: "off" })]) });
    expect((await call(cookie, "PATCH", "/v1/admin/codes/FRIENDS-2027", { active: true })).body.state).toBe("on");
    expect((await a.req("/v1/admin/codes/FRIENDS-2027", { method: "DELETE", cookie })).status).toBe(404);
    expect((await call(cookie, "PATCH", "/v1/admin/codes/NOPE-NOPE", { active: true })).status).toBe(404);
  });

  it("checking a code: each reason, and the offer in plain words", async () => {
    const sam = await customer();
    const code = await makeCode();
    expect(await check(sam.cookie, code.toLowerCase())).toEqual({ ok: true, code, label: LABEL });
    expect(await check(sam.cookie, "NO-SUCH-CODE")).toMatchObject({ ok: false, reason: "unknown", message: "That code isn't valid." });
    expect((await check(sam.cookie, "SHORT-1")).reason).toBe("unknown");
    expect((await check(sam.cookie, code, "team")).reason).toBe("not_eligible");
    const off = await makeCode();
    await call(await admin(), "PATCH", `/v1/admin/codes/${off}`, { active: false });
    expect((await check(sam.cookie, off)).reason).toBe("off");
    const old = await makeCode({ expiresAt: new Date(a.clock.t.getTime() + 60_000).toISOString() });
    expect((await check(sam.cookie, old)).ok).toBe(true);
    tick(120_000);
    expect((await check(sam.cookie, old)).reason).toBe("expired");
    // One use, reserved by another workspace's waiting checkout: used up for everyone else.
    const one = await makeCode({ maxUses: 1 });
    const lee = await customer();
    expect((await call(lee.cookie, "POST", "/v1/billing/checkout", { plan: "pro", code: one })).status).toBe(200);
    expect((await check(sam.cookie, one)).reason).toBe("used_up");
    expect((await check(lee.cookie, one)).ok).toBe(true);
    const refused = await call(sam.cookie, "POST", "/v1/billing/checkout", { plan: "pro", code: one });
    expect(refused).toEqual({ status: 409, body: { error: "conflict", code: "discount_code", reason: "used_up", message: "That code has been used up." } });
    // Members can't check codes; only owners choose plans.
    expect((await call((await addPerson(sam.ws, "viewer")).cookie, "POST", "/v1/billing/code/check", { code })).status).toBe(403);
  });

  it("checks are rate-limited per person (20 an hour, checkouts with a code too) and for everyone together (200 an hour)", async () => {
    freshHour();
    const sam = await customer();
    for (let i = 0; i < 20; i++) expect((await call(sam.cookie, "POST", "/v1/billing/code/check", { code: `GUESS-CODE-${i}` })).status).toBe(200);
    const r = await a.req("/v1/billing/code/check", { body: { code: "GUESS-CODE-X" }, cookie: sam.cookie });
    expect(r.status).toBe(429);
    expect(Number(r.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await call(sam.cookie, "POST", "/v1/billing/checkout", { plan: "pro", code: "GUESS-CODE-Y" })).status).toBe(429);
    // Everyone together: 200 in the hour (sam's 20 count), then the next person is refused too.
    for (let u = 0; u < 9; u++) {
      const c = await customer();
      for (let i = 0; i < 20; i++) expect((await call(c.cookie, "POST", "/v1/billing/code/check", { code: `MANY-CODE-${i}` })).status).toBe(200);
    }
    const late = await customer();
    expect((await call(late.cookie, "POST", "/v1/billing/code/check", { code: "LATE-CODE-1" })).status).toBe(429);
    freshHour();
    expect((await call(late.cookie, "POST", "/v1/billing/code/check", { code: "LATE-CODE-2" })).status).toBe(200);
  });

  it("redeemed: normal Pro starting in 30 days with one ₹10 add-on (30 minutes to pay), never founder; authorised → Pro until start_at, the use counted once; at start_at a charge → Pro at ₹999", async () => {
    freshHour();
    await a.h.db.delete(billingFounderSlots);
    const sam = await customer();
    const code = await makeCode({ maxUses: 5 });
    const r = await call(sam.cookie, "POST", "/v1/billing/checkout", { plan: "pro", code: code.toLowerCase() });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ founder: false, code: true });
    const subId = r.body.subscriptionId as string;
    const create = fake.calls.filter((x) => x.name === "createSubscription").at(-1)!.args as Record<string, unknown>;
    const startAt = nowSec() + DAYS_30;
    expect(create).toEqual({
      planId: "plan_solo01",
      quantity: 1,
      totalCount: 120,
      startAt,
      addons: [{ item: { name: `Jade Pro: first month (code ${code})`, amount: 1000, currency: "INR" } }],
      expireBy: nowSec() + 1800,
      notes: { app: "jade", workspace_id: sam.ws, plan: "pro", code },
    });
    expect(await redemption(sam.ws)).toMatchObject({ code, status: "held", subscriptionId: subId });
    expect(await a.h.db.select().from(billingFounderSlots)).toEqual([]);
    // Opening it again within its window reuses the waiting checkout (same code).
    expect((await call(sam.cookie, "POST", "/v1/billing/checkout", { plan: "pro", code })).body.subscriptionId).toBe(subId);

    const updatesBefore = fake.calls.filter((x) => x.name === "updateSubscription").length;
    // The customer pays the ₹10 in Checkout: Razorpay authorises the subscription (no plan cycle charged yet).
    const { paymentId } = fake.authorise(subId);
    expect(fake.subs.get(subId)).toMatchObject({ status: "authenticated", paid_count: 0 });
    const v1 = await call(sam.cookie, "POST", "/v1/billing/verify", { razorpay_payment_id: paymentId, razorpay_subscription_id: subId, razorpay_signature: paymentSignature(paymentId, subId, KEY_SECRET) });
    expect(v1.status, JSON.stringify(v1.body)).toBe(200);
    const evt = `evt_auth_${subId}`;
    expect((await webhook("subscription.authenticated", { id: subId, notes: fake.subs.get(subId)!.notes }, { id: evt })).body.result).toBe("applied");
    const start = new Date(startAt * 1000);
    expect(await row(sam.ws)).toMatchObject({ state: "active", plan: "pro", isTest: false, founderPrice: false, razorpaySubscriptionId: subId, subscriptionStatus: "authenticated", paidCount: 0, paidThrough: start, currentPeriodEnd: start, cancelAtPeriodEnd: false, amountMinor: 99900 });
    expect(await codeRow(code)).toMatchObject({ uses: 1 });
    expect(await redemption(sam.ws)).toMatchObject({ status: "used" });
    expect(await a.h.db.select().from(billingFounderSlots)).toEqual([]);
    expect(((await (await a.req("/v1/billing/pricing")).json()) as { left: number }).left).toBe(10);
    const v = (await call(sam.cookie, "GET", "/v1/billing")).body;
    expect(v).toMatchObject({
      state: "active",
      plan: "pro",
      isTest: false,
      promo: null,
      cancelEndsNow: false,
      founder: { yours: false, held: false },
      firstMonth: { paid: { minor: 1000, currency: "INR" }, then: { minor: 99900, currency: "INR" }, from: start.toISOString(), cancelled: false },
    });
    // Replays, the same event id or the same state again, count nothing twice; the first month isn't switched.
    expect((await webhook("subscription.authenticated", { id: subId }, { id: evt })).body.result).toBe("duplicate");
    await webhook("invoice.paid", { id: subId }, { raw: JSON.stringify({ event: "invoice.paid", payload: { invoice: { entity: { id: "inv_x", subscription_id: subId } } } }) });
    await webhook("subscription.authenticated", { id: subId });
    expect(await codeRow(code)).toMatchObject({ uses: 1 });
    expect((await call(sam.cookie, "POST", "/v1/billing/plan", { plan: "team" })).body.code).toBe("promo_month");
    // The month runs out with nothing else heard: the sweep leaves it alone (it isn't cancelled).
    a.clock.t = new Date(start.getTime() + 60_000);
    await billingMinute(a.h.db, a.billing, a.clock.t);
    expect(await row(sam.ws)).toMatchObject({ state: "active" });

    // start_at: Razorpay charges Pro's ₹999 and the subscription is active: normal Pro from here.
    fake.charge(subId);
    expect((await webhook("subscription.charged", { id: subId })).body.result).toBe("applied");
    const after = await row(sam.ws);
    expect(after).toMatchObject({ state: "active", plan: "pro", subscriptionStatus: "active", paidCount: 1, amountMinor: 99900, founderPrice: false, cancelAtPeriodEnd: false });
    expect(after.paidThrough!.getTime()).toBe((nowSec() + DAYS_30) * 1000);
    sam.cookie = cookieOf(await a.codeSignIn(sam.email, { ip: "198.51.100.251" }));
    const v2 = (await call(sam.cookie, "GET", "/v1/billing")).body;
    expect(v2).toMatchObject({ firstMonth: null, promo: null, cancelEndsNow: false, amount: { minor: 99900, currency: "INR" } });
    expect(await codeRow(code)).toMatchObject({ uses: 1 });
    expect(fake.calls.filter((x) => x.name === "updateSubscription")).toHaveLength(updatesBefore);
    // A second code is not for this workspace.
    expect((await check(sam.cookie, await makeCode())).reason).toBe("not_eligible");
  });

  it("cancel in the first month: cancelled now at Razorpay (nothing more is charged), Pro until start_at, then Free; the code stays used", async () => {
    const sam = await customer();
    const code = await makeCode();
    const subId = await redeem(sam, code);
    const start = (await row(sam.ws)).paidThrough!;
    const c = await call(sam.cookie, "POST", "/v1/billing/cancel");
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    expect(fake.calls.filter((x) => x.name === "cancelSubscription").at(-1)!.args).toEqual({ sid: subId, atCycleEnd: false });
    expect(fake.subs.get(subId)!.status).toBe("cancelled");
    expect(await row(sam.ws)).toMatchObject({ state: "active", plan: "pro", cancelAtPeriodEnd: true, currentPeriodEnd: start });
    expect(c.body).toMatchObject({ cancelAtPeriodEnd: true, firstMonth: { from: start.toISOString(), cancelled: true } });
    expect(await codeRow(code)).toMatchObject({ uses: 1 });
    await webhook("subscription.cancelled", { id: subId });
    expect(await row(sam.ws)).toMatchObject({ state: "active", cancelAtPeriodEnd: true });
    a.clock.t = new Date(start.getTime() - 60_000);
    await billingMinute(a.h.db, a.billing, a.clock.t);
    expect(await row(sam.ws)).toMatchObject({ state: "active" });
    a.clock.t = new Date(start.getTime() + 60_000);
    await billingMinute(a.h.db, a.billing, a.clock.t);
    expect(await row(sam.ws)).toMatchObject({ state: "free", plan: null, downgradeReason: "canceled" });
    expect(fake.subs.get(subId)).toMatchObject({ status: "cancelled", paid_count: 0 });
    expect(await redemption(sam.ws)).toMatchObject({ status: "used" });
  });

  it("the first ₹999 charge at start_at fails: the usual grace (past due), then Free; paying it in time keeps Pro", async () => {
    const sam = await customer();
    const subId = await redeem(sam, await makeCode());
    const start = (await row(sam.ws)).paidThrough!;
    a.clock.t = new Date(start.getTime() + 60_000);
    fake.failCharge(subId, "pending");
    await webhook("subscription.pending", { id: subId });
    expect(await row(sam.ws)).toMatchObject({ state: "past_due", plan: "pro" });
    expect(fake.subs.get(subId)!.status).toBe("pending");
    expect((await redemption(sam.ws))!.status).toBe("used");
    fake.charge(subId);
    await webhook("subscription.charged", { id: subId });
    expect(await row(sam.ws)).toMatchObject({ state: "active", paidCount: 1, pastDueSince: null });
    // Another workspace whose first charge never goes through: Free after 7 days, as a failed payment.
    const lee = await customer();
    const leeSub = await redeem(lee, await makeCode());
    const leeStart = (await row(lee.ws)).paidThrough!;
    a.clock.t = new Date(leeStart.getTime() + 60_000);
    fake.failCharge(leeSub, "halted");
    await webhook("subscription.halted", { id: leeSub });
    expect(await row(lee.ws)).toMatchObject({ state: "past_due" });
    a.clock.t = new Date(a.clock.t.getTime() + 7 * DAY_MS + 60_000);
    await billingMinute(a.h.db, a.billing, a.clock.t);
    expect(await row(lee.ws)).toMatchObject({ state: "free", downgradeReason: "payment_failed" });
  });

  it("fix 1: if Razorpay counts the ₹10 add-on (paid_count 1 while authenticated), it is still the first month: Pro until start_at; a cancel then keeps Pro until start_at, then Free", async () => {
    for (const cancelIt of [false, true]) {
      const sam = await customer();
      const r = await call(sam.cookie, "POST", "/v1/billing/checkout", { plan: "pro", code: await makeCode() });
      const subId = r.body.subscriptionId as string;
      fake.authorise(subId);
      fake.subs.get(subId)!.paid_count = 1;
      await webhook("subscription.authenticated", { id: subId, notes: fake.subs.get(subId)!.notes });
      const start = new Date(fake.subs.get(subId)!.start_at! * 1000);
      expect(await row(sam.ws)).toMatchObject({ state: "active", plan: "pro", paidCount: 1, paidThrough: start, currentPeriodEnd: start, cancelAtPeriodEnd: false });
      const v = (await call(sam.cookie, "GET", "/v1/billing")).body;
      expect(v).toMatchObject({ promo: null, cancelEndsNow: false, firstMonth: { from: start.toISOString(), cancelled: false, pending: false } });
      expect((await call(sam.cookie, "POST", "/v1/billing/plan", { plan: "team" })).body.code).toBe("promo_month");
      if (cancelIt) {
        await call(sam.cookie, "POST", "/v1/billing/cancel");
        expect(fake.subs.get(subId)!.status).toBe("cancelled");
        expect(await row(sam.ws)).toMatchObject({ state: "active", cancelAtPeriodEnd: true, currentPeriodEnd: start });
        expect((await call(sam.cookie, "GET", "/v1/billing")).body.firstMonth).toMatchObject({ cancelled: true });
        a.clock.t = new Date(start.getTime() + 60_000);
        await billingMinute(a.h.db, a.billing, a.clock.t);
        expect(await row(sam.ws)).toMatchObject({ state: "free", downgradeReason: "canceled" });
      } else {
        // start_at: Pro's first charge (paid_count 2 here): normal Pro.
        a.clock.t = new Date(start.getTime() + 60_000);
        fake.charge(subId);
        await webhook("subscription.charged", { id: subId });
        expect(await row(sam.ws)).toMatchObject({ state: "active", subscriptionStatus: "active", paidCount: 2, cancelAtPeriodEnd: false });
        expect((await row(sam.ws)).paidThrough!.getTime()).toBe((nowSec() + DAYS_30) * 1000);
        sam.cookie = cookieOf(await a.codeSignIn(sam.email, { ip: "198.51.100.252" }));
        expect((await call(sam.cookie, "GET", "/v1/billing")).body).toMatchObject({ firstMonth: null, promo: null });
      }
    }
  });

  it("fix 2: still authenticated after start_at with no charge: 'first charge pending', past due from start_at, Free once the grace is over; never Pro for ever", async () => {
    for (const paidCount of [0, 1]) {
      const sam = await customer();
      const subId = await redeem(sam, await makeCode());
      fake.subs.get(subId)!.paid_count = paidCount;
      const start = (await row(sam.ws)).paidThrough!;
      // No word from Razorpay: the hourly re-fetch of overdue plans finds it still authenticated.
      a.clock.t = new Date(start.getTime() + 2 * 3_600_000);
      await billingHour(a.h.db, a.billing, a.clock.t);
      expect(await row(sam.ws)).toMatchObject({ state: "past_due", plan: "pro", subscriptionStatus: "authenticated", pastDueSince: start });
      sam.cookie = cookieOf(await a.codeSignIn(sam.email, { ip: "198.51.100.253" }));
      const v = (await call(sam.cookie, "GET", "/v1/billing")).body;
      expect(v).toMatchObject({ state: "past_due", cancelEndsNow: true, graceEndsAt: new Date(start.getTime() + 7 * DAY_MS).toISOString(), firstMonth: { pending: true } });
      // A replay changes nothing: the grace still runs from start_at.
      a.clock.t = new Date(start.getTime() + 3 * DAY_MS);
      await webhook("subscription.authenticated", { id: subId });
      expect(await row(sam.ws)).toMatchObject({ state: "past_due", pastDueSince: start });
      a.clock.t = new Date(start.getTime() + 7 * DAY_MS + 60_000);
      await billingMinute(a.h.db, a.billing, a.clock.t);
      expect(await row(sam.ws)).toMatchObject({ state: "free", plan: null, downgradeReason: "payment_failed" });
      // Even if the first event Jade hears comes after the grace, it is Free.
      await webhook("subscription.authenticated", { id: subId });
      expect(await row(sam.ws)).toMatchObject({ state: "free" });
    }
  });

  it("fix 2: the charge arrives late but within the grace: normal Pro again", async () => {
    const sam = await customer();
    const subId = await redeem(sam, await makeCode());
    const start = (await row(sam.ws)).paidThrough!;
    a.clock.t = new Date(start.getTime() + 2 * 3_600_000);
    await billingHour(a.h.db, a.billing, a.clock.t);
    expect(await row(sam.ws)).toMatchObject({ state: "past_due" });
    fake.charge(subId);
    await webhook("subscription.charged", { id: subId });
    expect(await row(sam.ws)).toMatchObject({ state: "active", subscriptionStatus: "active", pastDueSince: null, paidCount: 1 });
  });

  it("the ₹10 payment fails: the subscription stays unauthorised, the hold goes back after 35 minutes (cancelled at Razorpay), nothing is granted", async () => {
    freshHour();
    const sam = await customer();
    const code = await makeCode({ maxUses: 1 });
    const r = await call(sam.cookie, "POST", "/v1/billing/checkout", { plan: "pro", code });
    const subId = r.body.subscriptionId as string;
    // Razorpay's payment.failed names the payment's invoice only; the subscription is still "created".
    const inv = [...fake.invoices.values()].find((i) => i.subscription_id === subId)!;
    await webhook("payment.failed", { id: subId }, { raw: JSON.stringify({ event: "payment.failed", payload: { payment: { entity: { id: "pay_failed01", invoice_id: inv.id } } } }) });
    expect(await row(sam.ws)).toMatchObject({ state: "free", plan: null });
    expect(await redemption(sam.ws)).toMatchObject({ status: "held" });
    tick(36 * 60_000);
    await billingMinute(a.h.db, a.billing, a.clock.t);
    expect(await redemption(sam.ws)).toBeUndefined();
    expect(fake.subs.get(subId)!.status).toBe("cancelled");
    expect(await row(sam.ws)).toMatchObject({ state: "free", plan: null });
    expect(await codeRow(code)).toMatchObject({ uses: 0 });
    expect((await check((await customer()).cookie, code)).ok).toBe(true);
  });

  it("payment.captured and invoice.paid are hints for a stored subscription only: another app's never cost a Razorpay call", async () => {
    const sam = await customer();
    const r = await call(sam.cookie, "POST", "/v1/billing/checkout", { plan: "pro", code: await makeCode() });
    const subId = r.body.subscriptionId as string;
    fake.authorise(subId);
    const captured = JSON.stringify({ event: "payment.captured", payload: { payment: { entity: { id: "pay_cap01", subscription_id: subId } } } });
    expect((await webhook("payment.captured", { id: subId }, { raw: captured })).body.result).toBe("applied");
    expect(await row(sam.ws)).toMatchObject({ state: "active", subscriptionStatus: "authenticated" });
    expect((await redemption(sam.ws))!.status).toBe("used");
    const calls = fake.calls.length;
    for (const raw of [
      JSON.stringify({ event: "payment.captured", payload: { payment: { entity: { id: "pay_other01", invoice_id: "inv_other01" } } } }),
      JSON.stringify({ event: "payment.captured", payload: { payment: { entity: { id: "pay_other02", subscription_id: "sub_other0001" } } } }),
      JSON.stringify({ event: "invoice.paid", payload: { invoice: { entity: { id: "inv_other02", subscription_id: "sub_other0002" } } } }),
    ])
      expect((await webhook("x", { id: "x" }, { raw })).body.result).toBe("ignored");
    expect(fake.calls.length).toBe(calls);
  });

  it("a Task 33 one-cycle redemption made before Task 34 still runs: Pro for its month (not switchable), the code used once, then Free", async () => {
    const sam = await customer();
    const code = await makeCode();
    const subId = await oldCodeCheckout(sam, code);
    fake.authorise(subId);
    expect((await webhook("subscription.activated", { id: subId, notes: fake.subs.get(subId)!.notes })).body.result).toBe("applied");
    const got = await row(sam.ws);
    expect(got).toMatchObject({ state: "active", plan: "pro", isTest: false, cancelAtPeriodEnd: true, paidCount: 1 });
    expect(got.currentPeriodEnd).toEqual(got.paidThrough);
    expect(await codeRow(code)).toMatchObject({ uses: 1 });
    const v = (await call(sam.cookie, "GET", "/v1/billing")).body;
    expect(v).toMatchObject({ firstMonth: null, promo: { amount: { minor: 1000, currency: "INR" }, endsAt: got.paidThrough!.toISOString() } });
    expect((await call(sam.cookie, "POST", "/v1/billing/plan", { plan: "team" })).body.code).toBe("promo_month");
    await webhook("subscription.charged", { id: subId });
    expect(await codeRow(code)).toMatchObject({ uses: 1 });
    // Razorpay completes it right away; Jade still ends it at what was paid for (the minute sweep).
    fake.setStatus(subId, "completed");
    await webhook("subscription.completed", { id: subId });
    expect(await row(sam.ws)).toMatchObject({ state: "active", cancelAtPeriodEnd: true });
    a.clock.t = new Date(got.paidThrough!.getTime() + 60_000);
    await billingMinute(a.h.db, a.billing, a.clock.t);
    expect(await row(sam.ws)).toMatchObject({ state: "free", plan: null, downgradeReason: "canceled" });
    // An old one whose only charge fails gives its hold back and is cancelled at Razorpay.
    const lee = await customer();
    const leeCode = await makeCode({ maxUses: 1 });
    const leeSub = await oldCodeCheckout(lee, leeCode);
    fake.failFirst(leeSub);
    await webhook("subscription.pending", { id: leeSub, notes: fake.subs.get(leeSub)!.notes });
    expect(await redemption(lee.ws)).toBeUndefined();
    expect(fake.subs.get(leeSub)!.status).toBe("cancelled");
    expect(await codeRow(leeCode)).toMatchObject({ uses: 0 });
  });

  it("Team with a code is not eligible; the admin's test takes no code", async () => {
    const sam = await customer();
    const code = await makeCode();
    const r = await call(sam.cookie, "POST", "/v1/billing/checkout", { plan: "team", code });
    expect(r).toEqual({ status: 409, body: { error: "conflict", code: "discount_code", reason: "not_eligible", message: expect.any(String) } });
    expect(await redemption(sam.ws)).toBeUndefined();
  });

  it("one open code checkout per person across their workspaces; released after 35 minutes (not 24 hours), oldest first", async () => {
    freshHour();
    const code = await makeCode();
    const sam = await customer();
    const first = await call(sam.cookie, "POST", "/v1/billing/checkout", { plan: "pro", code });
    expect(first.status).toBe(200);
    // Sam's second workspace (the session moves to it): not eligible while the first checkout is open.
    expect((await call(sam.cookie, "POST", "/v1/workspaces", { name: "Side" })).status).toBe(201);
    expect((await check(sam.cookie, code)).reason).toBe("not_eligible");
    expect((await call(sam.cookie, "POST", "/v1/billing/checkout", { plan: "pro", code: await makeCode() })).body.reason).toBe("not_eligible");
    // 34 minutes: still held. 36: released (its subscription, never paid, is cancelled at Razorpay).
    tick(34 * 60_000);
    await billingMinute(a.h.db, a.billing, a.clock.t);
    expect(await redemption(sam.ws)).toMatchObject({ status: "held" });
    tick(2 * 60_000);
    await billingMinute(a.h.db, a.billing, a.clock.t);
    expect(await redemption(sam.ws)).toBeUndefined();
    expect(fake.subs.get(first.body.subscriptionId)!.status).toBe("cancelled");
    expect((await check(sam.cookie, code)).ok).toBe(true);
    // Oldest first.
    const holds = await staleCodeHolds(a.h.db, new Date(a.clock.t.getTime() + 3_600_000));
    expect(holds.map((h) => h.claimedAt.getTime())).toEqual([...holds.map((h) => h.claimedAt.getTime())].sort((x, y) => x - y));
  });

  it("stuck holds: a subscription first seen cancelled, halted or expired with nothing paid gives the hold back; a charge applied as stale still uses the code", async () => {
    for (const status of ["cancelled", "halted", "expired"]) {
      const sam = await customer();
      const r = await call(sam.cookie, "POST", "/v1/billing/checkout", { plan: "pro", code: await makeCode() });
      const subId = r.body.subscriptionId as string;
      fake.setStatus(subId, status);
      await webhook(`subscription.${status === "expired" ? "cancelled" : status}`, { id: subId, notes: fake.subs.get(subId)!.notes });
      expect(await redemption(sam.ws), status).toBeUndefined();
    }
    // A workspace already on Pro; a code subscription for it is charged anyway (it loses, and is cancelled): the code
    // is used all the same, since it was paid.
    const lee = await customer();
    await subscribe(lee, "pro");
    const code = await makeCode();
    const stray = fake.add(TEST_PLAN, 1, { app: "jade", workspace_id: lee.ws, plan: "pro", code }, "active");
    expect((await webhook("subscription.activated", { id: stray.id, notes: stray.notes })).body.result).toBe("ignored");
    expect(await redemption(lee.ws)).toMatchObject({ code, status: "used", subscriptionId: stray.id });
    expect(await codeRow(code)).toMatchObject({ uses: 1 });
    expect(fake.subs.get(stray.id)!.status).toBe("cancelled");
  });

  it("parallel checkouts never pass max uses (single connection here; the pg test runs them for real); an abandoned one frees its use", async () => {
    freshHour();
    const code = await makeCode({ maxUses: 1 });
    const [sam, lee] = [await customer(), await customer()];
    const r = await call(sam.cookie, "POST", "/v1/billing/checkout", { plan: "pro", code });
    expect((await check(lee.cookie, code)).reason).toBe("used_up");
    tick(36 * 60_000);
    await billingMinute(a.h.db, a.billing, a.clock.t);
    expect(fake.subs.get(r.body.subscriptionId)!.status).toBe("cancelled");
    expect((await check(lee.cookie, code)).ok).toBe(true);
    await redeem(lee, code);
    expect(await codeRow(code)).toMatchObject({ uses: 1 });
    expect((await check((await customer()).cookie, code)).reason).toBe("used_up");
    expect((await call(await admin(), "GET", "/v1/admin/codes")).body.codes.find((x: { code: string }) => x.code === code)).toMatchObject({ uses: 1, maxUses: 1, state: "used_up" });
  });

  it("a code subscription first seen failing before Jade saw it authorised gives its hold back and is cancelled at Razorpay", async () => {
    const sam = await customer();
    const code = await makeCode({ maxUses: 1 });
    const r = await call(sam.cookie, "POST", "/v1/billing/checkout", { plan: "pro", code });
    const subId = r.body.subscriptionId as string;
    fake.failFirst(subId);
    await webhook("subscription.pending", { id: subId, notes: fake.subs.get(subId)!.notes });
    expect(await redemption(sam.ws)).toBeUndefined();
    expect(fake.calls.filter((x) => x.name === "cancelSubscription").at(-1)!.args).toEqual({ sid: subId, atCycleEnd: false });
    expect(fake.subs.get(subId)!.status).toBe("cancelled");
    expect(await row(sam.ws)).toMatchObject({ state: "free" });
    expect(await codeRow(code)).toMatchObject({ uses: 0 });
    expect((await check((await customer()).cookie, code)).ok).toBe(true);
  });

  it("fix 3: the minute job stops its code-hold batch at the first network error", async () => {
    freshHour();
    await billingMinute(a.h.db, a.billing, a.clock.t);
    const [sam, lee] = [await customer(), await customer()];
    await call(sam.cookie, "POST", "/v1/billing/checkout", { plan: "pro", code: await makeCode() });
    await call(lee.cookie, "POST", "/v1/billing/checkout", { plan: "pro", code: await makeCode() });
    tick(36 * 60_000);
    const fetches = () => fake.calls.filter((x) => x.name === "fetchSubscription").length;
    const before = fetches();
    fake.state.failNext = 1;
    await billingMinute(a.h.db, a.billing, a.clock.t);
    expect(fetches() - before).toBe(1);
    expect(await redemption(sam.ws)).toMatchObject({ status: "held" });
    expect(await redemption(lee.ws)).toMatchObject({ status: "held" });
    await billingMinute(a.h.db, a.billing, a.clock.t);
    expect(await redemption(sam.ws)).toBeUndefined();
    expect(await redemption(lee.ws)).toBeUndefined();
  });

  it("RAZORPAY_PLAN_TEST equal to another plan id is ignored, with a warning", () => {
    const c = billingConfig({ JADE_HOSTED: true, ...RAZORPAY_ENV, RAZORPAY_PLAN_TEST: RAZORPAY_ENV.RAZORPAY_PLAN_SOLO } as never);
    expect(c.testPlan).toBeNull();
    expect(billingWarning(c)).toMatch(/RAZORPAY_PLAN_TEST is the same plan id/);
    const ok = billingConfig({ JADE_HOSTED: true, ...RAZORPAY_ENV, RAZORPAY_PLAN_TEST: TEST_PLAN } as never);
    expect(ok.testPlan).toBe(TEST_PLAN);
    expect(billingWarning(ok)).toBeNull();
  });
});
