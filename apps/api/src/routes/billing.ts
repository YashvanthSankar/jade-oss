import { createHash } from "node:crypto";
import { and, count, eq, isNull } from "drizzle-orm";
import type { Context } from "hono";
import { Hono } from "hono";
import { z } from "zod";
import { requireActor, type UserActor } from "../auth/middleware.js";
import type { AppDeps, AppEnv } from "../auth/types.js";
import { AUTHORISE_HOURS, DAY_MS, FOUNDER_SLOTS, FREE_LIMITS, GRACE_DAYS, kindFor, type Plan, quantityFor, TOTAL_CYCLES } from "../billing/config.js";
import { freeWriter } from "../billing/gate.js";
import {
  attachCodeSubscription,
  CODE_CHECKS_PER_HOUR,
  CODE_CHECKS_PER_HOUR_ALL,
  type CodeReason,
  claimCode,
  codePhase,
  codeVerdict,
  normalizeCode,
  PROMO_AUTHORISE_MINUTES,
  PROMO_FIRST_MONTH_DAYS,
  PROMO_UPFRONT,
  promoAddon,
  redemptionOf,
  releaseCodeHold,
} from "../billing/codes.js";
import { type PlanPrice, planPrices, testPlanPrice } from "../billing/index.js";
import { noteOf, paymentSignatureOk, plainText, RazorpayError, type RzpSubscription, webhookSignatureOk } from "../billing/razorpay.js";
import { createRateLimiter } from "../net/rateLimit.js";
import { openMemberInvites } from "../billing/seats.js";
import {
  attachFounderSubscription,
  billableSeats,
  billingRow,
  type BillingRow,
  claimFounderSlot,
  effectiveState,
  ensureBilling,
  founderSlotsTaken,
  freeUsage,
  isBilled,
  isLive,
  releaseFounderSlot,
  releaseLease,
  renewLease,
  takeLease,
  TERMINAL_STATUS,
} from "../billing/store.js";
import { refreshSubscription } from "../billing/sync.js";
import { handleEvent, JADE_APP, type RzpEvent } from "../billing/webhook.js";
import { billingFounderSlots, invites, members, users, workspaceBilling, workspaces } from "../db/schema.js";
import { conflict, forbidden, notFound } from "../ops/errors.js";
import { parseBody } from "./http.js";

/**
 * Billing (Task 27), hosted servers only (`404 not_hosted` on a self-hosted one), with Razorpay Subscriptions. Every
 * member can see the plan and state; owners choose a plan (a Razorpay subscription, opened in Razorpay Checkout on the
 * page and verified here), switch it, cancel it at the period end, resume a paused one, and see invoices. The webhook
 * is `billingWebhook` (mounted outside CSRF and session auth). Billing data is the caller's active workspace's only.
 */

/** `code` (Task 33): a discount code, for Pro only. */
const codeField = z.string().min(1).max(64).optional();
export const CheckoutBody = z.object({ plan: z.enum(["pro", "team"]), code: codeField }).strict();
/** Task 32: the server admin may also choose "test" (RAZORPAY_PLAN_TEST); for anyone else it is refused as an unknown plan. */
const AdminCheckoutBody = z.object({ plan: z.enum(["pro", "team", "test"]), code: codeField }).strict();
export const PlanBody = z.object({ plan: z.enum(["pro", "team"]) }).strict();
/** Task 33: is this discount code good for this workspace? (Pro unless `plan` says otherwise.) */
export const CodeCheckBody = z.object({ code: z.string().min(1).max(64), plan: z.enum(["pro", "team"]).optional() }).strict();

