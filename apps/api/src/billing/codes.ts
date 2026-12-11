import { and, asc, count, eq, isNull, lt, ne, sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { billingCodeRedemptions, billingCodes } from "../db/schema.js";

/**
 * Discount codes (Task 33, Task 34): ₹10 for the first month, then normal Pro. A code's checkout makes a subscription
 * on the normal Pro plan (never the founder plan) that starts in 30 days (`start_at`), with a ₹10 add-on that Razorpay
 * charges with the authorisation payment. The mandate is therefore for the real Pro price. Authorised (the ₹10 paid),
 * the workspace is Pro until `start_at`; from then on it is a normal Pro subscription (charged → active; a failed
 * charge → the usual grace). Cancelled in the first month: nothing more is ever charged, Pro until `start_at`, then Free.
 * Task 33's one-cycle subscriptions (₹10 plan, `total_count: 1`) made before Task 34 still run until they end.
 * - The server admin makes codes; owners check one, then check out with it.
 * - A checkout reserves a use under the code's lock (a reservation counts like a use), so parallel checkouts can never
 *   pass `max_uses`; the use is counted once the ₹10 is paid. A reservation whose checkout never starts, or whose
 *   subscription isn't paid within its 30 minutes (or ends unpaid), is given back.
 * - One code per workspace, ever (once one was paid); one open reservation per person, across their workspaces.
 *   Team is not eligible. A code never claims or uses a founder place.
 */

/** Codes are case-insensitive: stored and compared upper-case. */
export const CODE_RE = /^[A-Z0-9-]{8,32}$/;
export const normalizeCode = (raw: string) => raw.trim().toUpperCase();
export type CodeReason = "unknown" | "expired" | "used_up" | "off" | "not_eligible";
export type CodeVerdict = { ok: true; code: string } | { ok: false; reason: CodeReason };
/** Code checks (and checkouts with a code) per person per hour, and for everyone together, so codes can't be guessed. */
export const CODE_CHECKS_PER_HOUR = 20;
export const CODE_CHECKS_PER_HOUR_ALL = 200;
/** A code's checkout can be paid for this long (Razorpay's `expire_by`); its reservation is given back after 35. */
export const PROMO_AUTHORISE_MINUTES = 30;
export const PROMO_HOLD_MINUTES = 35;
/** Task 34: what a code's first month costs (the add-on charged with the authorisation), and how long it lasts. */
export const PROMO_UPFRONT = { amountMinor: 1000, currency: "INR" } as const;
export const PROMO_FIRST_MONTH_DAYS = 30;
/** The add-on Razorpay charges with a code's authorisation payment. */
export const promoAddon = (code: string) => ({ item: { name: `Jade Pro: first month (code ${code})`, amount: PROMO_UPFRONT.amountMinor, currency: PROMO_UPFRONT.currency } });

export type Redemption = typeof billingCodeRedemptions.$inferSelect;
type Tx = Pick<Db, "select" | "insert" | "update" | "delete" | "execute">;

/** Serialises everything that counts a code's uses and reservations. */
async function lockCode(tx: Pick<Db, "execute">, code: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`billing:code:${code}`}))`);
}
/** Serialises one person's reservations (one open at a time, across their workspaces). */
async function lockPerson(tx: Pick<Db, "execute">, userId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`billing:code-user:${userId}`}))`);
}

export async function redemptionOf(db: Pick<Db, "select">, workspaceId: string): Promise<Redemption | null> {
  const [r] = await db.select().from(billingCodeRedemptions).where(eq(billingCodeRedemptions.workspaceId, workspaceId));
  return r ?? null;
}

/**
 * Whether this person may use the code in this workspace now, and the code as stored. `blocked`: the workspace has a
 * live plan or is exempt (a code starts a workspace's Pro). Reasons, in this order: unknown, off, expired, not_eligible
 * (Team, a blocked workspace, one that already used a code, or a person with a code's checkout open in another
 * workspace), used_up (its uses plus other workspaces' reservations).
 */
