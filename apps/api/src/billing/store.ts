import { and, count, eq, inArray, isNotNull, isNull, lt, lte, ne, or, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import type { Db } from "../db/client.js";
import { agentKeys, billingEvents, billingFounderSlots, members, projects, workspaceBilling } from "../db/schema.js";
import { AUTHORISE_HOURS, type BillingConfig, DAY_MS, FOUNDER_SLOTS, GRACE_DAYS, INBOX_KEY, kindFor, planOfPlanId } from "./config.js";
import type { PlanPrices } from "./index.js";
import { noteOf, type RzpSubscription } from "./razorpay.js";
import { redemptionOf, releaseCodeHold, usePromo } from "./codes.js";

/**
 * Billing rows and the rules that move them (Task 27). Razorpay's subscription is the source of truth for paid states:
 * every webhook and checkout verification re-fetches it, and `applySubscription` maps it onto the workspace's row under
 * the workspace's billing lock. The clock moves the rest (the sweep): a failed charge past its grace, or a cancelled
 * plan at its period end, drops the workspace back to Free.
 */

export type BillingRow = typeof workspaceBilling.$inferSelect;
export type BillingState = "free" | "active" | "past_due";
export type EffectiveState = BillingState | "exempt";
type Tx = Db;

export const effectiveState = (r: Pick<BillingRow, "state" | "exempt">): EffectiveState => (r.exempt ? "exempt" : (r.state as BillingState));
/** active or past_due on a subscription: Razorpay still bills it. */
export const isLive = (r: Pick<BillingRow, "state" | "razorpaySubscriptionId">) => !!r.razorpaySubscriptionId && (r.state === "active" || r.state === "past_due");
/**
 * A live plan its owners see and manage: any live plan of a workspace that pays, and the server admin's ₹10 test
 * (Task 32) also on an exempt workspace (which stays exempt: the gate never limits it, and it is exempt again when
 * the test ends).
 */
export const isBilled = (r: Pick<BillingRow, "state" | "razorpaySubscriptionId" | "exempt" | "isTest">) => isLive(r) && (!r.exempt || r.isTest);

/** Serialises billing changes for one workspace (webhooks, checkout, verification, seat sync). Separate from the data-write lock. */
export async function lockBilling(tx: Pick<Db, "execute">, workspaceId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`billing:${workspaceId}`}))`);
}
/** Serialises every founder-place claim on the server: the count and the claim can't be raced. */
async function lockFounderSlots(tx: Pick<Db, "execute">): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('billing:founder-slots'))`);
}

/**
 * A new workspace's billing row: Free (no card), or exempt (the server admin's own workspaces). Called where
 * workspaces are made: first-run setup, hosted sign-up and "Create a workspace".
 */
export async function createBilling(tx: Pick<Db, "insert">, workspaceId: string, o: { exempt: boolean; now: Date }): Promise<void> {
  await tx.insert(workspaceBilling).values({ workspaceId, state: "free", exempt: o.exempt, createdAt: o.now, updatedAt: o.now }).onConflictDoNothing();
}

export async function billingRow(db: Pick<Db, "select">, workspaceId: string): Promise<BillingRow | null> {
  const [r] = await db.select().from(workspaceBilling).where(eq(workspaceBilling.workspaceId, workspaceId));
  return r ?? null;
}

/** The row, made now (on Free) if a workspace somehow has none. */
export async function ensureBilling(db: Db, workspaceId: string, now: Date): Promise<BillingRow> {
  const found = await billingRow(db, workspaceId);
  if (found) return found;
  await createBilling(db, workspaceId, { exempt: false, now });
  return (await billingRow(db, workspaceId))!;
}

/** The workspace a subscription belongs to: its stored subscription, or the one its checkout made and is waiting on. */
export async function rowBySubscription(db: Pick<Db, "select">, subscriptionId: string): Promise<BillingRow | null> {
  const [r] = await db
    .select()
    .from(workspaceBilling)
    .where(or(eq(workspaceBilling.razorpaySubscriptionId, subscriptionId), eq(workspaceBilling.pendingSubscriptionId, subscriptionId)));
  return r ?? null;
}

