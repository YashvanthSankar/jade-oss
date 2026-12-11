import { and, count, eq, isNull } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { invites, workspaceBilling } from "../db/schema.js";
import type { Billing } from "./index.js";
import { quantityFor } from "./config.js";
import { plainText, RazorpayError } from "./razorpay.js";
import { billableSeats, billingRow, isLive, releaseLease, renewLease, takeLease } from "./store.js";
import { refreshSubscription } from "./sync.js";

/**
 * Seats (Task 27): Team bills owners + members (viewers are free), at least 2; Pro is one person. When a Team
 * workspace's seats change (someone joins, leaves, is removed, or moves between member/owner and viewer), Razorpay's
 * quantity follows at once (Razorpay prorates): in the same request, and the worker retries a failed update. When
 * Razorpay refuses (some subscription states can't change), its words are kept and shown to the owner.
 */

export type SeatSync = "synced" | "unchanged" | "skipped" | "failed";


/**
 * Tells Razorpay the workspace's seat count if it bills Team and the count changed. Never throws. Runs under the
 * workspace's billing lease (no transaction across the Razorpay call) and always sends the count of that moment, so two
 * syncs at once can't leave an older count billed. Razorpay only accepts changes to an authenticated or active
 * subscription: in any other state the sync is skipped quietly and runs again when the subscription is authenticated or
 * activated (its webhook). A refusal while active is kept as Razorpay's words and shown to the owner; new paid seats
 * (invites) wait until a sync goes through.
 */
export async function syncSeats(db: Db, billing: Billing, workspaceId: string, now: Date): Promise<SeatSync> {
  const rzp = billing.razorpay;
  if (!rzp || !billing.config.configured) return "skipped";
  const first = await billingRow(db, workspaceId);
  if (!first || first.exempt || first.plan !== "team" || !isLive(first)) return "skipped";
  let token: string | null = null;
  for (let i = 0; i < 5 && !token; i++) {
    token = await takeLease(db, workspaceId, now);
    if (!token) await new Promise((r) => setTimeout(r, 100));
  }
  if (!token) {
    await db.update(workspaceBilling).set({ seatSyncFailedAt: now }).where(eq(workspaceBilling.workspaceId, workspaceId));
    return "failed"; // the worker tries again
  }
  try {
    const row = await billingRow(db, workspaceId);
    if (!row || row.exempt || row.plan !== "team" || !isLive(row)) return "skipped";
    let sub = await rzp.fetchSubscription(row.razorpaySubscriptionId!);
    if (sub.status !== "authenticated" && sub.status !== "active") {
      await db.update(workspaceBilling).set({ seatSyncFailedAt: null }).where(eq(workspaceBilling.workspaceId, workspaceId));
      return "skipped";
    }
    const want = quantityFor("team", await billableSeats(db, workspaceId));
    // Still ours? A lease that ran out may have passed to someone else (maybe a checkout): mark a retry for the worker.
    if (!(await renewLease(db, workspaceId, token, new Date(Math.max(now.getTime(), Date.now()))))) {
      await db.update(workspaceBilling).set({ seatSyncFailedAt: now }).where(eq(workspaceBilling.workspaceId, workspaceId));
      return "failed";
    }
    if ((sub.quantity ?? 1) !== want) sub = await rzp.updateSubscription(sub.id, { quantity: want });
    await refreshSubscription(db, billing, workspaceId, sub.id, now);
    await db.update(workspaceBilling).set({ seatSyncFailedAt: null, seatSyncError: null }).where(eq(workspaceBilling.workspaceId, workspaceId));
    return "synced";
  } catch (err) {
    const refused = err instanceof RazorpayError && err.status >= 400 && err.status < 500;
    const code = err instanceof RazorpayError ? err.code : "-";
    console.error(`billing: seat update failed workspace=${workspaceId} code=${code}; the worker retries`);
    await db
      .update(workspaceBilling)
      .set({ seatSyncFailedAt: now, ...(refused ? { seatSyncError: plainText((err as RazorpayError).description) } : {}) })
      .where(eq(workspaceBilling.workspaceId, workspaceId))
      .catch(() => {});
    return "failed";
  } finally {
    await releaseLease(db, workspaceId, token).catch(() => {});
  }
}

/** Open (not accepted, not revoked) member invites: each would be a seat once accepted. */
export async function openMemberInvites(db: Pick<Db, "select">, workspaceId: string): Promise<number> {
  const [r] = await db
    .select({ n: count() })
    .from(invites)
    .where(and(eq(invites.workspaceId, workspaceId), eq(invites.role, "member"), isNull(invites.acceptedAt), isNull(invites.revokedAt)));
  return Number(r?.n ?? 0);
}