/** A discount code the checkout refused (Task 33): the reason, carried to a 409. */
class CodeRefused extends Error {
  constructor(readonly reason: CodeReason) {
    super(reason);
  }
}
const CODE_WORDS: Record<CodeReason, string> = {
  unknown: "That code isn't valid.",
  expired: "That code has expired.",
  used_up: "That code has been used up.",
  off: "That code isn't active.",
  not_eligible: "This workspace can't use that code. Codes are for Pro, once per workspace, one checkout at a time per person.",
};
export const VerifyBody = z
  .object({
    razorpay_payment_id: z.string().regex(/^pay_[A-Za-z0-9]{6,40}$/),
    razorpay_subscription_id: z.string().regex(/^sub_[A-Za-z0-9]{6,40}$/),
    razorpay_signature: z.string().regex(/^[0-9a-fA-F]{64}$/),
  })
  .strict();

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
/** "₹999", "₹499.50" (en-IN), as the web app writes amounts. */
const rupees = (p: { amountMinor: number; currency: string }) => {
  const whole = p.amountMinor % 100 === 0;
  return new Intl.NumberFormat("en-IN", { style: "currency", currency: p.currency, minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 }).format(p.amountMinor / 100);
};
const periodName = (p: { period: string; interval: number }) => {
  const unit = p.period === "monthly" ? "month" : p.period === "yearly" ? "year" : p.period === "weekly" ? "week" : p.period === "daily" ? "day" : p.period;
  return p.interval > 1 ? `${p.interval} ${unit}s` : unit;
};
const httpsUrl = (u: string | null | undefined) => (u && /^https:\/\/[^\s"<>]+$/.test(u) ? u : null);

export function billingRoutes(deps: AppDeps) {
  const { db, billing } = deps;
  const now = deps.now ?? (() => new Date());
  const app = new Hono<AppEnv>();
  const person = requireActor(deps, { userOnly: true });
  // Code checks, and checkouts with a code (Task 33), per person and for everyone together: codes can't be guessed.
  const codeLimiter = createRateLimiter({ max: CODE_CHECKS_PER_HOUR, windowMs: 3_600_000, now });
  const allCodesLimiter = createRateLimiter({ max: CODE_CHECKS_PER_HOUR_ALL, windowMs: 3_600_000, now });
  const codeRateLimited = (c: Context, a: UserActor) => {
    const wait = codeLimiter.retryAfter(`code:${a.userId}`) || allCodesLimiter.retryAfter("code:all");
    if (!wait) {
      codeLimiter.record(`code:${a.userId}`);
      allCodesLimiter.record("code:all");
      return null;
    }
    c.header("Retry-After", String(wait));
    return c.json({ error: "rate_limited", message: "Too many code attempts. Try again later." }, 429);
  };
  /** "₹10 for the first month, then ₹999/month. Cancel any time.": a code's offer (Task 34), with Pro's Razorpay price. */
  const promoWords = (pro: PlanPrice | null) =>
    `${rupees(PROMO_UPFRONT)} for the first month, then ${pro ? `${rupees(pro)}/${periodName(pro)}` : "Pro at its usual price"}. Cancel any time.`;

  const user = (a: AppEnv["Variables"]["actor"]): UserActor => {
    if (a.type !== "user") throw forbidden();
    return a;
  };
  const owner = (a: AppEnv["Variables"]["actor"]): UserActor => {
    const u = user(a);
    if (u.role !== "owner") throw forbidden("only owners manage billing");
    return u;
  };
  const isServerAdmin = async (userId: string) => (await db.select({ admin: users.isServerAdmin }).from(users).where(eq(users.id, userId)))[0]?.admin === true;
  /** The admin's ₹10 test checkout is offered (Task 32): RAZORPAY_PLAN_TEST is set and the caller is the server admin. */
  const testOffered = async (a: UserActor) => !!billing.config.testPlan && (await isServerAdmin(a.userId));
  const notHosted = (c: Context) => c.json({ error: "not_hosted" }, 404);
  const notConfigured = (c: Context) => c.json({ error: "billing_not_configured", message: "Billing isn't set up on this server yet." }, 503);
  /** A Razorpay failure, in plain words: its refusal (409 razorpay_refused) or that it couldn't be reached (502). */
  const rzpFail = (c: Context, err: unknown, what: string, a: UserActor) => {
    if (!(err instanceof RazorpayError)) throw err;
    console.error(`billing: ${what} failed workspace=${a.workspaceId} status=${err.status} code=${err.code}`);
    if (err.status >= 400 && err.status < 500) return c.json({ error: "conflict", code: "razorpay_refused", message: `Razorpay said: ${plainText(err.description)}` }, 409);
    return c.json({ error: "razorpay_error", message: "Razorpay didn't answer. Nothing changed. Try again in a moment." }, 502);
  };

  /** Everything the Billing page and the banner show, for the caller's active workspace. Razorpay ids never leave. */
  async function view(a: UserActor) {
    const t = now();
    const row = await ensureBilling(db, a.workspaceId, t);
    const [seats, prices, taken, invitesOpen, usage] = await Promise.all([
      billableSeats(db, a.workspaceId),
      planPrices(billing, t.getTime()),
      founderSlotsTaken(db),
      openMemberInvites(db, a.workspaceId),
      freeUsage(db, a.workspaceId),
    ]);
    const [viewers] = await db.select({ n: count() }).from(members).where(and(eq(members.workspaceId, a.workspaceId), eq(members.role, "viewer")));
    const [held] = await db.select().from(billingFounderSlots).where(eq(billingFounderSlots.workspaceId, a.workspaceId));
    const live = isBilled(row);
    // The admin's test plan on an exempt workspace shows as the plan it gives (Pro) while it runs; then exempt again.
    const state = live ? (row.state as "active" | "past_due") : effectiveState(row);
    const failing = row.subscriptionStatus === "pending" || row.subscriptionStatus === "halted";
    const heldHere = !!held && held.subscriptionId === row.razorpaySubscriptionId;
    // A place counts as held for this workspace only while its checkout is open (the waiting subscription), or while
    // the authorised plan it belongs to awaits its first charge.
    const holdOpen =
      !row.founderPrice &&
      held?.status === "held" &&
      !!held.subscriptionId &&
      ((held.subscriptionId === row.pendingSubscriptionId && !!row.pendingSince && t.getTime() - row.pendingSince.getTime() < AUTHORISE_HOURS * 3_600_000) || (heldHere && live));
    // A discount code: Task 34's ₹10 first month (then normal Pro), or a Task 33 one-cycle month (never renews).
    const red = live && row.razorpaySubscriptionId ? await redemptionOf(db, a.workspaceId) : null;
    const code = live ? codePhase(row, red, t) : null;
    const first = code?.phase === "first" ? code : null;
    const promoNow = code?.phase === "month";
    // A code's subscription is normal Pro, never the founder price (Task 33 ruling), even in a workspace that has it.
    const onCode = !!red && red.status === "used" && red.subscriptionId === row.razorpaySubscriptionId;
    const promoPrice = promoNow ? await testPlanPrice(billing, t.getTime()) : null;
    const writer = await freeWriter(db, a.workspaceId, row.billingOwnerId);
    const testCheckout = a.role === "owner" && (await testOffered(a));
    const [writerUser] = writer ? await db.select({ name: users.name }).from(users).where(eq(users.id, writer)) : [];
    const writerName = writerUser?.name ?? null;
    const curPrice = live && row.plan && prices ? prices[kindFor(row.plan as Plan, !onCode && (row.founderPrice || heldHere))] : null;
    // Free's limits apply only when billing is set up (otherwise nobody could upgrade).
    const limitsApply = billing.config.configured && state === "free";
    const over = { projects: usage.projects > FREE_LIMITS.projects, keys: usage.keys > FREE_LIMITS.keys, people: usage.people > FREE_LIMITS.people };
    return {
      hosted: true,
      configured: billing.config.configured,
      /** free, active, past_due or exempt. */
      state,
      /** The paid plan (pro or team) while active or past due; null on Free. */
      plan: row.plan,
      founderPrice: row.founderPrice,
      /** Free's limits and what the workspace uses now (everyone counts as a person on Free, viewers too). */
      free: { limits: FREE_LIMITS, usage, limitsApply },
      /** On Free with more than Free allows (after a paid plan ended): creating more is refused; others are read-only. */
      overFreeLimits: limitsApply && (over.projects || over.keys || over.people),
      over,
      /** This person can't make changes here (on Free, only the billing owner writes). */
      youAreReadOnly: limitsApply && writer !== a.userId,
      /** On Free, the one person who writes (the billing owner): their name, for the banner. */
      freeWriterName: limitsApply ? writerName : null,
      /** A plain notice for owners (e.g. an older plan that was charged was cancelled), or null. */
      notice: a.role === "owner" ? row.notice : null,
      /** The end of the last period Razorpay charged successfully. */
      paidThrough: live ? iso(row.paidThrough) : null,
      /** What Cancel does now: run to the paid period's end, or end now (never charged, or past due). */
      // (A code's first month is paid: a cancel stops all further charges now, and Pro stays until the month ends.)
      cancelEndsNow: live ? row.isTest || ((!first || first.pending) && !((row.paidCount ?? 0) > 0 && row.subscriptionStatus === "active" && row.state === "active")) : null,
      /** The current plan's billing period, as its Razorpay plan says. */
      period: curPrice ? { period: curPrice.period, interval: curPrice.interval } : null,
      /** Razorpay's own status of the subscription (active, pending, halted, ...). */
      subscriptionStatus: live ? row.subscriptionStatus : null,
      currentPeriodEnd: live ? iso(row.currentPeriodEnd) : null,
      cancelAtPeriodEnd: live && row.cancelAtPeriodEnd,
      pastDueSince: iso(row.pastDueSince),
      graceEndsAt: row.pastDueSince ? iso(new Date(row.pastDueSince.getTime() + GRACE_DAYS * DAY_MS)) : null,
      /** When a paid plan last ended and the workspace dropped to Free, and why (payment_failed or canceled). */
      downgradedAt: iso(row.downgradedAt),
      downgradeReason: row.downgradeReason,
      seats: { billable: seats, viewers: Number(viewers?.n ?? 0) },
      seatsBilled: live ? row.seatsBilled : null,
      /** What Razorpay charges a cycle: the plan's amount × the quantity. */
      amount: live && row.amountMinor != null && row.currency ? { minor: row.amountMinor, currency: row.currency } : null,
      /** A seat update to Razorpay is waiting to go through (the worker retries); `seatSyncError` is Razorpay's refusal. */
      seatSyncPending: live && row.plan === "team" && (row.seatSyncFailedAt !== null || row.seatsBilled !== quantityFor("team", seats)),
      seatSyncError: live ? row.seatSyncError : null,
      memberInvitesOpen: invitesOpen,
      /** Each plan's price exactly as its Razorpay plan says (per seat for Team); null when Razorpay can't be asked. */
      prices,
      /** yours: the founder price is the workspace's for life (charged at it); held: a place waits for this checkout's first charge. */
      founder: { total: FOUNDER_SLOTS, left: Math.max(0, FOUNDER_SLOTS - taken), yours: row.founderPrice, held: holdOpen },
      canManage: a.role === "owner",
      /** Razorpay's page to pay a failed charge (with this or another card); null when there is none. */
      paymentLink: live && failing ? httpsUrl(row.shortUrl) : null,
      /** A paused subscription can be resumed (a cancellation can't be undone at Razorpay). */
      canResume: !row.exempt && !!row.razorpaySubscriptionId && row.subscriptionStatus === "paused",
      /** Server admin only (Task 32): the ₹10 test checkout (plan "test") is offered. False for everyone else. */
      testCheckout,
      /** The live plan is the admin's test subscription (it gives Pro). */
      isTest: live && row.isTest,
      /** Task 33: one month of Pro on a discount code, never renewed: what it cost, and when it ends (null otherwise). */
      promo: promoNow ? { amount: promoPrice ? { minor: promoPrice.amountMinor, currency: promoPrice.currency } : null, endsAt: iso(row.currentPeriodEnd) } : null,
      /**
       * Task 34: a code's ₹10 first month: what was paid, what Pro costs from `from` (its first charge, unless
       * cancelled: then the workspace moves to Free that day). Null otherwise.
       */
      firstMonth: first
        ? {
            paid: { minor: PROMO_UPFRONT.amountMinor, currency: PROMO_UPFRONT.currency },
            then: row.amountMinor != null && row.currency ? { minor: row.amountMinor, currency: row.currency } : null,
            from: iso(first.start ?? row.currentPeriodEnd),
            cancelled: row.cancelAtPeriodEnd,
            /** start_at has passed and Pro's first charge hasn't come yet (the grace runs from start_at). */
            pending: first.pending,
          }
        : null,
    };
  }

  app.get("/pricing", async (c) => {
    // Public (the landing's pricing section): the plans' prices as Razorpay has them, and the founder places left.
    if (!billing.config.hosted) return notHosted(c);
    const taken = await founderSlotsTaken(db);
    c.header("Cache-Control", "public, max-age=60");
    return c.json({ total: FOUNDER_SLOTS, left: Math.max(0, FOUNDER_SLOTS - taken), configured: billing.config.configured, prices: await planPrices(billing, now().getTime()) });
  });

  app.get("/", person, async (c) => {
    const a = user(c.var.actor);
    if (!billing.config.hosted) return c.json({ hosted: false });
    c.header("Cache-Control", "no-store");
    return c.json(await view(a));
  });

  const tooManyForPro = () => conflict("too_many_seats", "Pro is for one person. Remove the others and withdraw open invites first, or choose Team.");
  /** Pro is one person: nobody else in the workspace (viewers neither) and no open invites. */
  const proFits = async (workspaceId: string) => (await freeUsage(db, workspaceId)).people <= 1 && (await openInvites(workspaceId)) === 0;
  const openInvites = async (workspaceId: string) => {
    const [r] = await db.select({ n: count() }).from(invites).where(and(eq(invites.workspaceId, workspaceId), isNull(invites.acceptedAt), isNull(invites.revokedAt)));
    return Number(r?.n ?? 0);
  };

  /**
   * Owner: is this discount code good here (Task 33)? `{ ok: true, label }` with the offer in plain words, or
   * `{ ok: false, reason }`: unknown, expired, used_up, off or not_eligible. Rate-limited per person.
   */
  app.post("/code/check", person, async (c) => {
    const a = owner(c.var.actor);
    if (!billing.config.hosted) return notHosted(c);
    if (!billing.config.configured || !billing.config.plans) return notConfigured(c);
    const body = await parseBody(c, CodeCheckBody);
    const limited = codeRateLimited(c, a);
    if (limited) return limited;
    const t = now();
    const row = await ensureBilling(db, a.workspaceId, t);
    const v = await codeVerdict(db, { workspaceId: a.workspaceId, userId: a.userId, raw: body.code, plan: body.plan ?? "pro", blocked: row.exempt || isLive(row), now: t, available: true });
    if (!v.ok) return c.json({ ok: false, reason: v.reason, message: CODE_WORDS[v.reason] });
    const label = promoWords((await planPrices(billing, t.getTime()))?.pro ?? null);
    return c.json({ ok: true, code: v.code, label });
  });

  /**
   * Owner: start a paid plan. Creates a Razorpay subscription (Team's quantity is the seat count, at least 2; the
   * founder plan while fewer than 10 places are taken, one held for this checkout under a server-wide lock, or always for
   * a workspace that has it); the first charge is when the customer authorises. The page opens Razorpay Checkout with
   * `subscriptionId` and `keyId`, then posts the result to /verify; `shortUrl` is Razorpay's hosted page, the fallback.
   * Never two subscriptions: it runs under the workspace's billing lease (a second checkout at the same moment gets 409
   * billing_busy), a checkout still waiting (same plan and seats, under 23 hours) is reused, and before a new one is
   * made every older subscription of the workspace that isn't over at Razorpay (an abandoned checkout, a halted plan
   * left from before) is cancelled there; if one can't be cancelled, nothing new is made.
   */
  app.post("/checkout", person, async (c) => {
    const a = owner(c.var.actor);
    if (!billing.config.hosted) return notHosted(c);
    const rzp = billing.razorpay;
    if (!billing.config.configured || !rzp || !billing.config.plans) return notConfigured(c);
    const plans = billing.config.plans;
    // "test" is accepted only from the server admin with RAZORPAY_PLAN_TEST set; otherwise the same refusal as any unknown plan.
    const body: z.ZodType<z.infer<typeof AdminCheckoutBody>> = (await testOffered(a)) ? AdminCheckoutBody : CheckoutBody;
    const { plan: chosen, code: rawCode } = await parseBody(c, body);
    // The admin's test checkout is a Pro checkout on the test plan: quantity 1, never a founder place.
    const test = chosen === "test";
    const plan: Plan = chosen === "test" ? "pro" : chosen;
    // A discount code (Task 34): normal Pro (never the founder plan) starting in 30 days, with ₹10 charged up front.
    const promo = !test && rawCode !== undefined;
    if (test && rawCode !== undefined) return codeRefusal(c, "not_eligible");
    const planIdFor = (founder: boolean) => (test ? billing.config.testPlan! : plans[kindFor(plan, founder && !promo)]);
    const t = now();
    const first = await ensureBilling(db, a.workspaceId, t);
    if (promo) {
      const limited = codeRateLimited(c, a);
      if (limited) return limited;
      // Checked before anything is cancelled or made; checked again under the code's lock when a use is reserved.
      const v = await codeVerdict(db, { workspaceId: a.workspaceId, userId: a.userId, raw: rawCode, plan, blocked: isLive(first), now: t, available: true });
      if (!v.ok) return codeRefusal(c, v.reason);
    }
    const token = await takeLease(db, a.workspaceId, t);
    if (!token) throw conflict("billing_busy", "a checkout is already starting for this workspace: try again in a moment");
    try {
      let row = (await billingRow(db, a.workspaceId))!;
      // Exempt workspaces don't pay, except for the server admin's ₹10 test (Task 32).
      if (row.exempt && !test) throw conflict("exempt", "this workspace doesn't pay on this server");
      if (isLive(row)) throw conflict("already_subscribed", "this workspace already has a plan: switch it or manage it instead");
      const seats = await billableSeats(db, a.workspaceId);
      // An exempt workspace has no limits, so the admin's test there doesn't need Pro's one person.
      if (plan === "pro" && !(test && row.exempt) && !(await proFits(a.workspaceId))) throw tooManyForPro();
      const quantity = quantityFor(plan, seats);
      const [ws] = await db.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, a.workspaceId));
      const [me] = await db.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, a.userId));
      const reply = (subId: string, shortUrl: string | null | undefined, founder: boolean) =>
        c.json({ subscriptionId: subId, keyId: billing.config.keyId, shortUrl: httpsUrl(shortUrl), founder, name: ws?.name ?? "Jade", prefill: { name: me?.name ?? "", email: me?.email ?? "" }, ...(promo ? { code: true } : {}) });
      const myCode = promo ? await redemptionOf(db, a.workspaceId) : null;

      // Older subscriptions of this workspace that aren't over at Razorpay: a waiting checkout to reuse, or ones to cancel.
      const older = [...new Set([row.pendingSubscriptionId, row.razorpaySubscriptionId].filter((x): x is string => !!x))];
      const held = await heldSlot(a.workspaceId);
      for (const id of older) {
        let old: RzpSubscription;
        try {
          old = await rzp.fetchSubscription(id);
        } catch (err) {
          if (err instanceof RazorpayError && err.status >= 400 && err.status < 500) continue; // unknown to Razorpay: nothing to cancel
          throw err;
        }
        if (TERMINAL_STATUS.has(old.status)) continue;
        if (old.status !== "created") {
          // It went ahead (authorised or charged) meanwhile: take it; if the workspace now has a plan, stop here.
          await refreshSubscription(db, billing, a.workspaceId, old.id, t);
          row = (await billingRow(db, a.workspaceId))!;
          if (isLive(row)) throw conflict("already_subscribed", "this workspace already has a plan: switch it or manage it instead");
        }
        const reusable =
          old.status === "created" &&
          id === row.pendingSubscriptionId &&
          row.pendingSince &&
          // (A code's checkout can be paid for 30 minutes: reused for 25.)
          t.getTime() - row.pendingSince.getTime() < (promo ? (PROMO_AUTHORISE_MINUTES - 5) * 60_000 : (AUTHORISE_HOURS - 1) * 3_600_000) &&
          old.plan_id === planIdFor(row.founderPrice || (!!held && held.subscriptionId === id)) &&
          (old.quantity ?? 1) === quantity &&
          // A code's waiting checkout is reused only for the same code (and a plain one only without a code).
          (noteOf(old, "code") ?? null) === (promo ? normalizeCode(rawCode) : null) &&
          (!promo || (myCode?.status === "held" && myCode.subscriptionId === id));
        if (reusable) return reply(old.id, old.short_url, !test && !promo && old.plan_id !== plans[plan]);
        // Not reusable and not over: cancel it now, so it can never be charged next to the new one.
        await rzp.cancelSubscription(old.id, false);
        if (held?.status === "held" && held.subscriptionId === old.id) await db.update(billingFounderSlots).set({ subscriptionId: null }).where(eq(billingFounderSlots.slot, held.slot));
        // Its code reservation goes back (a new one is taken below if this checkout has a code).
        await releaseCodeHold(db, a.workspaceId, old.id);
      }

      // A code's checkout never claims or uses a founder place (Task 33 ruling): after its ₹10 month it is normal Pro.
      let founder = !test && !promo && row.founderPrice;
      let claimed = false;
      if (!founder && !test && !promo) ({ founder, claimed } = await claimFounderSlot(db, a.workspaceId, t));
      try {
        if (promo) {
          // Re-checked under the code's lock, and a use reserved for this checkout (counted when the ₹10 is paid).
          const v = await claimCode(db, { workspaceId: a.workspaceId, userId: a.userId, raw: rawCode, plan, now: t, available: true });
          if (!v.ok) throw new CodeRefused(v.reason);
        }
        const nowSec = Math.floor(t.getTime() / 1000);
        // A founder subscription can be authorised only while its place is held: never past the hold's 24 hours.
        const hold = founder && !row.founderPrice ? await heldSlot(a.workspaceId) : null;
        const holdEnds = hold ? Math.floor(hold.claimedAt.getTime() / 1000) + AUTHORISE_HOURS * 3600 : Infinity;
        // Still our lease? (One that ran out may have passed to another checkout: then it makes the subscription.)
        if (!(await renewLease(db, a.workspaceId, token, now()))) throw conflict("billing_busy", "a checkout is already starting for this workspace: try again in a moment");
        const code = promo ? normalizeCode(rawCode) : null;
        const sub = await rzp.createSubscription({
          planId: planIdFor(founder),
          quantity,
          totalCount: TOTAL_CYCLES,
          // Without a code the first charge is when the customer authorises. With one (Task 34), the plan's first
          // charge is in 30 days, and the ₹10 add-on is charged with the authorisation (the mandate is for Pro's price).
          startAt: code ? nowSec + PROMO_FIRST_MONTH_DAYS * 86_400 : null,
          ...(code ? { addons: [promoAddon(code)] } : {}),
          expireBy: promo ? nowSec + PROMO_AUTHORISE_MINUTES * 60 : Math.min(nowSec + AUTHORISE_HOURS * 3600, holdEnds),
          notes: { app: JADE_APP, workspace_id: a.workspaceId, plan: chosen, ...(code ? { code } : {}) },
        });
        // Recorded only under our lease. If it was lost meanwhile, this subscription is cancelled at once (it is still
        // "created", so it can't have been charged) and the checkout answers 409.
        const kept = await db
          .update(workspaceBilling)
          .set({ pendingSubscriptionId: sub.id, pendingPlan: plan, pendingSince: t, updatedAt: t, ...(row.billingOwnerId ? {} : { billingOwnerId: a.userId }) })
          .where(and(eq(workspaceBilling.workspaceId, a.workspaceId), eq(workspaceBilling.billingLockToken, token)))
          .returning({ id: workspaceBilling.workspaceId });
        if (!kept.length) {
          await rzp.cancelSubscription(sub.id, false).catch(() => console.error(`billing: couldn't cancel a checkout's subscription after losing the lease workspace=${a.workspaceId}`));
          throw conflict("billing_busy", "a checkout is already starting for this workspace: try again in a moment");
        }
        if (founder && !row.founderPrice) await attachFounderSubscription(db, a.workspaceId, sub.id);
        if (promo) await attachCodeSubscription(db, a.workspaceId, sub.id);
        return reply(sub.id, sub.short_url, founder);
      } catch (err) {
        if (claimed) await releaseFounderSlot(db, a.workspaceId, null).catch(() => {});
        if (promo) await releaseCodeHold(db, a.workspaceId, null).catch(() => {});
        throw err;
      }
    } catch (err) {
      if (err instanceof CodeRefused) return codeRefusal(c, err.reason);
      if (err instanceof RazorpayError) return rzpFail(c, err, "checkout", a);
      throw err;
    } finally {
      await releaseLease(db, a.workspaceId, token).catch(() => {});
    }
  });

  /** A checkout's discount code refused (Task 33): 409 `discount_code` with the reason and plain words. */
  function codeRefusal(c: Context, reason: CodeReason) {
    return c.json({ error: "conflict", code: "discount_code", reason, message: CODE_WORDS[reason] }, 409);
  }

  async function heldSlot(workspaceId: string) {
    const [h] = await db.select().from(billingFounderSlots).where(eq(billingFounderSlots.workspaceId, workspaceId));
    return h ?? null;
  }

  /**
   * After Razorpay Checkout: its handler's three values. The signature (HMAC-SHA256 of payment_id|subscription_id with
   * the key secret) is checked in constant time; then the subscription is fetched from Razorpay, which is what counts.
   */
  app.post("/verify", person, async (c) => {
    const a = owner(c.var.actor);
    if (!billing.config.hosted) return notHosted(c);
    if (!billing.config.configured || !billing.razorpay || !billing.config.keySecret) return notConfigured(c);
    const body = await parseBody(c, VerifyBody);
    const row = await ensureBilling(db, a.workspaceId, now());
    const subId = body.razorpay_subscription_id;
    if (subId !== row.pendingSubscriptionId && subId !== row.razorpaySubscriptionId) throw notFound("subscription");
    if (!paymentSignatureOk(body.razorpay_payment_id, subId, body.razorpay_signature.toLowerCase(), billing.config.keySecret)) {
      return c.json({ error: "bad_signature" }, 400);
    }
    try {
      await refreshSubscription(db, billing, a.workspaceId, subId, now());
    } catch (err) {
      return rzpFail(c, err, "verify", a);
    }
    // The owner who paid is the workspace's billing owner (on Free later, the one who may write).
    await db.update(workspaceBilling).set({ billingOwnerId: a.userId }).where(eq(workspaceBilling.workspaceId, a.workspaceId));
    return c.json(await view(a));
  });

  /** Owner: switch a live plan between Pro and Team now (Razorpay prorates), keeping the founder price if it has it. */
  app.post("/plan", person, async (c) => {
    const a = owner(c.var.actor);
    if (!billing.config.hosted) return notHosted(c);
    if (!billing.config.configured || !billing.razorpay || !billing.config.plans) return notConfigured(c);
    const { plan } = await parseBody(c, PlanBody);
    const t = now();
    const row = await ensureBilling(db, a.workspaceId, t);
    if (row.exempt || !isLive(row)) throw conflict("no_subscription", "choose a plan first");
    // The admin's ₹10 test isn't switched: cancel it, then choose a plan.
    if (row.isTest) throw conflict("test_plan", "this is the ₹10 test payment: cancel it, then choose a plan");
    // A discount code's month isn't switched: a Task 33 month ends by itself, then choose a plan; a Task 34 first
    // month becomes normal Pro at its end (switch after that).
    const code = codePhase(row, await redemptionOf(db, a.workspaceId), t);
    if (code?.phase === "month") throw conflict("promo_month", "a discount code's month can't be switched: it ends by itself, then choose a plan");
    // (Past start_at plus the grace a code's plan is Free by the sweep; never blocked beyond that.)
    if (code?.phase === "first" && !(code.start && code.start.getTime() + GRACE_DAYS * DAY_MS <= t.getTime())) {
      throw conflict("promo_month", "a discount code's first month can't be switched: it becomes Pro at its end, then you can switch");
    }
    if (row.plan === plan) return c.json(await view(a));
    const seats = await billableSeats(db, a.workspaceId);
    if (plan === "pro" && !(await proFits(a.workspaceId))) throw tooManyForPro();
    try {
      // Before its first charge a founder subscription only holds its place: the switch keeps the founder price, and
      // the place is used at the first charge (or given back if the plan ends first).
      const held = await heldSlot(a.workspaceId);
      const founder = row.founderPrice || (!!held && held.subscriptionId === row.razorpaySubscriptionId);
      const sub = await billing.razorpay.updateSubscription(row.razorpaySubscriptionId!, {
        planId: billing.config.plans[kindFor(plan, founder)],
        quantity: quantityFor(plan, seats),
      });
      await refreshSubscription(db, billing, a.workspaceId, sub.id, t);
    } catch (err) {
      return rzpFail(c, err, "plan switch", a);
    }
    return c.json(await view(a));
  });

  /**
   * Owner: cancel. A plan that is paid up runs to the end of the period it paid for (paid_through), then the workspace
   * drops to Free (nothing is deleted); one never charged yet, or one past due (its last charge failed), ends now.
   */
  app.post("/cancel", person, async (c) => {
    const a = owner(c.var.actor);
    if (!billing.config.hosted) return notHosted(c);
    if (!billing.config.configured || !billing.razorpay) return notConfigured(c);
    const t = now();
    let row = await ensureBilling(db, a.workspaceId, t);
    if (!isBilled(row)) throw conflict("no_subscription", "there is no plan to cancel");
    if (row.cancelAtPeriodEnd) return c.json(await view(a));
    // Past due: a retry may have gone through just now (its webhook not here yet). Ask Razorpay first.
    if (row.state === "past_due") {
      try {
        await refreshSubscription(db, billing, a.workspaceId, row.razorpaySubscriptionId!, t);
      } catch (err) {
        return rzpFail(c, err, "cancel", a);
      }
      row = (await billingRow(db, a.workspaceId))!;
      if (!isBilled(row)) return c.json(await view(a));
    }
    try {
      // Only a plan that is paid up runs to its period end; one past due (or never charged) ends now.
      // The admin's ₹10 test ends now (Task 32).
      const atCycleEnd = !row.isTest && (row.paidCount ?? 0) > 0 && row.subscriptionStatus === "active" && row.state === "active";
      const sub = await billing.razorpay.cancelSubscription(row.razorpaySubscriptionId!, atCycleEnd);
      if (atCycleEnd) await db.update(workspaceBilling).set({ cancelAtPeriodEnd: true, updatedAt: t }).where(eq(workspaceBilling.workspaceId, a.workspaceId));
      await refreshSubscription(db, billing, a.workspaceId, sub.id, t);
    } catch (err) {
      return rzpFail(c, err, "cancel", a);
    }
    return c.json(await view(a));
  });

  /** Owner: dismiss the billing notice (it also goes by itself after 30 days; the admin's refund list keeps its own mark). */
  app.post("/notice/dismiss", person, async (c) => {
    const a = owner(c.var.actor);
    if (!billing.config.hosted) return notHosted(c);
    await db.update(workspaceBilling).set({ notice: null, noticeAt: null }).where(eq(workspaceBilling.workspaceId, a.workspaceId));
    return c.json(await view(a));
  });

  /** Owner: resume a paused subscription. A cancellation can't be undone at Razorpay: choose a plan again once it ends. */
  app.post("/resume", person, async (c) => {
    const a = owner(c.var.actor);
    if (!billing.config.hosted) return notHosted(c);
    if (!billing.config.configured || !billing.razorpay) return notConfigured(c);
    const t = now();
    const row = await ensureBilling(db, a.workspaceId, t);
    if (row.razorpaySubscriptionId && row.subscriptionStatus === "paused") {
      try {
        const sub = await billing.razorpay.resumeSubscription(row.razorpaySubscriptionId);
        await refreshSubscription(db, billing, a.workspaceId, sub.id, t);
      } catch (err) {
        return rzpFail(c, err, "resume", a);
      }
      return c.json(await view(a));
    }
    if (row.cancelAtPeriodEnd && isLive(row)) {
      const until = row.currentPeriodEnd ? row.currentPeriodEnd.toISOString().slice(0, 10) : "the end of the period";
      throw conflict("cannot_resume", `Razorpay can't undo a cancellation. Jade stays editable until ${until}; choose a plan again after that.`);
    }
    throw conflict("nothing_to_resume", "there is no paused plan");
  });

  /** Owner: the subscription's invoices, newest first, each with Razorpay's own page for it. */
  app.get("/invoices", person, async (c) => {
    const a = owner(c.var.actor);
    if (!billing.config.hosted) return notHosted(c);
    if (!billing.config.configured || !billing.razorpay) return notConfigured(c);
    const row: BillingRow | null = await billingRow(db, a.workspaceId);
    if (!row?.razorpaySubscriptionId) return c.json({ invoices: [] });
    try {
      const list = await billing.razorpay.listInvoices(row.razorpaySubscriptionId);
      c.header("Cache-Control", "no-store");
      return c.json({
        invoices: list
          .map((i) => ({
            id: i.id,
            status: i.status,
            amountMinor: i.amount,
            amountPaidMinor: i.amount_paid ?? null,
            currency: i.currency,
            date: i.date ? new Date(i.date * 1000).toISOString() : null,
            paidAt: i.paid_at ? new Date(i.paid_at * 1000).toISOString() : null,
            periodStart: i.billing_start ? new Date(i.billing_start * 1000).toISOString() : null,
            periodEnd: i.billing_end ? new Date(i.billing_end * 1000).toISOString() : null,
            url: httpsUrl(i.short_url),
          }))
          .sort((x, y) => (y.date ?? "").localeCompare(x.date ?? "")),
      });
    } catch (err) {
      return rzpFail(c, err, "invoices", a);
    }
  });

  return app;
}