/** What Free counts: active projects (not the built-in Inbox), active agent keys, and people (everyone, viewers too). */
export async function freeUsage(db: Pick<Db, "select">, workspaceId: string): Promise<{ projects: number; keys: number; people: number }> {
  const [p] = await db.select({ n: count() }).from(projects).where(and(eq(projects.workspaceId, workspaceId), isNull(projects.archivedAt), ne(projects.key, INBOX_KEY)));
  const [k] = await db.select({ n: count() }).from(agentKeys).where(and(eq(agentKeys.workspaceId, workspaceId), isNull(agentKeys.revokedAt)));
  const [m] = await db.select({ n: count() }).from(members).where(eq(members.workspaceId, workspaceId));
  return { projects: Number(p?.n ?? 0), keys: Number(k?.n ?? 0), people: Number(m?.n ?? 0) };
}

/** Owners + members (viewers are free). */
export async function billableSeats(db: Pick<Db, "select">, workspaceId: string): Promise<number> {
  const [r] = await db
    .select({ n: count() })
    .from(members)
    .where(and(eq(members.workspaceId, workspaceId), inArray(members.role, ["owner", "member"])));
  return Number(r?.n ?? 0);
}

/* ---------- Razorpay subscription → row ---------- */

/** Razorpay statuses in which the subscription is (or will be) billed, so the workspace works. */
export const LIVE_STATUS = new Set(["authenticated", "active", "pending", "halted"]);
/** Statuses that are over for good at Razorpay. */
export const TERMINAL_STATUS = new Set(["cancelled", "completed", "expired"]);
const ENDED_STATUS = new Set(["cancelled", "completed", "expired", "paused"]);
/** A code's subscription in these states with nothing paid gives its reservation back (Task 33). */
const PROMO_UNPAID_OVER = new Set(["cancelled", "completed", "expired", "halted", "pending", "paused"]);
/**
 * Task 34: a code's subscription (normal Pro, `start_at` in 30 days, a ₹10 add-on) in these states has had its ₹10
 * paid: Razorpay moves it to authenticated only once the add-on is processed. A failing one (pending, halted) counts
 * as paid only once Jade has seen it authorised (its code used on it); otherwise its hold goes back and it is cancelled.
 */
const UPFRONT_PAID_STATUS = new Set(["authenticated", "active"]);

export type ApplyOutcome = "applied" | "stale" | "pending";
/** A Jade subscription to cancel at Razorpay after the transaction (it would bill the workspace twice). */
export interface Loser {
  id: string;
  /** It was charged at least once: the owner is told, with where to ask for a refund. */
  charged: boolean;
}
export interface ApplyResult {
  outcome: ApplyOutcome;
  cancel: Loser[];
  /** A code's subscription whose first charge failed: its hold went back, so cancel it at Razorpay (best effort). */
  cancelUnpaid?: string;
}

const later = (a: Date | null, b: Date | null) => (!a ? b : !b ? a : a.getTime() >= b.getTime() ? a : b);

/**
 * Maps a subscription Razorpay just returned onto the workspace's row (call under lockBilling; no Razorpay call in
 * here). Order-proof: the caller re-fetches when a newer snapshot was applied meanwhile (subscriptionSyncedAt), and an
 * older subscription can't overwrite a newer one:
 * - a different subscription than the stored one never replaces a live plan; otherwise it is taken if it is live, or
 *   the newer of the two (Razorpay's `created_at`). One that isn't taken but is live at Razorpay is returned in
 *   `cancel`: two live subscriptions would charge the customer twice;
 * - `created` (not authorised yet) leaves the workspace as it was ("pending").
 * Paid time is `paid_through`: the end of the last period Razorpay charged successfully (it moves only when
 * `paid_count` goes up while the subscription is active), never a period whose charge failed.
 * - authenticated/active → active;
 * - pending/halted (a failed charge): never charged before → Free (no grace for a first charge that failed);
 *   otherwise past_due from the first time it was seen (kept for this subscription, also after it dropped to Free: a
 *   later event never restarts the grace), Free once 7 days have passed;
 * - cancelled/completed → active until paid_through if that is still ahead (never past the grace that already
 *   started: cancelling while past due is Free at once), else Free;
 * - paused/expired → Free.
 */