export async function codeVerdict(
  db: Pick<Db, "select">,
  o: { workspaceId: string; userId: string; raw: string; plan: "pro" | "team"; blocked: boolean; now: Date; available: boolean },
): Promise<CodeVerdict> {
  const code = normalizeCode(o.raw);
  if (!CODE_RE.test(code)) return { ok: false, reason: "unknown" };
  const [c] = await db.select().from(billingCodes).where(eq(billingCodes.code, code));
  if (!c) return { ok: false, reason: "unknown" };
  // Billing not set up: there is nothing to sell, every code is off.
  if (!c.active || !o.available) return { ok: false, reason: "off" };
  if (c.expiresAt && c.expiresAt.getTime() <= o.now.getTime()) return { ok: false, reason: "expired" };
  if (o.plan !== "pro" || o.blocked) return { ok: false, reason: "not_eligible" };
  const mine = await redemptionOf(db, o.workspaceId);
  if (mine?.status === "used") return { ok: false, reason: "not_eligible" };
  const [elsewhere] = await db
    .select({ n: count() })
    .from(billingCodeRedemptions)
    .where(and(eq(billingCodeRedemptions.claimedBy, o.userId), eq(billingCodeRedemptions.status, "held"), ne(billingCodeRedemptions.workspaceId, o.workspaceId)));
  if (Number(elsewhere?.n ?? 0) > 0) return { ok: false, reason: "not_eligible" };
  const [held] = await db
    .select({ n: count() })
    .from(billingCodeRedemptions)
    .where(and(eq(billingCodeRedemptions.code, code), eq(billingCodeRedemptions.status, "held"), ne(billingCodeRedemptions.workspaceId, o.workspaceId)));
  if (c.uses + Number(held?.n ?? 0) >= c.maxUses) return { ok: false, reason: "used_up" };
  return { ok: true, code };
}

/**
 * Checkout: checks the code again under the person's and the code's locks and reserves a use for this workspace (its
 * earlier reservation, if any, is replaced: the checkout cancelled that subscription first). The reservation is tied
 * to the subscription by attachCodeSubscription, and given back by releaseCodeHold.
 */
export async function claimCode(db: Db, o: { workspaceId: string; userId: string; raw: string; plan: "pro" | "team"; now: Date; available: boolean }): Promise<CodeVerdict> {
  return db.transaction(async (tx) => {
    const code = normalizeCode(o.raw);
    await lockPerson(tx, o.userId);
    if (CODE_RE.test(code)) await lockCode(tx, code);
    const v = await codeVerdict(tx, { ...o, blocked: false });
    if (!v.ok) return v;
    const fields = { code: v.code, status: "held", subscriptionId: null, claimedBy: o.userId, claimedAt: o.now, usedAt: null };
    await tx
      .insert(billingCodeRedemptions)
      .values({ workspaceId: o.workspaceId, ...fields })
      .onConflictDoUpdate({ target: billingCodeRedemptions.workspaceId, set: fields, setWhere: eq(billingCodeRedemptions.status, "held") });
    return v;
  });
}

/** Ties this workspace's reservation to the subscription its checkout made. */
export async function attachCodeSubscription(db: Pick<Db, "update">, workspaceId: string, subscriptionId: string): Promise<void> {
  await db
    .update(billingCodeRedemptions)
    .set({ subscriptionId })
    .where(and(eq(billingCodeRedemptions.workspaceId, workspaceId), eq(billingCodeRedemptions.status, "held")));
}

/**
 * Gives a reservation back: with `subscriptionId`, only while it is still tied to that subscription (never paid and
 * over, or past its window); without, only one that never got a subscription (the checkout failed to start). A used
 * code is never given back.
 */
export async function releaseCodeHold(db: Pick<Db, "delete">, workspaceId: string, subscriptionId: string | null): Promise<boolean> {
  const gone = await db
    .delete(billingCodeRedemptions)
    .where(
      and(
        eq(billingCodeRedemptions.workspaceId, workspaceId),
        eq(billingCodeRedemptions.status, "held"),
        subscriptionId ? eq(billingCodeRedemptions.subscriptionId, subscriptionId) : isNull(billingCodeRedemptions.subscriptionId),
      ),
    )
    .returning({ ws: billingCodeRedemptions.workspaceId });
  return gone.length > 0;
}

