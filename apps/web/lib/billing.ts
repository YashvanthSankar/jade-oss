import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { ApiError, api } from "./api";

/**
 * Billing (Task 27, hosted Jade): the workspace's plan as GET /v1/billing gives it, a small store the banner and the
 * Billing page share, and the plain words both use. Amounts are always the Razorpay plans' own (never hard-coded),
 * formatted for India (₹, en-IN grouping).
 */

export interface PlanPrice {
  amountMinor: number;
  currency: string;
  period: string;
  interval: number;
}
export type PlanKey = "pro" | "team" | "founderPro" | "founderTeam";
export interface BillingView {
  hosted: true;
  configured: boolean;
  state: "free" | "active" | "past_due" | "exempt";
  plan: "pro" | "team" | null;
  founderPrice: boolean;
  free: { limits: { projects: number; keys: number; people: number; historyDays: number }; usage: { projects: number; keys: number; people: number }; limitsApply: boolean };
  overFreeLimits: boolean;
  over: { projects: boolean; keys: boolean; people: boolean };
  youAreReadOnly: boolean;
  subscriptionStatus: string | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  pastDueSince: string | null;
  graceEndsAt: string | null;
  downgradedAt: string | null;
  downgradeReason: "payment_failed" | "canceled" | null;
  seats: { billable: number; viewers: number };
  seatsBilled: number | null;
  amount: { minor: number; currency: string } | null;
  seatSyncPending: boolean;
  seatSyncError: string | null;
  memberInvitesOpen: number;
  prices: Record<PlanKey, PlanPrice> | null;
  /** yours: charged at the founder price (for life); held: a place waits for this checkout's first charge. */
  founder: { total: number; left: number; yours: boolean; held: boolean };
  canManage: boolean;
  paymentLink: string | null;
  canResume: boolean;
  /** A plain notice for owners (e.g. an older plan that was charged was cancelled). */
  notice: string | null;
  /** The end of the last period Razorpay charged successfully. */
  paidThrough: string | null;
  /** Cancel now would end the plan at once (never charged, or past due), rather than at the paid period's end. */
  cancelEndsNow: boolean | null;
  /** The current plan's period, as its Razorpay plan says. */
  period: { period: string; interval: number } | null;
  /** On Free, the one person who writes (the billing owner). */
  freeWriterName: string | null;
  /** Server admin only (Task 32): the ₹10 test checkout (plan "test") is offered here. */
  testCheckout: boolean;
  /** The live plan is the admin's test subscription (it gives Pro). */
  isTest: boolean;
  /** Task 33: one month of Pro on a discount code, never renewed: what it cost and when it ends. Null otherwise. */
  promo: { amount: { minor: number; currency: string } | null; endsAt: string | null } | null;
  /**
   * Task 34: a discount code's ₹10 first month, then normal Pro: what was paid, what Pro costs from `from` (its first
   * charge), and whether it was cancelled (then the workspace moves to Free on `from`). Null otherwise.
   */
  firstMonth?: { paid: { minor: number; currency: string }; then: { minor: number; currency: string } | null; from: string | null; cancelled: boolean; pending?: boolean } | null;
}
export type CodeReason = "unknown" | "expired" | "used_up" | "off" | "not_eligible";
export type CodeCheck = { ok: true; code: string; label: string } | { ok: false; reason: CodeReason; message: string };
export type Billing = BillingView | { hosted: false };

export interface CheckoutStart {
  subscriptionId: string;
  keyId: string;
  shortUrl: string | null;
  founder: boolean;
  name: string;
  prefill: { name: string; email: string };
}
export interface Invoice {
  id: string;
  status: string;
  amountMinor: number;
  amountPaidMinor: number | null;
  currency: string;
  date: string | null;
  paidAt: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  url: string | null;
}
export interface Pricing {
  total: number;
  left: number;
  configured: boolean;
  prices: Record<PlanKey, PlanPrice> | null;
}