export async function applySubscription(
  tx: Tx,
  row: BillingRow,
  sub: RzpSubscription,
  config: BillingConfig,
  prices: PlanPrices | null,
  now: Date,
  fetchedAt: Date = now,
): Promise<ApplyResult> {
  const created = new Date(sub.created_at * 1000);
  const live = LIVE_STATUS.has(sub.status);
  const paidCount = sub.paid_count ?? 0;
  const cancel: Loser[] = [];
  const subKind = planOfPlanId(config, sub.plan_id);
  const codeNote = noteOf(sub, "workspace_id") === row.workspaceId ? noteOf(sub, "code") : null;
  // A discount code's one-cycle month (Task 33, made before Task 34) is on the ₹10 plan too, but it is a real Pro plan,
  // not the admin's test. Its reservation is settled whatever else happens: charged → the code is used (also when it
  // lost to another plan); over or failing unpaid → the reservation goes back.
  const promoCode = subKind?.test ? codeNote : null;
  // Task 34: a code's subscription on the normal Pro plan, its ₹10 charged with the authorisation. Paid once Razorpay
  // authorised it, and stays paid afterwards (a failed charge at day 30, a cancel in the first month): the code was
  // used on it.
  const upfrontCode = subKind && !subKind.test ? codeNote : null;
  let upfrontPaid = false;
  if (upfrontCode) {
    const red = await redemptionOf(tx, row.workspaceId);
    upfrontPaid = paidCount > 0 || UPFRONT_PAID_STATUS.has(sub.status) || (red?.status === "used" && red.subscriptionId === sub.id);
  }
  // A failing one (pending/halted, nothing paid) is cancelled at Razorpay too, so a later retry can't charge a use
  // that is no longer reserved.
  const settlePromo = async (): Promise<string | undefined> => {
    const code = promoCode ?? upfrontCode;
    if (!code) return undefined;
    if (paidCount > 0 || upfrontPaid) await usePromo(tx, row.workspaceId, sub.id, code, now);
    else if (PROMO_UNPAID_OVER.has(sub.status)) {
      await releaseCodeHold(tx, row.workspaceId, sub.id);
      if (sub.status === "pending" || sub.status === "halted") return sub.id;
    }
    return undefined;
  };
  if (row.razorpaySubscriptionId && row.razorpaySubscriptionId !== sub.id) {
    // While the workspace has a live plan, no other subscription takes its place; otherwise a live one, or the newer.
    const storedLive = isLive(row);
    const newer = !row.subscriptionCreatedAt || created.getTime() >= row.subscriptionCreatedAt.getTime();
    const take = !storedLive && (live || newer);
    if (!take) {
      // A Jade subscription that isn't this workspace's current one, live at Razorpay: it would bill twice.
      if (live && sub.status !== "created") cancel.push({ id: sub.id, charged: paidCount > 0 || upfrontPaid });
      return { outcome: "stale", cancel, cancelUnpaid: await settlePromo() };
    }
  }
  if (sub.status === "created") return { outcome: "pending", cancel };
  const kind = subKind;
  if (!kind) {
    console.warn(`billing: subscription for workspace=${row.workspaceId} has a plan this server doesn't sell; ignored`);
    return { outcome: "stale", cancel };
  }
  const test = !!kind.test && !noteOf(sub, "code");
  const sameSub = row.razorpaySubscriptionId === sub.id;
  // A code's ₹10 first month counts as paid time (Task 34): a failed charge at its end gets the usual grace.
  const paid = paidCount > 0 || upfrontPaid;
  const periodEnd = sub.current_end ? new Date(sub.current_end * 1000) : null;
  const graceOver = (since: Date) => since.getTime() + GRACE_DAYS * DAY_MS <= now.getTime();

  // Paid time moves only with a successful charge.
  const prevPaid = sameSub ? (row.paidCount ?? 0) : 0;
  let paidThrough = sameSub ? row.paidThrough : null;
  // A charge of this same subscription that went through just before a cancel (its webhook not here yet) counts too,
  // and so does the one charge of the checkout's own subscription first seen already over (a code's one-cycle month
  // that Razorpay marked completed: a normal end, Task 33).
  const freshCharge = (sameSub || row.pendingSubscriptionId === sub.id) && paidCount > prevPaid && !!periodEnd;
  if ((sub.status === "active" && paidCount > 0 && periodEnd && (freshCharge || !paidThrough)) || ((sub.status === "cancelled" || sub.status === "completed") && freshCharge)) paidThrough = later(paidThrough, periodEnd);
  // Task 34: the ₹10 paid for the month up to `start_at` (the first plan charge). Kept after a cancel in that month.
  // Not decided by paid_count alone: Razorpay may count the add-on's payment (then it is 1 before any plan charge).
  const startAtSec = sub.start_at ?? sub.charge_at ?? null;
  const start = startAtSec ? new Date(startAtSec * 1000) : null;
  const firstMonth = !!upfrontCode && upfrontPaid && !!start && paidCount <= 1 && (sub.status === "authenticated" || start.getTime() > now.getTime());
  if (firstMonth) paidThrough = later(paidThrough, start);

  let state: BillingState;
  let reason: BillingRow["downgradeReason"] = null;
  let pastDueSince: Date | null = null;
  let cancelAtPeriodEnd = sameSub ? row.cancelAtPeriodEnd : false;
  let currentPeriodEnd: Date | null = periodEnd ?? (sub.charge_at ? new Date(sub.charge_at * 1000) : null);
  if (firstMonth && sub.status === "authenticated" && start!.getTime() <= now.getTime()) {
    // Task 34: start_at has passed and Razorpay hasn't charged Pro's first ₹999 yet (still authenticated): past due
    // from start_at, so the usual grace runs from there and the sweep moves it to Free once it is over.
    pastDueSince = (sameSub ? row.pastDueSince : null) ?? start!;
    state = graceOver(pastDueSince) ? "free" : "past_due";
    if (state === "free") reason = "payment_failed";
  } else if (sub.status === "authenticated" || sub.status === "active") {
    state = "active";
    // A code's month is never renewed: it ends at what was paid for on Jade's side (the minute sweep), whatever
    // status Razorpay reports afterwards (Task 33).
    if (promoCode && paid && paidThrough) cancelAtPeriodEnd = true;
    if (cancelAtPeriodEnd && paidThrough) currentPeriodEnd = paidThrough;
  } else if (sub.status === "pending" || sub.status === "halted") {
    if (!paid) {
      // The first charge failed: there is no paid time and no grace. The workspace stays on Free.
      state = "free";
    } else if (sameSub && row.state === "free" && row.downgradeReason === "payment_failed") {
      // Already dropped to Free for this failing subscription: nothing restarts the grace.
      state = "free";
      pastDueSince = row.pastDueSince;
    } else {
      pastDueSince = (sameSub ? row.pastDueSince : null) ?? now;
      state = graceOver(pastDueSince) ? "free" : "past_due";
      if (state === "free") reason = "payment_failed";
    }
  } else if (sub.status === "cancelled" || sub.status === "completed") {
    // Paid time left, unless the plan was past due (a cancel then ends it at once: the failed period was never paid).
    // The admin's ₹10 test ends when it is cancelled (Task 32): its paid time isn't worth keeping.
    const endAt = test || (row.state === "past_due" && sameSub && !freshCharge) ? null : paidThrough;
    if (endAt && endAt.getTime() > now.getTime()) {
      state = "active";
      cancelAtPeriodEnd = true;
      currentPeriodEnd = endAt;
    } else {
      state = "free";
      reason = "canceled";
    }
  } else {
    state = "free";
    reason = "canceled";
  }
  // A code's month never touches the founder places (Task 33).
  const founder = row.founderPrice || (kind.founder && paid);
  const quantity = sub.quantity ?? 1;
  // The admin's test plan isn't one of the priced plans: its amount isn't shown.
  const price = kind.test ? undefined : prices?.[kindFor(kind.plan, kind.founder)];
  const pendingDone = row.pendingSubscriptionId === sub.id;
  const wasPaid = row.state === "active" || row.state === "past_due";
  const downgrade = state === "free" && wasPaid && paid;
  await tx
    .update(workspaceBilling)
    .set({
      state,
      razorpaySubscriptionId: sub.id,
      razorpayCustomerId: sub.customer_id ?? row.razorpayCustomerId,
      subscriptionStatus: sub.status,
      subscriptionCreatedAt: created,
      subscriptionSyncedAt: fetchedAt,
      shortUrl: sub.short_url ?? null,
      paidCount,
      paidThrough,
      plan: state === "free" ? null : kind.plan,
      founderPrice: founder,
      isTest: test,
      seatsBilled: quantity,
      amountMinor: price ? price.amountMinor * quantity : null,
      currency: price?.currency ?? null,
      currentPeriodEnd,
      cancelAtPeriodEnd: state === "active" ? cancelAtPeriodEnd : false,
      // The grace start stays with its subscription while it is failing (so nothing can restart it).
      pastDueSince,
      // A paid plan that just ended is a downgrade; a workspace already on Free keeps its record as it was.
      downgradedAt: downgrade ? now : row.downgradedAt,
      downgradeReason: downgrade ? (reason ?? "canceled") : row.downgradeReason,
      ...(pendingDone ? { pendingSubscriptionId: null, pendingPlan: null, pendingSince: null } : {}),
      updatedAt: now,
    })
    .where(eq(workspaceBilling.workspaceId, row.workspaceId));
  if (kind.founder && paid) await useFounderSlot(tx, row.workspaceId, sub.id, now);
  // Never charged and over: its founder place goes back (no subscription started), and a code's reservation.
  const neverPaidOver = !paid && (ENDED_STATUS.has(sub.status) || sub.status === "pending" || sub.status === "halted");
  if (neverPaidOver && !founder) await releaseFounderSlot(tx, row.workspaceId, sub.id);
  return { outcome: "applied", cancel, cancelUnpaid: await settlePromo() };
}

