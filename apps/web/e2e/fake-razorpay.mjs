/* global process, Buffer, fetch, URL, console */
// A fake Razorpay for the e2e run (Task 27): the Subscriptions API Jade calls (Basic auth with the e2e key), plus
// test controls the spec and the stubbed checkout.js use. When a "customer" pays, it signs Checkout's response with
// the key secret and sends Jade signed webhooks, the way Razorpay does. In memory; never the real Razorpay.
// Usage: node apps/web/e2e/fake-razorpay.mjs (env: FAKE_RZP_PORT, FAKE_RZP_WEBHOOK_URL).
import { createHmac } from "node:crypto";
import { createServer } from "node:http";

const PORT = Number(process.env.FAKE_RZP_PORT ?? 3112);
const WEBHOOK_URL = process.env.FAKE_RZP_WEBHOOK_URL ?? "http://localhost:3111/v1/billing/webhook";
export const E2E = {
  keyId: "rzp_test_e2ekey01",
  keySecret: "e2ekeysecret0123456789",
  webhookSecret: "e2ewebhooksecret01",
};
const PLANS = {
  plan_e2epro: { amount: 99900, currency: "INR" },
  plan_e2eteam: { amount: 79900, currency: "INR" },
  plan_e2efpro: { amount: 49900, currency: "INR" },
  plan_e2efteam: { amount: 49900, currency: "INR" },
  // Task 32: the server admin's ₹10 test plan.
  plan_e2etest: { amount: 1000, currency: "INR" },
};
const MONTH = 30 * 86400;
const subs = new Map();
const invoices = new Map();
let n = 0;
const id = (p) => `${p}_E2E${(++n).toString().padStart(8, "0")}`;
const now = () => Math.floor(Date.now() / 1000);
const AUTH = `Basic ${Buffer.from(`${E2E.keyId}:${E2E.keySecret}`).toString("base64")}`;

function send(res, status, body, extra = {}) {
  res.writeHead(status, { "content-type": "application/json", ...extra });
  res.end(JSON.stringify(body));
}
const bad = (res, d) => send(res, 400, { error: { code: "BAD_REQUEST_ERROR", description: d } });
const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type", "access-control-allow-methods": "POST, OPTIONS" };

function invoice(s, paid) {
  const plan = PLANS[s.plan_id];
  const t = now();
  const inv = { id: id("inv"), entity: "invoice", status: paid ? "paid" : "issued", amount: plan.amount * s.quantity, amount_paid: paid ? plan.amount * s.quantity : 0, currency: plan.currency, date: t, paid_at: paid ? t : null, short_url: `https://rzp.io/i/${n}`, billing_start: t, billing_end: t + MONTH, subscription_id: s.id };
  invoices.set(inv.id, inv);
  return inv;
}
function charge(s) {
  const t = now();
  Object.assign(s, { status: "active", paid_count: s.paid_count + 1, current_start: t, current_end: t + MONTH, charge_at: t + MONTH, customer_id: s.customer_id ?? `cust_${s.id.slice(4)}` });
  // The first charge pays the invoice Razorpay issued up front (as the live API does).
  const open = [...invoices.values()].find((i) => i.subscription_id === s.id && i.status === "issued");
  if (open && s.paid_count === 1 && !s.addons?.length) {
    const plan = PLANS[s.plan_id];
    Object.assign(open, { status: "paid", amount: plan.amount * s.quantity, amount_paid: plan.amount * s.quantity, date: t, paid_at: t, billing_start: t, billing_end: t + MONTH });
    return open;
  }
  return invoice(s, true);
}
async function webhook(event, s, payment) {
  const body = JSON.stringify({ entity: "event", account_id: "acc_e2e", event, contains: payment ? ["subscription", "payment"] : ["subscription"], payload: { subscription: { entity: s }, ...(payment ? { payment: { entity: payment } } : {}) }, created_at: now() });
  const sig = createHmac("sha256", E2E.webhookSecret).update(body).digest("hex");
  try {
    await fetch(WEBHOOK_URL, { method: "POST", headers: { "content-type": "application/json", "x-razorpay-signature": sig, "x-razorpay-event-id": id("evt") }, body });
  } catch {
    // Jade not reachable: like Razorpay, the event is lost here (the spec checks /verify and Jade's re-fetches).
  }
}
const readBody = (req) =>
  new Promise((resolve) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        resolve({});
      }
    });
  });

createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://localhost:${PORT}`);
  const path = url.pathname;
  if (req.method === "OPTIONS") return send(res, 204, {}, cors);
  if (path === "/health") return send(res, 200, { ok: true });

  // ---- test controls (the spec and the stubbed checkout.js) ----
  if (path === "/_test/pay" && req.method === "POST") {
    // The customer pays in Checkout: authorised and charged now; Jade hears it by webhook and by Checkout's handler.
    const b = await readBody(req);
    const s = subs.get(b.subscription_id);
    if (!s) return send(res, 404, { error: "no such subscription" }, cors);
    const paymentId = id("pay");
    const signature = createHmac("sha256", E2E.keySecret).update(`${paymentId}|${s.id}`).digest("hex");
    if (s.start_at && s.start_at > now()) {
      // Task 34: a future start. Checkout pays only the add-ons (the upfront amount) and authorises the mandate; the
      // plan's first charge is at start_at. paid_count stays 0 (it counts billing cycles).
      Object.assign(s, { status: "authenticated", customer_id: s.customer_id ?? `cust_${s.id.slice(4)}` });
      const inv = [...invoices.values()].find((i) => i.subscription_id === s.id && i.status === "issued");
      if (inv && s.addons?.length) Object.assign(inv, { status: "paid", amount_paid: inv.amount, paid_at: now() });
      await webhook("subscription.authenticated", s);
      return send(res, 200, { razorpay_payment_id: paymentId, razorpay_subscription_id: s.id, razorpay_signature: signature }, cors);
    }
    const inv = charge(s);
    await webhook("subscription.activated", s);
    await webhook("subscription.charged", s, { id: paymentId, entity: "payment", invoice_id: inv.id, amount: inv.amount, currency: inv.currency });
    return send(res, 200, { razorpay_payment_id: paymentId, razorpay_subscription_id: s.id, razorpay_signature: signature }, cors);
  }
  if (path === "/_test/end-cycle" && req.method === "POST") {
    // The paid month of a subscription cancelled at cycle end runs out.
    const b = await readBody(req);
    const s = subs.get(b.subscription_id) ?? [...subs.values()].reverse().find((x) => x.status === "active");
    if (!s) return send(res, 404, { error: "no such subscription" });
    Object.assign(s, { status: "cancelled", current_end: now() - 1, ended_at: now() });
    await webhook("subscription.cancelled", s);
    return send(res, 200, s);
  }
  if (path === "/_test/fail-charge" && req.method === "POST") {
    // A renewal charge fails: Razorpay retries (pending) and tells Jade.
    const b = await readBody(req);
    const s = subs.get(b.subscription_id) ?? [...subs.values()].reverse().find((x) => x.status === "active");
    if (!s) return send(res, 404, { error: "no such subscription" });
    s.current_start = s.current_end ?? now();
    s.current_end = s.current_start + MONTH;
    s.status = "pending";
    invoice(s, false);
    await webhook("subscription.pending", s);
    return send(res, 200, s);
  }
  if (path === "/_test/subscriptions") return send(res, 200, { items: [...subs.values()] });

  // ---- the Razorpay API Jade calls ----
  if (!path.startsWith("/v1/")) return send(res, 404, { error: { code: "NOT_FOUND", description: "not found" } });
  if (req.headers.authorization !== AUTH) return send(res, 401, { error: { code: "BAD_REQUEST_ERROR", description: "Authentication failed" } });
  const parts = path.slice(4).split("/");
  if (parts[0] === "plans" && req.method === "GET") {
    const p = PLANS[parts[1]];
    return p ? send(res, 200, { id: parts[1], entity: "plan", period: "monthly", interval: 1, item: { amount: p.amount, currency: p.currency } }) : bad(res, "The id provided does not exist");
  }
  if (parts[0] === "subscriptions") {
    if (parts.length === 1 && req.method === "POST") {
      const b = await readBody(req);
      if (!PLANS[b.plan_id]) return bad(res, "The id provided does not exist");
      // As the live API answers: notes [] when empty, customer_notify a boolean, the first invoice issued up front.
      const notes = b.notes && typeof b.notes === "object" && Object.keys(b.notes).length ? b.notes : [];
      const s = { id: id("sub"), entity: "subscription", plan_id: b.plan_id, customer_id: null, status: "created", current_start: null, current_end: null, ended_at: null, quantity: b.quantity ?? 1, notes, charge_at: b.start_at ?? null, start_at: b.start_at ?? null, end_at: null, ...(Array.isArray(b.addons) && b.addons.length ? { addons: b.addons } : {}), total_count: b.total_count, paid_count: 0, remaining_count: (b.total_count ?? 1) - 1, customer_notify: !!b.customer_notify, created_at: now(), expire_by: b.expire_by ?? null, short_url: `https://rzp.io/i/sub${n}`, source: "api" };
      subs.set(s.id, s);
      const first = invoice(s, false);
      // Task 34: with a future start and add-ons, the invoice issued up front is the add-ons' (paid at authorisation).
      if (s.start_at && s.addons) Object.assign(first, { amount: s.addons.reduce((t, x) => t + x.item.amount, 0), billing_start: null, billing_end: null });
      return send(res, 200, s);
    }
    const s = subs.get(parts[1]);
    if (!s) return bad(res, "The id provided does not exist");
    if (parts.length === 2 && req.method === "GET") return send(res, 200, s);
    if (parts.length === 2 && req.method === "PATCH") {
      const b = await readBody(req);
      if (s.status !== "active" && s.status !== "authenticated") return bad(res, "Can't update subscription when subscription is not in Authenticated or Active state");
      if (b.plan_id) s.plan_id = b.plan_id;
      if (b.quantity) s.quantity = b.quantity;
      void webhook("subscription.updated", s);
      return send(res, 200, s);
    }
    if (parts[2] === "cancel" && req.method === "POST") {
      const b = await readBody(req);
      if (!b.cancel_at_cycle_end) s.status = "cancelled";
      return send(res, 200, s);
    }
    if (parts[2] === "resume" && req.method === "POST") {
      if (s.status !== "paused") return bad(res, "Subscription is not paused");
      s.status = "active";
      return send(res, 200, s);
    }
  }
  if (parts[0] === "invoices" && req.method === "GET") {
    if (parts[1]) return invoices.has(parts[1]) ? send(res, 200, invoices.get(parts[1])) : bad(res, "The id provided does not exist");
    const sid = url.searchParams.get("subscription_id");
    const items = [...invoices.values()].filter((i) => i.subscription_id === sid);
    return send(res, 200, { entity: "collection", count: items.length, items });
  }
  return send(res, 404, { error: { code: "NOT_FOUND", description: "not found" } });
}).listen(PORT, () => console.log(`fake razorpay on :${PORT}`));
