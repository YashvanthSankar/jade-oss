import type { Db } from "../db/client.js";
import { releaseCodeHold, staleCodeHolds } from "./codes.js";
import { RazorpayError } from "./razorpay.js";
import type { Billing } from "./index.js";
import { noteOf } from "./razorpay.js";
import { syncSeats } from "./seats.js";
import { overdueSubscriptions, purgeBillingEvents, releaseFounderSlot, seatDrift, staleHeldSlots, sweepBilling } from "./store.js";
import { refreshSubscription, retryCancels } from "./sync.js";

/**
 * The worker's billing jobs (Task 27).
 * - Every minute: failed charges past their grace and cancelled plans at their period end drop the workspace to Free
 *   (sweepBilling, no Razorpay calls); and discount-code reservations past their 35 minutes are settled (Task 33: a
 *   Razorpay call each, only for those).
 * - Every hour (Razorpay calls, only when billing is set up): retry seat updates that failed or drifted; re-fetch live
 *   subscriptions whose period ended without word from Razorpay (a missed webhook); settle founder places held for
 *   more than 24 hours (a subscription never authorised, or ended before its first charge, gives its place back, and
 *   one still "created" is cancelled at Razorpay); retry cancels of duplicate subscriptions; drop old owner notices;
 *   forget processed event ids after 30 days.
 */

export async function billingMinute(db: Db, billing: Billing, now: Date): Promise<number> {
  const moved = (await sweepBilling(db, billing.config, now)).length;
  await settleCodeHolds(db, billing, now);
  return moved;
}

/**
 * Discount-code reservations older than 35 minutes, oldest first (Task 33): a code's checkout can be paid for 30. A
 * hold whose checkout never made a subscription, or whose subscription was never paid (still created, expired,
 * cancelled, failing), is given back (one still "created" is cancelled at Razorpay first); one that was paid is
 * applied, which counts the use. Never throws. Returns the holds given back.
 */
export async function settleCodeHolds(db: Db, billing: Billing, now: Date): Promise<number> {
  const rzp = billing.razorpay;
  if (!rzp || !billing.config.configured) return 0;
  let n = 0;
  try {
    for (const h of await staleCodeHolds(db, now)) {
      try {
        if (!h.subscriptionId) {
          if (await releaseCodeHold(db, h.workspaceId, null)) n++;
          continue;
        }
        const sub = await rzp.fetchSubscription(h.subscriptionId);
        // Paid, or authorised with the charge still to come: apply it (a charge counts the use; the hold stays until then).
        if ((sub.paid_count ?? 0) > 0 || sub.status === "authenticated" || sub.status === "active") await refreshSubscription(db, billing, h.workspaceId, sub.id, now);
        else {
          // Still payable (created) or still retrying a failed first charge (pending, halted): cancel it first.
          if (sub.status === "created" || sub.status === "pending" || sub.status === "halted") await rzp.cancelSubscription(sub.id, false);
          if (await releaseCodeHold(db, h.workspaceId, sub.id)) n++;
        }
      } catch (err) {
        console.error(`billing: couldn't settle a code reservation of workspace=${h.workspaceId}; next minute`);
        // Razorpay unreachable (network, timeout): stop this batch, so an outage can't stall the minute job.
        if (err instanceof RazorpayError && err.status === 0) break;
      }
    }
  } catch {
    console.error("billing: settling code reservations failed; next minute");
  }
  return n;
}

export interface HourReport {
  cancelsRetried: number;
  seats: number;
  refreshed: number;
  slotsReleased: number;
  eventsPurged: number;
}

const NEVER_PAID_OVER = new Set(["created", "expired", "cancelled", "completed"]);

export async function billingHour(db: Db, billing: Billing, now: Date): Promise<HourReport> {
  const out: HourReport = { cancelsRetried: 0, seats: 0, refreshed: 0, slotsReleased: 0, eventsPurged: 0 };
  if (!billing.config.hosted) return out;
  out.eventsPurged = await purgeBillingEvents(db, now);
  const rzp = billing.razorpay;
  if (!rzp || !billing.config.configured) return out;

  // Duplicate subscriptions whose cancel failed before; owner notices older than 30 days are dropped.
  out.cancelsRetried = await retryCancels(db, billing, now);

  for (const id of await seatDrift(db)) if ((await syncSeats(db, billing, id, now)) === "synced") out.seats++;

  for (const r of await overdueSubscriptions(db, now)) {
    try {
      if ((await refreshSubscription(db, billing, r.workspaceId, r.razorpaySubscriptionId!, now)) === "applied") out.refreshed++;
    } catch {
      console.error(`billing: couldn't re-check the subscription of workspace=${r.workspaceId}; next hour`);
    }
  }

  for (const slot of await staleHeldSlots(db, now)) {
    if (!slot.workspaceId) continue;
    try {
      if (!slot.subscriptionId) {
        // The checkout never made a subscription (the API stopped in between): give the place back.
        if (await releaseFounderSlot(db, slot.workspaceId, null)) out.slotsReleased++;
        continue;
      }
      const sub = await rzp.fetchSubscription(slot.subscriptionId);
      if (NEVER_PAID_OVER.has(sub.status) && (sub.paid_count ?? 0) === 0) {
        // Never authorised within 24 hours, or ended before its first charge. One still "created" is cancelled at
        // Razorpay first, so its page can't be paid at the founder price once the place is gone.
        if (sub.status === "created") await rzp.cancelSubscription(sub.id, false);
        if (await releaseFounderSlot(db, slot.workspaceId, sub.id)) out.slotsReleased++;
      } else if (noteOf(sub, "app") === "jade" && noteOf(sub, "workspace_id") === slot.workspaceId) {
        // It went ahead and Jade missed it: apply it (its first charge makes the place used).
        await refreshSubscription(db, billing, slot.workspaceId, sub.id, now);
      }
    } catch {
      console.error(`billing: couldn't check a held founder place of workspace=${slot.workspaceId}; next hour`);
    }
  }
  return out;
}