/* ---------- the billing lease ---------- */

/**
 * A short lease on the workspace's billing (checkout, seat sync), taken with one conditional UPDATE: no transaction
 * is held across Razorpay calls. It carries a fencing token: only its holder can renew it, write under it or release
 * it, so a holder whose lease ran out can't clear (or act under) the next holder's. Returns the token, or null when
 * someone else holds it.
 */
export async function takeLease(db: Pick<Db, "update">, workspaceId: string, now: Date, ms = 60_000): Promise<string | null> {
  const token = randomUUID();
  const got = await db
    .update(workspaceBilling)
    .set({ billingLockUntil: new Date(now.getTime() + ms), billingLockToken: token })
    .where(and(eq(workspaceBilling.workspaceId, workspaceId), or(isNull(workspaceBilling.billingLockUntil), lt(workspaceBilling.billingLockUntil, now))))
    .returning({ id: workspaceBilling.workspaceId });
  return got.length ? token : null;
}
/** Extends the lease while it is still ours (same token); false when it was lost. */
export async function renewLease(db: Pick<Db, "update">, workspaceId: string, token: string, now: Date, ms = 60_000): Promise<boolean> {
  const got = await db
    .update(workspaceBilling)
    .set({ billingLockUntil: new Date(now.getTime() + ms) })
    .where(and(eq(workspaceBilling.workspaceId, workspaceId), eq(workspaceBilling.billingLockToken, token)))
    .returning({ id: workspaceBilling.workspaceId });
  return got.length > 0;
}
/** Gives the lease back, only if it is still ours. */
export async function releaseLease(db: Pick<Db, "update">, workspaceId: string, token: string): Promise<void> {
  await db
    .update(workspaceBilling)
    .set({ billingLockUntil: null, billingLockToken: null })
    .where(and(eq(workspaceBilling.workspaceId, workspaceId), eq(workspaceBilling.billingLockToken, token)));
}

