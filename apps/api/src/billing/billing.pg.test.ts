import { eq } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, expect, it } from "vitest";
import { describePg, TEST_DATABASE_URL } from "../../../../packages/core/src/test-helpers/pg.js";
import { cookieOf, makeApp, RAZORPAY_ENV } from "../auth/auth.test-util.js";
import { billingCodes, billingFounderSlots, workspaceBilling, workspaces } from "../db/schema.js";
import { eventBody, type FakeRazorpay, fakeRazorpay, webhookSignature } from "./fakeRazorpay.test-util.js";

/**
 * Billing under concurrency on real Postgres (PGlite has one connection, so it can't show a race): with 9 of 10
 * founder places taken, 12 workspaces start checkout at the same moment and exactly one gets the founder plan; and
 * parallel webhooks for one subscription leave one consistent row.
 */
describePg("billing under concurrency (real postgres)", () => {
  const dbName = `billing_${Math.random().toString(36).slice(2, 10)}`;
  let admin: postgres.Sql;
  let a: Awaited<ReturnType<typeof makeApp>>;
  let fake: FakeRazorpay;
  beforeAll(async () => {
    const url = new URL(TEST_DATABASE_URL!);
    url.pathname = `/${dbName}`;
    admin = postgres(TEST_DATABASE_URL!, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${dbName}`);
    fake = fakeRazorpay(() => Math.floor(a.clock.t.getTime() / 1000));
    a = await makeApp({ url: url.toString(), hosted: true, razorpay: fake.api, env: { RAZORPAY_PLAN_TEST: "plan_test01" } });
    a.clock.t = new Date();
    await a.setup();
  });
  afterAll(async () => {
    await a?.h.close();
    await admin.unsafe(`drop database if exists ${dbName}`);
    await admin.end();
  });

  it("12 parallel checkouts with 9 places taken: exactly one founder plan", async () => {
    for (let i = 1; i <= 9; i++) {
      const [w] = await a.h.db.insert(workspaces).values({ name: `Paid ${i}` }).returning();
      await a.h.db.insert(billingFounderSlots).values({ slot: i, workspaceId: w!.id, status: "used" });
    }
    const owners: string[] = [];
    for (let i = 0; i < 12; i++) {
      a.clock.t = new Date(a.clock.t.getTime() + 61_000);
      owners.push(cookieOf(await a.codeSignIn(`owner${i}@example.com`, { ip: `198.51.100.${i + 1}` })));
    }
    // Slow Razorpay calls widen the window between the place being taken and the subscription being made.
    fake.state.delayMs = 20;
    const results = await Promise.all(owners.map((cookie) => a.req("/v1/billing/checkout", { body: { plan: "team" }, cookie })));
    expect(results.map((r) => r.status)).toEqual(Array(12).fill(200));
    const bodies = (await Promise.all(results.map((r) => r.json()))) as { founder: boolean; subscriptionId: string }[];
    expect(bodies.filter((b) => b.founder)).toHaveLength(1);
    const plans = [...fake.subs.values()].map((s) => s.plan_id);
    expect(plans.filter((p) => p === "plan_fteam01")).toHaveLength(1);
    expect(plans.filter((p) => p === "plan_team01")).toHaveLength(11);
    const slots = await a.h.db.select().from(billingFounderSlots);
    expect(slots).toHaveLength(10);
    const held = slots.find((s) => s.slot === 10)!;
    expect(held.status).toBe("held");
    expect(held.subscriptionId).toBe(bodies.find((b) => b.founder)!.subscriptionId);
  });

  it("parallel webhooks for one subscription apply the newest state once", async () => {
    a.clock.t = new Date(a.clock.t.getTime() + 61_000);
    const cookie = cookieOf(await a.codeSignIn("racer@example.com", { ip: "198.51.100.200" }));
    const ws = ((await (await a.req("/v1/workspaces/current", { cookie })).json()) as { id: string }).id;
    fake.state.delayMs = 0;
    const { subscriptionId } = (await (await a.req("/v1/billing/checkout", { body: { plan: "team" }, cookie })).json()) as { subscriptionId: string };
    fake.authorise(subscriptionId);
    fake.state.delayMs = 15;
    const send = (event: string, i: number) => {
      const body = eventBody(event, { id: subscriptionId });
      return a.app.request("/v1/billing/webhook", {
        method: "POST",
        headers: { "x-razorpay-signature": webhookSignature(body, RAZORPAY_ENV.RAZORPAY_WEBHOOK_SECRET), "x-razorpay-event-id": `evt_race_${i}` },
        body,
      });
    };
    const rs = await Promise.all(["subscription.authenticated", "subscription.activated", "subscription.charged", "subscription.updated"].map(send));
    expect(rs.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    const [row] = await a.h.db.select().from(workspaceBilling).where(eq(workspaceBilling.workspaceId, ws));
    expect(row).toMatchObject({ state: "active", plan: "team", razorpaySubscriptionId: subscriptionId, pendingSubscriptionId: null, seatsBilled: 2, paidCount: 1 });
  });

  it("six checkouts at once in one workspace create one subscription (the billing lease)", async () => {
    a.clock.t = new Date(a.clock.t.getTime() + 61_000);
    const cookie = cookieOf(await a.codeSignIn("twice@example.com", { ip: "198.51.100.201" }));
    fake.state.delayMs = 20;
    const before = fake.subs.size;
    const rs = await Promise.all(Array.from({ length: 6 }, () => a.req("/v1/billing/checkout", { body: { plan: "team" }, cookie })));
    fake.state.delayMs = 0;
    const statuses = rs.map((r) => r.status).sort();
    expect(statuses.filter((x) => x === 200).length).toBeGreaterThanOrEqual(1);
    expect(statuses.every((x) => x === 200 || x === 409)).toBe(true);
    expect(fake.subs.size - before).toBe(1);
  });

  it("discount codes (Task 33, 34): 8 parallel checkouts on a code with 3 uses: exactly 3 reserve one (normal Pro with a ₹10 add-on), and 3 authorisations count 3", async () => {
    await a.h.db.insert(billingCodes).values({ code: "RACE-333", maxUses: 3 });
    const owners: string[] = [];
    for (let i = 0; i < 8; i++) {
      a.clock.t = new Date(a.clock.t.getTime() + 61_000);
      owners.push(cookieOf(await a.codeSignIn(`coder${i}@example.com`, { ip: `198.51.100.${i + 100}` })));
    }
    fake.state.delayMs = 20;
    const before = fake.subs.size;
    const rs = await Promise.all(owners.map((cookie) => a.req("/v1/billing/checkout", { body: { plan: "pro", code: "race-333" }, cookie })));
    fake.state.delayMs = 0;
    const bodies = (await Promise.all(rs.map((r) => r.json()))) as { subscriptionId?: string; reason?: string }[];
    expect(rs.filter((r) => r.status === 200)).toHaveLength(3);
    expect(bodies.filter((b) => b.reason === "used_up")).toHaveLength(5);
    const made = [...fake.subs.values()].slice(before);
    expect(made.map((s) => s.plan_id)).toEqual(["plan_solo01", "plan_solo01", "plan_solo01"]);
    // All three are authorised (the ₹10 paid) at once: three uses, never more.
    fake.state.delayMs = 10;
    await Promise.all(
      made.map((s, i) => {
        fake.authorise(s.id);
        const body = eventBody("subscription.authenticated", { id: s.id, notes: s.notes });
        return a.app.request("/v1/billing/webhook", { method: "POST", headers: { "x-razorpay-signature": webhookSignature(body, RAZORPAY_ENV.RAZORPAY_WEBHOOK_SECRET), "x-razorpay-event-id": `evt_code_${i}` }, body });
      }),
    );
    fake.state.delayMs = 0;
    const [code] = await a.h.db.select().from(billingCodes).where(eq(billingCodes.code, "RACE-333"));
    expect(code!.uses).toBe(3);
  });
});