/**
 * The code's subscription was paid (Task 34: its ₹10 add-on, the subscription authorised; Task 33's one-cycle month:
 * `paid_count` ≥ 1), whatever its status, also when it lost to another plan: the use is counted once and the code is
 * the workspace's for good. Called in applySubscription's transaction. A charge
 * without a reservation (it lapsed meanwhile) is honoured, since the customer paid; past `max_uses` that is logged.
 */
export async function usePromo(tx: Tx, workspaceId: string, subscriptionId: string, rawCode: string, now: Date): Promise<void> {
  const code = normalizeCode(rawCode);
  await lockCode(tx, code);
  const mine = await redemptionOf(tx, workspaceId);
  if (mine?.status === "used") return;
  const fields = { code, status: "used", subscriptionId, usedAt: now };
  await tx
    .insert(billingCodeRedemptions)
    .values({ workspaceId, claimedAt: now, ...fields })
    .onConflictDoUpdate({ target: billingCodeRedemptions.workspaceId, set: fields });
  const [c] = await tx
    .update(billingCodes)
    .set({ uses: sql`${billingCodes.uses} + 1` })
    .where(eq(billingCodes.code, code))
    .returning({ uses: billingCodes.uses, maxUses: billingCodes.maxUses });
  if (!mine || mine.code !== code) console.warn(`billing: workspace=${workspaceId} was charged on code ${code} without a reservation; honoured`);
  if (c && c.uses > c.maxUses) console.error(`billing: code ${code} has ${c.uses} uses, over its ${c.maxUses}; honoured (it was paid)`);
}

/** Reservations older than 35 minutes (a code's checkout can be paid for 30), oldest first: the worker settles them. */
export async function staleCodeHolds(db: Pick<Db, "select">, now: Date, limit = 50): Promise<Redemption[]> {
  return db
    .select()
    .from(billingCodeRedemptions)
    .where(and(eq(billingCodeRedemptions.status, "held"), lt(billingCodeRedemptions.claimedAt, new Date(now.getTime() - PROMO_HOLD_MINUTES * 60_000))))
    .orderBy(asc(billingCodeRedemptions.claimedAt))
    .limit(limit);
}

/**
 * Where a workspace's live plan is in a code's life (from the row and its redemption, no Razorpay call):
 * - "first": Task 34's ₹10 first month: the code was paid on this subscription and Pro hasn't been charged yet
 *   (authorised and waiting for `start_at`, or cancelled during that month). Not decided by `paid_count` alone:
 *   Razorpay may count the add-on's payment, so it may be 0 or 1. `pending`: `start_at` has passed and the first
 *   charge hasn't come yet (the usual grace runs from `start_at`);
 * - "month": a Task 33 one-cycle month, made before Task 34 (charged once, never renewed, never authenticated or
 *   cancelled by its owner). Its one charge used the code, so it was used within its only paid period;
 * - null: no code, or a Task 34 code's subscription now billed as normal Pro.
 */
export function codePhase(
  row: { razorpaySubscriptionId: string | null; paidCount: number | null; subscriptionStatus: string | null; paidThrough: Date | null },
  red: Redemption | null,
  now: Date,
): { phase: "first"; start: Date | null; pending: boolean } | { phase: "month" } | null {
  if (!red || red.status !== "used" || !row.razorpaySubscriptionId || red.subscriptionId !== row.razorpaySubscriptionId) return null;
  const paid = row.paidCount ?? 0;
  if ((row.subscriptionStatus === "authenticated" || row.subscriptionStatus === "cancelled") && paid <= 1) {
    const start = row.paidThrough;
    return { phase: "first", start, pending: row.subscriptionStatus === "authenticated" && !!start && start.getTime() <= now.getTime() };
  }
  if (paid === 1 && row.paidThrough && red.usedAt && row.paidThrough.getTime() - red.usedAt.getTime() < 45 * 86_400_000) return { phase: "month" };
  return null;
}