/* ---------- founder places ---------- */

/** Places taken (held by a checkout, or used for good). */
export async function founderSlotsTaken(db: Pick<Db, "select">): Promise<number> {
  const [r] = await db.select({ n: count() }).from(billingFounderSlots);
  return Number(r?.n ?? 0);
}

/**
 * Takes a founder place for this workspace's checkout, in one transaction under the server-wide lock: the workspace's
 * own place if it already has one, else the lowest free slot while fewer than 10 are taken. Returns whether the
 * checkout gets the founder price and whether this call took a new place (to give back if the checkout can't start).
 */
export async function claimFounderSlot(db: Db, workspaceId: string, now: Date): Promise<{ founder: boolean; claimed: boolean }> {
  return db.transaction(async (tx) => {
    await lockFounderSlots(tx);
    const [mine] = await tx.select().from(billingFounderSlots).where(eq(billingFounderSlots.workspaceId, workspaceId));
    // One place per workspace; a hold older than 24 hours that never became a charge is given back first (it competes
    // for a place again like anyone else, so a re-click can't keep a place forever).
    if (mine && !(mine.status === "held" && mine.claimedAt.getTime() < now.getTime() - AUTHORISE_HOURS * 3_600_000)) return { founder: true, claimed: false };
    if (mine) await tx.delete(billingFounderSlots).where(eq(billingFounderSlots.slot, mine.slot));
    const taken = (await tx.select({ slot: billingFounderSlots.slot }).from(billingFounderSlots)).map((r) => r.slot);
    if (taken.length >= FOUNDER_SLOTS) return { founder: false, claimed: false };
    let slot = 1;
    while (taken.includes(slot)) slot++;
    await tx.insert(billingFounderSlots).values({ slot, workspaceId, status: "held", claimedAt: now });
    return { founder: true, claimed: true };
  });
}