/** Event ids are Razorpay's (`evt_…`); a missing one is replaced by the body's hash, so a replay is still caught. */
const eventIdOf = (header: string | undefined, raw: Buffer) =>
  header && /^[A-Za-z0-9_-]{1,64}$/.test(header) ? header : `sha256:${createHash("sha256").update(raw).digest("hex")}`;

/**
 * POST /v1/billing/webhook: Razorpay's events. No session, no CSRF Origin check (Razorpay sends none) and no rate
 * limit (its retries must get through); X-Razorpay-Signature over the raw body is the only way in. 400 only for a bad
 * signature; 500 only when Razorpay can't be reached to re-fetch one of Jade's own subscriptions (Razorpay retries);
 * 200 for everything else, including every event of the other app that shares the Razorpay account.
 */
export function billingWebhook(deps: AppDeps) {
  const { db, billing } = deps;
  const now = deps.now ?? (() => new Date());
  return async (c: Context) => {
    if (!billing.config.hosted) return c.json({ error: "not_hosted" }, 404);
    if (!billing.config.configured || !billing.razorpay || !billing.config.webhookSecret) return c.json({ error: "billing_not_configured" }, 503);
    const raw = Buffer.from(await c.req.arrayBuffer());
    if (!webhookSignatureOk(raw, c.req.header("x-razorpay-signature"), billing.config.webhookSecret)) return c.json({ error: "bad_signature" }, 400);
    let body: RzpEvent;
    try {
      body = JSON.parse(raw.toString("utf8")) as RzpEvent;
    } catch {
      // Signed, but not JSON Jade understands: never a 4xx (the account's other app shares this webhook).
      return c.json({ received: true, result: "ignored" });
    }
    const id = eventIdOf(c.req.header("x-razorpay-event-id"), raw);
    try {
      const result = await handleEvent(db, billing, id, body, now());
      return c.json({ received: true, result });
    } catch (err) {
      const code = (err as { code?: unknown } | null)?.code;
      console.error(`billing: webhook not handled yet code=${typeof code === "string" ? code : "-"}; Razorpay retries`);
      return c.json({ error: "retry_later" }, 500);
    }
  };
}

