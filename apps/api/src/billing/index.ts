import { type BillingConfig, billingConfig, PLAN_KINDS, type PlanKind } from "./config.js";
import { type RazorpayApi, realRazorpay, type RzpPlan } from "./razorpay.js";

/**
 * What the API and the worker know about billing (Task 27): the configuration from the environment and a Razorpay
 * client (null when billing isn't set up; tests inject a fake).
 */
export interface Billing {
  config: BillingConfig;
  razorpay: RazorpayApi | null;
  /** The plans as Razorpay has them, cached for an hour (see planPrices). */
  priceCache?: { at: number; value: PlanPrices; test?: PlanPrice | null };
}

/** One plan's price per seat (Pro: per workspace) and cycle, exactly as Razorpay's plan says. */
export interface PlanPrice {
  amountMinor: number;
  currency: string;
  period: string;
  interval: number;
}
export type PlanPrices = Record<PlanKind, PlanPrice>;

export function billingFor(env: Parameters<typeof billingConfig>[0], razorpay?: RazorpayApi | null): Billing {
  const config = billingConfig(env);
  return { config, razorpay: razorpay !== undefined ? (config.configured ? razorpay : null) : realRazorpay(config) };
}

/**
 * Each plan's price, from Razorpay (asked once an hour), so no number shown is one Razorpay doesn't charge. Null when
 * billing isn't set up or Razorpay can't be reached and nothing is cached: the page then shows no amounts.
 */
export async function planPrices(b: Billing, nowMs = Date.now()): Promise<PlanPrices | null> {
  if (!b.razorpay || !b.config.plans) return null;
  if (b.priceCache && nowMs - b.priceCache.at < 3_600_000) return b.priceCache.value;
  try {
    const ids = b.config.plans;
    const got = await Promise.all(PLAN_KINDS.map((k) => b.razorpay!.fetchPlan(ids[k])));
    const price = (p: RzpPlan): PlanPrice => ({ amountMinor: p.item.amount, currency: p.item.currency, period: p.period, interval: p.interval });
    const value = {} as PlanPrices;
    PLAN_KINDS.forEach((k, i) => {
      value[k] = price(got[i]!);
    });
    // The ₹10 plan (RAZORPAY_PLAN_TEST): a discount code's month (Task 33). Its own failure costs only its amount.
    const test = b.config.testPlan ? await b.razorpay.fetchPlan(b.config.testPlan).then(price, () => null) : null;
    b.priceCache = { at: nowMs, value, test };
    return value;
  } catch (err) {
    const c = (err as { code?: unknown } | null)?.code;
    console.warn(`billing: couldn't read plans from Razorpay code=${typeof c === "string" ? c : "-"}`);
    return b.priceCache?.value ?? null;
  }
}

/** The ₹10 plan's price (a discount code's month), as Razorpay has it; null when it can't be read. */
export async function testPlanPrice(b: Billing, nowMs = Date.now()): Promise<PlanPrice | null> {
  if (!(await planPrices(b, nowMs))) return null;
  return b.priceCache?.test ?? null;
}