/**
 * Ties a held place to the subscription it was taken for (only that subscription's end gives it back). The hold's
 * clock is not renewed: an abandoned hold is released 24 hours after it was first taken, however often checkout is
 * opened again.
 */
export async function attachFounderSubscription(db: Pick<Db, "update">, workspaceId: string, subscriptionId: string): Promise<void> {
  await db
    .update(billingFounderSlots)
    .set({ subscriptionId })
    .where(and(eq(billingFounderSlots.workspaceId, workspaceId), eq(billingFounderSlots.status, "held")));
}

/**
 * Gives a held place back: the subscription was never authorised, or ended before its first charge. With
 * `subscriptionId`, only if the place is still tied to that subscription (a newer checkout keeps it); without, only a
 * place that never got one (the checkout failed to start).
 */
export async function releaseFounderSlot(db: Pick<Db, "delete">, workspaceId: string, subscriptionId: string | null): Promise<boolean> {
  const gone = await db
    .delete(billingFounderSlots)
    .where(
      and(
        eq(billingFounderSlots.workspaceId, workspaceId),
        eq(billingFounderSlots.status, "held"),
        subscriptionId ? eq(billingFounderSlots.subscriptionId, subscriptionId) : isNull(billingFounderSlots.subscriptionId),
      ),
    )
    .returning({ slot: billingFounderSlots.slot });
  return gone.length > 0;
}

/**
 * The first charge at the founder price went through: the workspace's place is used for life. If it somehow holds
 * none, it takes a free one if there is one; the founder price stays on the workspace either way, because that is
 * what Razorpay charges.
 */
async function useFounderSlot(tx: Tx, workspaceId: string, subscriptionId: string, now: Date): Promise<void> {
  await lockFounderSlots(tx);
  const done = await tx
    .update(billingFounderSlots)
    .set({ status: "used", usedAt: now, subscriptionId })
    .where(and(eq(billingFounderSlots.workspaceId, workspaceId), eq(billingFounderSlots.status, "held")))
    .returning({ slot: billingFounderSlots.slot });
  if (done.length) return;
  const [mine] = await tx.select().from(billingFounderSlots).where(eq(billingFounderSlots.workspaceId, workspaceId));
  if (mine) return;
  const taken = (await tx.select({ slot: billingFounderSlots.slot }).from(billingFounderSlots)).map((r) => r.slot);
  if (taken.length >= FOUNDER_SLOTS) {
    // It paid the founder price, so it keeps it (an 11th founder); the server admin sees it in Settings → Admin.
    console.error(`billing: workspace=${workspaceId} was charged the founder price but all ${FOUNDER_SLOTS} places are taken; honoured`);
    await tx.update(workspaceBilling).set({ founderOverflowAt: now }).where(and(eq(workspaceBilling.workspaceId, workspaceId), isNull(workspaceBilling.founderOverflowAt)));
    return;
  }
  let slot = 1;
  while (taken.includes(slot)) slot++;
  await tx.insert(billingFounderSlots).values({ slot, workspaceId, status: "used", subscriptionId, claimedAt: now, usedAt: now });
}

/* ---------- the clock ---------- */

/**
 * The per-minute sweep (the worker): a failed charge 7 days on, or a cancelled plan whose paid period has ended, drops
 * the workspace back to Free (nothing is deleted). Hosted with billing set up only. Returns the workspaces it moved.
 */