export const getBilling = () => api.get<Billing>("/billing");
export const startCheckout = (plan: "pro" | "team" | "test", code?: string) => api.post<CheckoutStart>("/billing/checkout", code ? { plan, code } : { plan });
export const checkCode = (code: string) => api.post<CodeCheck>("/billing/code/check", { code });
export const verifyCheckout = (r: { razorpay_payment_id: string; razorpay_subscription_id: string; razorpay_signature: string }) => api.post<BillingView>("/billing/verify", r);
export const switchPlan = (plan: "pro" | "team") => api.post<BillingView>("/billing/plan", { plan });
export const cancelPlan = () => api.post<BillingView>("/billing/cancel");
export const dismissNotice = () => api.post<BillingView>("/billing/notice/dismiss");
export const resumePlan = () => api.post<BillingView>("/billing/resume");
export const listInvoices = () => api.get<{ invoices: Invoice[] }>("/billing/invoices");
export const getPricing = () => api.get<Pricing>("/billing/pricing");

export const billingStore = createStore<{ billing: Billing | null; set(b: Billing | null): void }>()((set) => ({
  billing: null,
  set: (billing) => set({ billing }),
}));
export const useBilling = () => useStore(billingStore, (s) => s.billing);
export async function refreshBilling(): Promise<Billing | null> {
  const b = await getBilling().catch(() => null);
  billingStore.getState().set(b);
  return b;
}

/* ---------- plain words ---------- */

/** "₹999", "₹2,397", "₹499.50": Indian grouping, no decimals when there are none. */
export function money(minor: number, currency: string): string {
  const whole = minor % 100 === 0;
  return new Intl.NumberFormat("en-IN", { style: "currency", currency, minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 }).format(minor / 100);
}
/** "month", "3 months", "year": a Razorpay plan's period in words. */
export function periodWord(p: { period: string; interval: number }): string {
  const unit = p.period === "monthly" ? "month" : p.period === "yearly" ? "year" : p.period === "weekly" ? "week" : p.period === "daily" ? "day" : p.period;
  return p.interval > 1 ? `${p.interval} ${unit}s` : unit;
}
/** "₹799/month", or whatever period the plan has. */
export function perPeriod(p: PlanPrice): string {
  return `${money(p.amountMinor, p.currency)}/${periodWord(p)}`;
}
/** "₹799 a seat/month" (Team) or "₹999/month" (Pro). */
export function priceWords(p: PlanPrice, perSeat: boolean): string {
  return `${money(p.amountMinor, p.currency)}${perSeat ? " a seat" : ""}/${periodWord(p)}`;
}
/** "4 Feb". */
export const shortDay = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" });

export const PLAN_NAME = { pro: "Pro", team: "Team" } as const;

/** The one line saying where the workspace stands, e.g. "Team · 3 seats · ₹2,397/month · renews 4 Feb". */
export function planLine(b: BillingView): string {
  if (b.state === "exempt") return "Exempt: no plan needed on this server";
  if (b.state === "free") {
    const l = b.free.limits;
    return `Free · ${l.people} person · ${l.projects} projects · ${l.keys} agent keys`;
  }
  // A code's first month is over and Pro's first charge hasn't come yet (Task 34): not a failed payment.
  if (b.firstMonth?.pending) return `${b.plan ? PLAN_NAME[b.plan] : "Pro"} · first ${b.firstMonth.then ? money(b.firstMonth.then.minor, b.firstMonth.then.currency) : "Pro"} charge pending`;
  if (b.state === "past_due") return b.graceEndsAt ? `Payment failed: pay by ${shortDay(b.graceEndsAt)} to keep your plan` : "Payment failed";
  const parts: string[] = [b.plan ? PLAN_NAME[b.plan] : "Paid"];
  // A discount code's month: "Pro · ₹10 code · ends 9 Feb" (never renewed).
  if (b.promo) {
    parts.push(b.promo.amount ? `${money(b.promo.amount.minor, b.promo.amount.currency)} code` : "code");
    if (b.promo.endsAt) parts.push(`ends ${shortDay(b.promo.endsAt)}`);
    return parts.join(" · ");
  }
  // A code's first month (Task 34): "Pro · ₹10 first month · then ₹999/month from 9 Jan".
  const fm = b.firstMonth;
  if (fm) {
    parts.push(`${money(fm.paid.minor, fm.paid.currency)} first month`);
    if (fm.cancelled) {
      if (fm.from) parts.push(`ends ${shortDay(fm.from)}`);
    } else if (fm.then) parts.push(`then ${money(fm.then.minor, fm.then.currency)}${b.period ? `/${periodWord(b.period)}` : ""}${fm.from ? ` from ${shortDay(fm.from)}` : ""}`);
    else if (fm.from) parts.push(`then Pro from ${shortDay(fm.from)}`);
    return parts.join(" · ");
  }
  if (b.isTest) parts.push("₹10 test");
  if (b.plan === "team" && b.seatsBilled) parts.push(`${b.seatsBilled} ${b.seatsBilled === 1 ? "seat" : "seats"}`);
  if (b.amount) parts.push(`${money(b.amount.minor, b.amount.currency)}${b.period ? `/${periodWord(b.period)}` : ""}`);
  if (b.currentPeriodEnd) parts.push(`${b.cancelAtPeriodEnd ? "ends" : "renews"} ${shortDay(b.currentPeriodEnd)}`);
  return parts.join(" · ");
}

