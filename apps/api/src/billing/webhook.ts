import type { Db } from "../db/client.js";
import { planOfPlanId } from "./config.js";
import type { Billing } from "./index.js";
import { noteOf, RazorpayError, type RzpSubscription } from "./razorpay.js";
import { syncSeats } from "./seats.js";
import { eq } from "drizzle-orm";
import { billingEvents } from "../db/schema.js";
import { billingRow, rowBySubscription } from "./store.js";
import { refreshSubscription } from "./sync.js";

/**
 * Razorpay webhooks (Task 27). The Razorpay account is shared with another app, and Razorpay sends every account event
 * to every webhook: anything that isn't Jade's is answered 200 and changes nothing (a 4xx or 5xx would make Razorpay
 * disable the webhook). Trust rules:
 * - only events whose X-Razorpay-Signature verifies (HMAC-SHA256 of the raw body) reach here (routes/billing.ts);
 * - an event id (x-razorpay-event-id) already handled is a no-op when it comes again (billing_events);
 * - the payload is only a hint: the subscription is fetched again from Razorpay, under the workspace's billing lock,
 *   and that fresh copy is what counts, so events may arrive in any order;
 * - Jade's subscriptions are the ones a workspace stored (its live one, or the one its checkout is waiting on). A
 *   subscription stored nowhere yet is Jade's only when its notes say `app: "jade"` with a workspace id that exists
 *   and its plan is one of this server's; everything else is foreign. If that workspace already has a live
 *   subscription, the extra one is cancelled at Razorpay (it would charge twice).
 */

export const JADE_APP = "jade";

export const HANDLED_EVENTS = new Set([
  "subscription.authenticated",
  "subscription.activated",
  "subscription.charged",
  "subscription.pending",
  "subscription.halted",
  "subscription.cancelled",
  "subscription.completed",
  "subscription.paused",
  "subscription.resumed",
  "subscription.updated",
  "payment.failed",
  // Task 34: a code's ₹10 add-on is paid with the authorisation. Hints only (the subscription is re-fetched), and only
  // for a subscription stored here: they never cost a Razorpay call for anyone else's payment.
  "payment.captured",
  "invoice.paid",
]);

export type EventResult = "duplicate" | "ignored" | "applied";

export interface RzpEvent {
  event?: unknown;
  payload?: {
    subscription?: { entity?: { id?: unknown; notes?: unknown } };
    payment?: { entity?: { subscription_id?: unknown; invoice_id?: unknown } };
    invoice?: { entity?: { subscription_id?: unknown } };
  };
}

const str = (v: unknown) => (typeof v === "string" && v.length > 0 && v.length < 100 ? v : null);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Jade's note on a subscription it created: the workspace id, when `app` is "jade". */
const jadeWorkspace = (s: Pick<RzpSubscription, "notes">) => (noteOf(s, "app") === JADE_APP ? noteOf(s, "workspace_id") : null);

/** The subscription an event is about, from the payload only (no Razorpay call): its own id, a payment's or an invoice's. */
function subscriptionIdOf(body: RzpEvent): string | null {
  return str(body.payload?.subscription?.entity?.id) ?? str(body.payload?.payment?.entity?.subscription_id) ?? str(body.payload?.invoice?.entity?.subscription_id);
}

/**
 * Handles one verified event. For Jade's own subscriptions, throws when Razorpay can't be reached (the route answers
 * 500 and Razorpay retries); never for anyone else's. Idempotent and atomic: the event id is inserted first and the
 * event is handled only by the request that inserted it; if handling fails, the id is taken back so the retry runs.
 */
export async function handleEvent(db: Db, billing: Billing, eventId: string, body: RzpEvent, now: Date): Promise<EventResult> {
  const type = str(body.event);
  if (!type || !HANDLED_EVENTS.has(type)) return "ignored";
  const rzp = billing.razorpay!;
  let subId = subscriptionIdOf(body);
  if (!subId && type === "payment.failed") {
    // A failed payment that names only its invoice: Jade's if the invoice's subscription is stored here. A lookup
    // that fails means "not known to be Jade's": answered 200 (subscription.pending/halted and the worker catch up).
    const invoiceId = str(body.payload?.payment?.entity?.invoice_id);
    if (invoiceId) subId = await rzp.fetchInvoice(invoiceId).then((i) => str(i.subscription_id), () => null);
    if (!subId || !(await rowBySubscription(db, subId))) return "ignored";
  }
  if (!subId) return "ignored";

  const row = await rowBySubscription(db, subId);
  // A payment or invoice is Jade's only when its subscription is stored here (it carries no subscription notes).
  if (!row && (type === "payment.captured" || type === "invoice.paid")) return "ignored";
  let workspaceId: string | null = null;
  if (row) workspaceId = row.workspaceId;
  else {
    // Not stored anywhere: only Jade's notes make it Jade's. Checked on the payload first, so another app's events
    // never cost a Razorpay call or an error.
    const hinted = body.payload?.subscription?.entity as Pick<RzpSubscription, "notes"> | undefined;
    if (!hinted || !jadeWorkspace(hinted)) return "ignored";
    let sub: RzpSubscription;
    try {
      sub = await rzp.fetchSubscription(subId);
    } catch (err) {
      if (err instanceof RazorpayError && err.status >= 400 && err.status < 500) return "ignored";
      throw err;
    }
    const ws = jadeWorkspace(sub);
    const kind = planOfPlanId(billing.config, sub.plan_id);
    const target = ws && UUID.test(ws) && kind ? await billingRow(db, ws) : null;
    // The workspace's current plan decides (applySubscription): its first subscription is taken; a second live one is
    // cancelled at Razorpay so the customer isn't charged twice.
    // An exempt workspace pays for nothing, except the server admin's ₹10 test (Task 32; a Task 33 code's month was
    // on the same plan, but carries its code).
    if (!target || (target.exempt && !(kind?.test && !noteOf(sub, "code")))) return "ignored";
    workspaceId = target.workspaceId;
  }

  const [fresh] = await db.insert(billingEvents).values({ id: eventId, type, workspaceId, receivedAt: now }).onConflictDoNothing().returning({ id: billingEvents.id });
  if (!fresh) return "duplicate";
  let applied: boolean;
  try {
    applied = (await refreshSubscription(db, billing, workspaceId, subId, now)) === "applied";
  } catch (err) {
    await db.delete(billingEvents).where(eq(billingEvents.id, eventId)).catch(() => {});
    throw err;
  }
  // A Team subscription that just became authenticated or active may bill a seat count that has moved on since.
  if (applied) await syncSeats(db, billing, workspaceId, now);
  return applied ? "applied" : "ignored";
}