export async function sweepBilling(db: Db, config: BillingConfig, now: Date): Promise<string[]> {
  if (!config.configured) return [];
  // The grace start stays on the row (for its subscription): a later event for the same failing subscription keeps Free.
  const toFree = { state: "free", plan: null, cancelAtPeriodEnd: false, downgradedAt: now, updatedAt: now } as const;
  const graceStart = new Date(now.getTime() - GRACE_DAYS * DAY_MS);
  // Workspaces that pay, and an exempt one's test plan (Task 32), which ends like any plan (exempt stays as it is).
  const paying = or(eq(workspaceBilling.exempt, false), eq(workspaceBilling.isTest, true));
  const unpaid = await db
    .update(workspaceBilling)
    .set({ ...toFree, downgradeReason: "payment_failed" })
    .where(and(eq(workspaceBilling.state, "past_due"), paying, isNotNull(workspaceBilling.pastDueSince), lte(workspaceBilling.pastDueSince, graceStart)))
    .returning({ id: workspaceBilling.workspaceId });
  const ended = await db
    .update(workspaceBilling)
    .set({ ...toFree, downgradeReason: "canceled" })
    .where(
      and(
        eq(workspaceBilling.state, "active"),
        eq(workspaceBilling.cancelAtPeriodEnd, true),
        paying,
        isNotNull(workspaceBilling.currentPeriodEnd),
        lte(workspaceBilling.currentPeriodEnd, now),
      ),
    )
    .returning({ id: workspaceBilling.workspaceId });
  return [...unpaid, ...ended].map((r) => r.id);
}

/* ---------- webhook bookkeeping ---------- */

export async function eventSeen(db: Pick<Db, "select">, id: string): Promise<boolean> {
  const [r] = await db.select({ id: billingEvents.id }).from(billingEvents).where(eq(billingEvents.id, id));
  return !!r;
}
export async function recordEvent(db: Pick<Db, "insert">, id: string, type: string, workspaceId: string | null, now: Date): Promise<void> {
  await db.insert(billingEvents).values({ id, type, workspaceId, receivedAt: now }).onConflictDoNothing();
}
/** Processed-event ids are kept 30 days (Razorpay retries for a day). */
export async function purgeBillingEvents(db: Db, now: Date): Promise<number> {
  const gone = await db.delete(billingEvents).where(lt(billingEvents.receivedAt, new Date(now.getTime() - 30 * DAY_MS))).returning({ id: billingEvents.id });
  return gone.length;
}

/** Rows whose seat count Razorpay should be told about (Team, live, and billed ≠ wanted, or the last update failed). */
export async function seatDrift(db: Db): Promise<string[]> {
  const rows = await db.execute(sql`
    select b.workspace_id as id from ${workspaceBilling} b
    where b.plan = 'team' and b.state in ('active','past_due') and b.razorpay_subscription_id is not null and not b.exempt
      and b.subscription_status in ('authenticated','active')
      and (b.seat_sync_failed_at is not null or coalesce(b.seats_billed, 0) <> greatest(2,
        (select count(*) from ${members} m where m.workspace_id = b.workspace_id and m.role in ('owner','member'))))
    limit 200`);
  return (Array.isArray(rows) ? rows : (rows as { rows: { id: string }[] }).rows).map((r) => (r as { id: string }).id);
}

/** Live subscriptions whose period ended over an hour ago without word from Razorpay (a missed webhook): re-fetch them. */
export async function overdueSubscriptions(db: Db, now: Date): Promise<BillingRow[]> {
  return db
    .select()
    .from(workspaceBilling)
    .where(
      and(
        inArray(workspaceBilling.state, ["active", "past_due"]),
        isNotNull(workspaceBilling.razorpaySubscriptionId),
        lt(workspaceBilling.currentPeriodEnd, new Date(now.getTime() - 3_600_000)),
      ),
    )
    .limit(100);
}

/** Held places older than the authorisation window (24 hours): the worker asks Razorpay what became of them. */
export async function staleHeldSlots(db: Db, now: Date) {
  return db
    .select()
    .from(billingFounderSlots)
    .where(and(eq(billingFounderSlots.status, "held"), lt(billingFounderSlots.claimedAt, new Date(now.getTime() - AUTHORISE_HOURS * 3_600_000))))
    .limit(50);
}
