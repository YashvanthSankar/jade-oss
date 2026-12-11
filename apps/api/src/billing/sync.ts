import { and, eq, isNotNull, lt, sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { type CancelEntry, workspaceBilling } from "../db/schema.js";
import { type Billing, planPrices } from "./index.js";
import { RazorpayError } from "./razorpay.js";
import { type ApplyOutcome, applySubscription, billingRow, lockBilling, type Loser, TERMINAL_STATUS } from "./store.js";

/**
 * The one way any Razorpay state reaches a workspace (webhooks, checkout verification, plan changes, cancel, resume,
 * seat sync and the worker): fetch the subscription from Razorpay with no database transaction open, then take the
 * workspace's billing lock and apply it. Always a fresh fetch, stamped with the moment it was made: if a newer
 * snapshot was applied meanwhile (subscriptionSyncedAt), fetch again, so an older copy never overwrites a newer one.
 * Afterwards, any losing Jade subscription that is live at Razorpay is cancelled there (it would charge twice).
 */
export async function refreshSubscription(db: Db, billing: Billing, workspaceId: string, subscriptionId: string, now: Date): Promise<ApplyOutcome | "ignored"> {
  const rzp = billing.razorpay;
  if (!rzp) return "ignored";
  const prices = await planPrices(billing, now.getTime());
  for (let attempt = 0; attempt < 3; attempt++) {
    const fetchedAt = new Date();
    const sub = await rzp.fetchSubscription(subscriptionId);
    const res = await db.transaction(async (tx) => {
      await lockBilling(tx, workspaceId);
      const row = await billingRow(tx, workspaceId);
      if (!row) return "ignored" as const;
      if (row.razorpaySubscriptionId === sub.id && row.subscriptionSyncedAt && row.subscriptionSyncedAt.getTime() > fetchedAt.getTime()) return "again" as const;
      return applySubscription(tx, row, sub, billing.config, prices, now, fetchedAt);
    });
    if (res === "again") continue;
    if (res === "ignored") return res;
    for (const loser of res.cancel) await cancelLoser(db, billing, workspaceId, loser, now);
    // A code's subscription whose first charge failed (Task 33): best effort; the hold is already given back.
    if (res.cancelUnpaid) await rzp.cancelSubscription(res.cancelUnpaid, false).catch(() => console.error(`billing: couldn't cancel an unpaid code subscription of workspace=${workspaceId}`));
    return res.outcome;
  }
  return "ignored";
}

/** The owners' notice about a charged duplicate: what happened (or is happening), and how the refund comes. */
export function refundNotice(contact: string | null, done: boolean): string {
  const what = done ? "We cancelled an older plan that was charged for this workspace." : "We're cancelling an older plan that was charged for this workspace.";
  return `${what} ${contact ? `Write to ${contact} for a refund.` : "We'll refund it and contact you by email."}`;
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Pending cancels: hourly for the first day, then daily; after 7 days they need a person. */
const nextTry = (firstFailedAt: Date, now: Date) => new Date(now.getTime() + (now.getTime() - firstFailedAt.getTime() < DAY ? HOUR : DAY));

export type CancelResult = "done" | "pending" | "manual" | "skipped" | "error";

/**
 * Cancels a Jade subscription that lost to the workspace's current one but is live at Razorpay (an older plan paid by
 * a retry or an emailed link, or two checkouts), and records what became of it in the workspace's cancel queue:
 * - done: Razorpay says it is over;
 * - pending: Razorpay couldn't be reached; retried hourly for a day, then daily;
 * - manual: Razorpay refused while it is still live, or 7 days of retries failed. Logged once and shown to the
 *   server admin as "Cancel <id> in Razorpay by hand".
 * The first time a duplicate is seen charged (also one queued earlier while uncharged), owners get a notice and the
 * admin a refund mark (if none is open); after that the notice
 * changes only when its wording does (cancelling → cancelled, unless dismissed), and the refund mark is never set
 * again (so Dismiss and Mark refunded stick). A queued id that has become the workspace's own plan is dropped, never
 * cancelled. Never throws.
 */
export async function cancelLoser(db: Db, billing: Billing, workspaceId: string, loser: Loser, now: Date): Promise<CancelResult> {
  try {
    const row = await billingRow(db, workspaceId);
    if (!row) return "skipped";
    const queue: CancelEntry[] = row.cancelQueue ?? [];
    const prev = queue.find((e) => e.id === loser.id);
    const rest = queue.filter((e) => e.id !== loser.id);
    if (row.razorpaySubscriptionId === loser.id) {
      // It became the workspace's plan meanwhile: never cancel it from here.
      if (prev) await db.update(workspaceBilling).set({ cancelQueue: rest }).where(eq(workspaceBilling.workspaceId, workspaceId));
      return "skipped";
    }
    if (prev?.status === "done" || prev?.status === "manual") return prev.status;

    let result: CancelResult;
    try {
      const s = await billing.razorpay!.cancelSubscription(loser.id, false);
      result = TERMINAL_STATUS.has(s.status) ? "done" : "pending";
    } catch (err) {
      if (err instanceof RazorpayError && err.status >= 400 && err.status < 500) {
        const s = await billing.razorpay!.fetchSubscription(loser.id).catch(() => null);
        result = s && TERMINAL_STATUS.has(s.status) ? "done" : s ? "manual" : "pending";
      } else result = "pending";
    }
    const firstFailedAt = prev?.firstFailedAt ? new Date(prev.firstFailedAt) : now;
    if (result === "pending" && now.getTime() - firstFailedAt.getTime() >= 7 * DAY) result = "manual";
    const entry: CancelEntry = {
      id: loser.id,
      charged: loser.charged || !!prev?.charged,
      status: result as "done" | "pending" | "manual",
      attempts: (prev?.attempts ?? 0) + (result === "done" ? 0 : 1),
      ...(result === "done" ? {} : { firstFailedAt: firstFailedAt.toISOString() }),
      ...(result === "pending" ? { nextAt: nextTry(firstFailedAt, now).toISOString() } : {}),
    };
    if (result === "done") console.warn(`billing: cancelled a duplicate subscription for workspace=${workspaceId} charged=${entry.charged}`);
    else if (result === "manual") console.error(`billing: couldn't cancel duplicate subscription ${loser.id} for workspace=${workspaceId}; cancel it in Razorpay by hand`);
    else console.error(`billing: couldn't cancel a duplicate subscription for workspace=${workspaceId} yet; retrying ${entry.nextAt}`);

    const set: Partial<typeof workspaceBilling.$inferInsert> = { cancelQueue: [...rest, entry] };
    if (entry.charged) {
      const words = refundNotice(billing.config.contact, result === "done");
      // First seen as charged (new, or queued earlier while still uncharged): the notice and the refund mark.
      if (!prev?.charged) {
        set.notice = words;
        set.noticeAt = now;
        if (!row.refundDueAt) set.refundDueAt = now;
      } else if (row.notice && row.notice !== words) {
        set.notice = words; // the wording changed (cancelling → cancelled); a dismissed notice stays dismissed
      }
    }
    await db.update(workspaceBilling).set(set).where(eq(workspaceBilling.workspaceId, workspaceId));
    return result;
  } catch (err) {
    const c = (err as { code?: unknown } | null)?.code;
    console.error(`billing: recording a duplicate subscription's cancel failed workspace=${workspaceId} code=${typeof c === "string" ? c : "-"}`);
    return "error";
  }
}

/**
 * The worker: retries pending cancels that are due, oldest first (at most 100 an hour), and drops owner notices older
 * than 30 days. Never throws.
 */
export async function retryCancels(db: Db, billing: Billing, now: Date): Promise<number> {
  let n = 0;
  try {
    if (billing.razorpay) {
      const rows = await db
        .select({ workspaceId: workspaceBilling.workspaceId, queue: workspaceBilling.cancelQueue })
        .from(workspaceBilling)
        .where(sql`${workspaceBilling.cancelQueue} @> '[{"status":"pending"}]'::jsonb`);
      const due = rows
        .flatMap((r) => r.queue.filter((e) => e.status === "pending" && (!e.nextAt || new Date(e.nextAt).getTime() <= now.getTime())).map((e) => ({ ws: r.workspaceId, e })))
        .sort((x, y) => (x.e.firstFailedAt ?? "").localeCompare(y.e.firstFailedAt ?? ""))
        .slice(0, 100);
      for (const { ws, e } of due) if ((await cancelLoser(db, billing, ws, { id: e.id, charged: e.charged }, now)) === "done") n++;
    }
    await db
      .update(workspaceBilling)
      .set({ notice: null, noticeAt: null })
      .where(and(isNotNull(workspaceBilling.noticeAt), lt(workspaceBilling.noticeAt, new Date(now.getTime() - 30 * DAY))));
  } catch (err) {
    const c = (err as { code?: unknown } | null)?.code;
    console.error(`billing: retrying cancels failed code=${typeof c === "string" ? c : "-"}; next hour`);
  }
  return n;
}