/** People on Free, e.g. "1 of 1 person", "3 people (Free has 1)". */
export const peopleLine = (used: number, max: number) => (used <= max ? `${used} of ${max} ${max === 1 ? "person" : "people"}` : `${used} people (Free has ${max})`);

/** What Free uses, e.g. "4 of 3 projects". */
export const usageLine = (used: number, max: number, noun: string) => `${used} of ${max} ${noun}`;

export interface Banner {
  text: string;
  /** The link's words (it goes to Settings → Billing, or Razorpay's page to pay). */
  action: string | null;
  href: string | null;
}

/**
 * The quiet line at the top of the app. Anyone read-only (on Free there is one writer, the billing owner; other owners
 * too are read-only): that line. Owners otherwise: only when a payment failed, or when the workspace is on Free with
 * more than Free allows (after a paid plan ended). Never otherwise.
 */
export function bannerFor(b: Billing | null, role: string | null): Banner | null {
  if (!b || !b.hosted || b.state === "exempt") return null;
  // Anyone who can't write here (other owners too): Free has one writer.
  if (b.youAreReadOnly) return { text: `Read-only: Free has one writer${b.freeWriterName ? `, ${b.freeWriterName}` : ""}.`, action: null, href: null };
  if (role === "owner") {
    if (b.state === "past_due" && b.firstMonth?.pending) {
      return { text: `Pro's first charge hasn't gone through yet. Pro stays until ${b.graceEndsAt ? shortDay(b.graceEndsAt) : "the grace period ends"}.`, action: "Billing", href: "/settings/billing" };
    }
    if (b.state === "past_due") {
      const by = b.graceEndsAt ? ` by ${shortDay(b.graceEndsAt)}` : "";
      return { text: `Payment failed. Pay${by} to keep your plan.`, action: b.paymentLink ? "Pay now" : "Billing", href: b.paymentLink ?? "/settings/billing" };
    }
    if (b.state === "free" && b.overFreeLimits) {
      // Only the writer gets here (anyone else is read-only above): it is you.
      return { text: "Free has one writer: you. Upgrade to let everyone edit.", action: "Upgrade", href: "/settings/billing" };
    }
  }
  return null;
}

/** A Free limit was reached (402 plan_limit): the place that shows the words also offers Upgrade. */
export const isPlanLimit = (e: unknown) => e instanceof ApiError && e.status === 402 && e.code === "plan_limit";

/** What a refused write says (402): Free's limit in its own words, or that this person is read-only. Null for other errors. */
export function billingErrorText(e: unknown): string | null {
  if (!(e instanceof ApiError) || e.status !== 402) return null;
  const body = e.body as { message?: unknown } | null;
  if (e.code === "plan_limit" && typeof body?.message === "string") return body.message;
  return "Read-only: this workspace is on Free, where only one person can make changes.";
}
