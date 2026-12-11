import { createHmac } from "node:crypto";
import { type CreateSubscription, RazorpayError, type RazorpayApi, type RzpInvoice, type RzpPlan, type RzpSubscription } from "./razorpay.js";

/**
 * An in-memory Razorpay for tests (Task 27): no network. Holds plans, subscriptions and invoices, records every call,
 * and can be told to fail or refuse. Tests drive it (authorise, charge, fail a charge, halt, cancel) and then send the
 * signed webhook events Razorpay would.
 */
export const FAKE_PLANS: Record<string, { amount: number; currency: string }> = {
  plan_solo01: { amount: 99900, currency: "INR" },
  plan_team01: { amount: 79900, currency: "INR" },
  plan_fsolo01: { amount: 49900, currency: "INR" },
  plan_fteam01: { amount: 49900, currency: "INR" },
  /** Task 32: the server admin's ₹10 test plan (RAZORPAY_PLAN_TEST). */
  plan_test01: { amount: 1000, currency: "INR" },
};
const MONTH = 30 * 86400;

export function fakeRazorpay(nowSec: () => number) {
  let n = 0;
  const id = (p: string) => `${p}_${(++n).toString().padStart(8, "0")}`;
  const subs = new Map<string, RzpSubscription & { auth_attempts: number; addons?: CreateSubscription["addons"] }>();
  const invoices = new Map<string, RzpInvoice>();
  const calls: { name: string; args: unknown }[] = [];
  const state = { failNext: 0, refuseNext: null as string | null, delayMs: 0, onCreate: null as null | (() => Promise<void>), cancelFails: 0, cancelRefuses: 0 };
  const step = async (name: string, args: unknown) => {
    calls.push({ name, args });
    if (state.delayMs) await new Promise((r) => setTimeout(r, state.delayMs));
    if (state.refuseNext) {
      const d = state.refuseNext;
      state.refuseNext = null;
      throw new RazorpayError(400, "BAD_REQUEST_ERROR", d);
    }
    if (state.failNext > 0) {
      state.failNext--;
      throw new RazorpayError(0, "network", "Razorpay couldn't be reached.");
    }
  };
  const copy = <T>(v: T): T => structuredClone(v);
  const subOf = (sid: string) => {
    const s = subs.get(sid);
    if (!s) throw new RazorpayError(400, "BAD_REQUEST_ERROR", "The id provided does not exist");
    return s;
  };

  const api: RazorpayApi = {
    async createSubscription(p: CreateSubscription) {
      await step("createSubscription", p);
      if (!FAKE_PLANS[p.planId]) throw new RazorpayError(400, "BAD_REQUEST_ERROR", "The id provided does not exist");
      // As the live API answers (task-27-razorpay-live-shapes.md): notes [] when empty, customer_notify a boolean,
      // every period field null until authorised, and the first invoice issued up front (unpaid).
      const s = {
        id: id("sub"),
        entity: "subscription",
        plan_id: p.planId,
        customer_id: null,
        status: "created",
        current_start: null,
        current_end: null,
        ended_at: null,
        quantity: p.quantity,
        notes: Object.keys(p.notes).length ? p.notes : [],
        start_at: p.startAt,
        charge_at: p.startAt,
        end_at: null,
        total_count: p.totalCount,
        paid_count: 0,
        remaining_count: p.totalCount - 1,
        customer_notify: true,
        created_at: nowSec(),
        expire_by: p.expireBy,
        short_url: `https://rzp.io/i/${n}`,
        source: "api",
        auth_attempts: 0,
        ...(p.addons?.length ? { addons: p.addons } : {}),
      };
      subs.set(s.id, s);
      // With a future start and add-ons (Task 34), the invoice issued up front is the add-ons', paid at authorisation.
      const upfront = p.startAt && p.addons?.length ? p.addons.reduce((t, x) => t + x.item.amount, 0) : null;
      const first = invoice(s, false);
      if (upfront !== null) Object.assign(first, { amount: upfront, billing_start: null, billing_end: null });
      if (state.onCreate) await state.onCreate();
      return copy(s);
    },
    async fetchSubscription(sid) {
      await step("fetchSubscription", sid);
      return copy(subOf(sid));
    },
    async updateSubscription(sid, p) {
      await step("updateSubscription", { sid, ...p });
      const s = subOf(sid);
      if (s.status !== "active" && s.status !== "authenticated") throw new RazorpayError(400, "BAD_REQUEST_ERROR", "Can't update subscription when subscription is not in Authenticated or Active state");
      s.quantity = p.quantity;
      if (p.planId) s.plan_id = p.planId;
      return copy(s);
    },
    async cancelSubscription(sid, atCycleEnd) {
      await step("cancelSubscription", { sid, atCycleEnd });
      if (state.cancelRefuses > 0) {
        state.cancelRefuses--;
        throw new RazorpayError(400, "BAD_REQUEST_ERROR", "Subscription cannot be cancelled now");
      }
      if (state.cancelFails > 0) {
        state.cancelFails--;
        throw new RazorpayError(0, "network", "Razorpay couldn't be reached.");
      }
      const s = subOf(sid);
      if (!atCycleEnd) s.status = "cancelled";
      return copy(s);
    },
    async resumeSubscription(sid) {
      await step("resumeSubscription", sid);
      const s = subOf(sid);
      if (s.status !== "paused") throw new RazorpayError(400, "BAD_REQUEST_ERROR", "Subscription is not paused");
      s.status = "active";
      return copy(s);
    },
    async fetchPlan(pid): Promise<RzpPlan> {
      await step("fetchPlan", pid);
      const p = FAKE_PLANS[pid];
      if (!p) throw new RazorpayError(400, "BAD_REQUEST_ERROR", "The id provided does not exist");
      return { id: pid, period: "monthly", interval: 1, item: { amount: p.amount, currency: p.currency } };
    },
    async listInvoices(sid) {
      await step("listInvoices", sid);
      return [...invoices.values()].filter((i) => i.subscription_id === sid).map(copy);
    },
    async fetchInvoice(iid) {
      await step("fetchInvoice", iid);
      const i = invoices.get(iid);
      if (!i) throw new RazorpayError(400, "BAD_REQUEST_ERROR", "The id provided does not exist");
      return copy(i);
    },
  };

  /** A charge for the subscription: an invoice, paid or not. */
  const invoice = (s: RzpSubscription, paid: boolean) => {
    const plan = FAKE_PLANS[s.plan_id]!;
    const t = nowSec();
    const inv: RzpInvoice = {
      id: id("inv"),
      status: paid ? "paid" : "issued",
      amount: plan.amount * (s.quantity ?? 1),
      amount_paid: paid ? plan.amount * (s.quantity ?? 1) : 0,
      currency: plan.currency,
      date: t,
      paid_at: paid ? t : null,
      short_url: `https://rzp.io/i/inv${n}`,
      billing_start: t,
      billing_end: t + MONTH,
      subscription_id: s.id,
    };
    invoices.set(inv.id, inv);
    return inv;
  };

  return {
    api,
    calls,
    state,
    subs,
    invoices,
    /**
     * The customer authorises in Checkout: authenticated (first charge later, at start_at; its add-ons, if any, are
     * paid now and paid_count stays 0, as it counts billing cycles) or charged now and active.
     */
    authorise(sid: string): { paymentId: string } {
      const s = subOf(sid);
      s.customer_id = s.customer_id ?? `cust_${sid.slice(4)}`;
      if (s.start_at && s.start_at > nowSec()) {
        s.status = "authenticated";
        s.current_end = null;
        const open = [...invoices.values()].find((i) => i.subscription_id === sid && i.status === "issued");
        if (open && s.addons?.length) Object.assign(open, { status: "paid", amount_paid: open.amount, paid_at: nowSec() });
      } else this.charge(sid);
      return { paymentId: id("pay") };
    },
    /** A cycle is charged successfully. */
    charge(sid: string) {
      const s = subOf(sid);
      const t = nowSec();
      // The first charge pays the invoice Razorpay issued up front.
      const open = [...invoices.values()].find((i) => i.subscription_id === sid && i.status === "issued");
      s.status = "active";
      s.paid_count = (s.paid_count ?? 0) + 1;
      s.current_start = t;
      s.current_end = t + MONTH;
      s.charge_at = t + MONTH;
      if (open && (s.paid_count ?? 0) === 1 && !s.addons?.length) {
        Object.assign(open, { status: "paid", amount: FAKE_PLANS[s.plan_id]!.amount * (s.quantity ?? 1), amount_paid: FAKE_PLANS[s.plan_id]!.amount * (s.quantity ?? 1), paid_at: t, date: t, billing_start: t, billing_end: t + MONTH });
        return copy(open);
      }
      return invoice(s, true);
    },
    /** A renewal charge fails: Razorpay retries (pending), then gives up (halted). The period moves on to the unpaid one. */
    failCharge(sid: string, status: "pending" | "halted" = "pending") {
      const s = subOf(sid);
      if (s.status === "active") {
        s.current_start = s.current_end ?? nowSec();
        s.current_end = (s.current_start ?? nowSec()) + MONTH;
      }
      s.status = status;
      return invoice(s, false);
    },
    /** The first charge fails (never charged before). */
    failFirst(sid: string) {
      const s = subOf(sid);
      s.customer_id = s.customer_id ?? `cust_${sid.slice(4)}`;
      s.status = "pending";
      return { paymentId: id("pay") };
    },
    setStatus(sid: string, status: string) {
      subOf(sid).status = status;
    },
    /** The cycle ends on a subscription cancelled at cycle end. */
    endCycle(sid: string) {
      const s = subOf(sid);
      s.status = "cancelled";
      s.current_end = nowSec();
    },
    /** A subscription for some workspace, made outside Jade's checkout (tests of stray events). */
    add(planId: string, quantity: number, notes: Record<string, string>, status = "active", createdSec = nowSec()): RzpSubscription {
      const s = { id: id("sub"), plan_id: planId, customer_id: "cust_stray", status, current_start: createdSec, current_end: createdSec + MONTH, quantity, notes, start_at: null, charge_at: null, paid_count: 1, created_at: createdSec, short_url: null, auth_attempts: 0 };
      subs.set(s.id, s);
      return copy(s);
    },
    last(): RzpSubscription & { auth_attempts: number } {
      return [...subs.values()].at(-1)!;
    },
  };
}
export type FakeRazorpay = ReturnType<typeof fakeRazorpay>;

/** Razorpay's webhook signature: hex HMAC-SHA256 of the raw body with the webhook secret. */
export const webhookSignature = (body: string, secret: string) => createHmac("sha256", secret).update(body, "utf8").digest("hex");
/** Checkout's razorpay_signature: hex HMAC-SHA256 of "payment_id|subscription_id" with the key secret. */
export const paymentSignature = (paymentId: string, subscriptionId: string, keySecret: string) => createHmac("sha256", keySecret).update(`${paymentId}|${subscriptionId}`).digest("hex");

/** A webhook body as Razorpay sends it (Jade re-fetches the subscription, so only the ids and the event name matter). */
export function eventBody(event: string, sub: Pick<RzpSubscription, "id"> & Partial<RzpSubscription>, payment?: Record<string, unknown>): string {
  const contains = payment ? ["subscription", "payment"] : ["subscription"];
  const payload: Record<string, unknown> = event.startsWith("payment.") ? { payment: { entity: payment } } : { subscription: { entity: { entity: "subscription", ...sub } }, ...(payment ? { payment: { entity: payment } } : {}) };
  return JSON.stringify({ entity: "event", account_id: "acc_fake", event, contains: event.startsWith("payment.") ? ["payment"] : contains, payload, created_at: 0 });
}
