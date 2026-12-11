import { createHmac, timingSafeEqual } from "node:crypto";
import type { BillingConfig } from "./config.js";

/**
 * The few Razorpay calls Jade makes (Task 27): REST with Basic auth (key id : key secret) over fetch, behind a narrow
 * interface so tests use a fake and never touch the network. Server side only; the key secret never leaves it.
 * Shapes are the parts Jade reads (Razorpay sends more).
 */

export interface RzpSubscription {
  id: string;
  plan_id: string;
  customer_id?: string | null;
  /** created, authenticated, active, pending, halted, cancelled, completed, expired, paused. */
  status: string;
  current_start?: number | null;
  current_end?: number | null;
  quantity?: number;
  notes?: Record<string, string> | unknown[] | null;
  start_at?: number | null;
  charge_at?: number | null;
  paid_count?: number;
  created_at: number;
  short_url?: string | null;
}
export interface RzpPlan {
  id: string;
  period: string;
  interval: number;
  item: { amount: number; currency: string };
}
export interface RzpInvoice {
  id: string;
  status: string;
  amount: number;
  amount_paid?: number | null;
  currency: string;
  date?: number | null;
  paid_at?: number | null;
  short_url?: string | null;
  billing_start?: number | null;
  billing_end?: number | null;
  subscription_id?: string | null;
}

/** A refusal from Razorpay (4xx/5xx) with its own words, or a network failure (status 0). */
export class RazorpayError extends Error {
  override readonly name = "RazorpayError";
  constructor(
    readonly status: number,
    readonly code: string,
    readonly description: string,
  ) {
    super(`razorpay ${status} ${code}`);
  }
}

export interface CreateSubscription {
  planId: string;
  quantity: number;
  totalCount: number;
  /** Unix seconds: when the first charge is (null = when the customer authorises). */
  startAt: number | null;
  /** Unix seconds: after this the subscription can't be authorised any more. */
  expireBy: number;
  notes: Record<string, string>;
  /** Amounts charged once with the authorisation payment (Razorpay's "upfront amount"; Task 34: a code's ₹10 month). */
  addons?: { item: { name: string; amount: number; currency: string } }[];
}

export interface RazorpayApi {
  createSubscription(p: CreateSubscription): Promise<RzpSubscription>;
  fetchSubscription(id: string): Promise<RzpSubscription>;
  /** Changes the plan and/or quantity now (Razorpay prorates). */
  updateSubscription(id: string, p: { planId?: string; quantity: number }): Promise<RzpSubscription>;
  cancelSubscription(id: string, atCycleEnd: boolean): Promise<RzpSubscription>;
  resumeSubscription(id: string): Promise<RzpSubscription>;
  fetchPlan(id: string): Promise<RzpPlan>;
  listInvoices(subscriptionId: string): Promise<RzpInvoice[]>;
  fetchInvoice(id: string): Promise<RzpInvoice>;
}

/** Razorpay's own words as one plain line (shown to the owner): control characters become spaces, at most 200 characters. */
export const plainText = (s: string) =>
  [...s]
    .map((ch) => (ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127 ? " " : ch))
    .join("")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);

/** The workspace id Jade put on a subscription it created (Razorpay sends `notes` as [] when empty). */
export const noteOf = (s: Pick<RzpSubscription, "notes">, key: string): string | null => {
  const n = s.notes;
  if (!n || Array.isArray(n)) return null;
  const v = (n as Record<string, unknown>)[key];
  return typeof v === "string" ? v : null;
};

/** Razorpay's real API for a configured server: 20 s per call, no retries (the worker retries what matters). */
export function realRazorpay(c: BillingConfig): RazorpayApi | null {
  if (!c.configured || !c.keyId || !c.keySecret) return null;
  const auth = `Basic ${Buffer.from(`${c.keyId}:${c.keySecret}`).toString("base64")}`;
  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${c.apiBase}${path}`, {
        method,
        headers: { authorization: auth, accept: "application/json", ...(body !== undefined ? { "content-type": "application/json" } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(20_000),
        redirect: "error",
      });
    } catch {
      throw new RazorpayError(0, "network", "Razorpay couldn't be reached.");
    }
    const data = (await res.json().catch(() => null)) as { error?: { code?: unknown; description?: unknown } } | null;
    if (!res.ok) {
      const e = data?.error;
      throw new RazorpayError(res.status, typeof e?.code === "string" ? e.code : `http_${res.status}`, typeof e?.description === "string" ? e.description : "Razorpay refused the request.");
    }
    return data as T;
  }
  const enc = encodeURIComponent;
  return {
    createSubscription: (p) =>
      call("POST", "/subscriptions", {
        plan_id: p.planId,
        quantity: p.quantity,
        total_count: p.totalCount,
        customer_notify: 1,
        expire_by: p.expireBy,
        ...(p.startAt ? { start_at: p.startAt } : {}),
        ...(p.addons?.length ? { addons: p.addons } : {}),
        notes: p.notes,
      }),
    fetchSubscription: (id) => call("GET", `/subscriptions/${enc(id)}`),
    updateSubscription: (id, p) => call("PATCH", `/subscriptions/${enc(id)}`, { ...(p.planId ? { plan_id: p.planId } : {}), quantity: p.quantity, schedule_change_at: "now" }),
    cancelSubscription: (id, atCycleEnd) => call("POST", `/subscriptions/${enc(id)}/cancel`, { cancel_at_cycle_end: atCycleEnd ? 1 : 0 }),
    resumeSubscription: (id) => call("POST", `/subscriptions/${enc(id)}/resume`, { resume_at: "now" }),
    fetchPlan: (id) => call("GET", `/plans/${enc(id)}`),
    listInvoices: async (sid) => (await call<{ items: RzpInvoice[] }>("GET", `/invoices?subscription_id=${enc(sid)}&count=50`)).items ?? [],
    fetchInvoice: (id) => call("GET", `/invoices/${enc(id)}`),
  };
}

/** Hex HMAC-SHA256, compared in constant time. */
function hmacMatches(secret: string, message: Buffer | string, signature: string | undefined | null): boolean {
  if (!signature || !/^[0-9a-f]{64}$/i.test(signature)) return false;
  const want = createHmac("sha256", secret).update(message).digest();
  const got = Buffer.from(signature, "hex");
  return got.length === want.length && timingSafeEqual(got, want);
}

/** X-Razorpay-Signature: HMAC-SHA256(webhook secret, the raw body). */
export const webhookSignatureOk = (raw: Buffer, signature: string | undefined, webhookSecret: string) => hmacMatches(webhookSecret, raw, signature);

/** Checkout's razorpay_signature for a subscription: HMAC-SHA256(key secret, payment_id + "|" + subscription_id). */
export const paymentSignatureOk = (paymentId: string, subscriptionId: string, signature: string, keySecret: string) =>
  hmacMatches(keySecret, `${paymentId}|${subscriptionId}`, signature);
