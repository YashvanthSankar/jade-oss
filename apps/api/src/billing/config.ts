import type { z } from "zod";
import type { billingEnvShape } from "../env.js";

/** Billing for hosted Jade (Task 27): the product rules, in one place. Amounts are never here: they are Razorpay's plans'. */

/**
 * Free, every new hosted workspace's plan: one person (the owner; no members, no viewers), 3 active projects (archived
 * ones don't count), 2 active agent keys, and 7 days of agent-run history in mission control (older runs are hidden,
 * never deleted). Checked when something is created, never by deleting anything.
 */
export const FREE_LIMITS = { projects: 3, keys: 2, people: 1, historyDays: 7 } as const;
/** Every workspace's built-in Inbox (made with it, hidden from the project list) is not one of Free's 3 projects. */
export const INBOX_KEY = "INB";
/** A failed charge leaves everything working for this long, then the workspace drops to Free. */
export const GRACE_DAYS = 7;
/** The first this-many workspaces to start a paid subscription pay the founder price for life. */
export const FOUNDER_SLOTS = 10;
/** Team bills at least this many seats. */
export const TEAM_MIN_SEATS = 2;
/** Monthly cycles a subscription is created for (Razorpay needs a total); 10 years. */
export const TOTAL_CYCLES = 120;
/** A checkout's subscription can be authorised for this long; then it expires and its founder place goes back. */
export const AUTHORISE_HOURS = 24;
export const DAY_MS = 24 * 3_600_000;

/** The paid plans: Pro (one person) and Team (per seat). */
export type Plan = "pro" | "team";
export type PlanKind = "pro" | "team" | "founderPro" | "founderTeam";
export const PLAN_KINDS: PlanKind[] = ["pro", "team", "founderPro", "founderTeam"];

type BillingEnv = { [K in keyof typeof billingEnvShape]: z.infer<(typeof billingEnvShape)[K]> };

export interface BillingConfig {
  /** JADE_HOSTED: none of billing applies to a self-hosted server. */
  hosted: boolean;
  /** Hosted, and every Razorpay value is set: checkout, webhooks and the lapse sweep run. */
  configured: boolean;
  keyId: string | null;
  keySecret: string | null;
  webhookSecret: string | null;
  /** Razorpay plan ids (Pro's env names say SOLO, from before the plan was renamed). */
  plans: Record<PlanKind, string> | null;
  /** Names of the Razorpay values a hosted server is missing (never their values). */
  missing: string[];
  /** Razorpay's API, or (dev and e2e only) a fake one. */
  apiBase: string;
  /** Plan ids sold before (RAZORPAY_PLAN_LEGACY_IDS): still Jade's plans. */
  legacy: Record<string, PlanKind>;
  /** Where owners write about billing (BILLING_CONTACT), or null: then the notices say Jade will email them. */
  contact: string | null;
  /**
   * RAZORPAY_PLAN_TEST (Task 32), only when billing is set up: a cheap plan the server admin alone can check out on, to
   * try a real payment end to end. It activates Pro, marked as a test, and never touches the founder places.
   */
  testPlan: string | null;
  /** RAZORPAY_PLAN_TEST is the same id as another plan Jade sells: it is ignored (treated as unset), with a warning. */
  testPlanClash: boolean;
}

const NAMES = {
  keyId: "RAZORPAY_KEY_ID",
  keySecret: "RAZORPAY_KEY_SECRET",
  webhookSecret: "RAZORPAY_WEBHOOK_SECRET",
  pro: "RAZORPAY_PLAN_SOLO",
  team: "RAZORPAY_PLAN_TEAM",
  founderPro: "RAZORPAY_PLAN_FOUNDER_SOLO",
  founderTeam: "RAZORPAY_PLAN_FOUNDER_TEAM",
} as const;

/** What the environment says about billing. */
export function billingConfig(env: Partial<BillingEnv>): BillingConfig {
  const hosted = env.JADE_HOSTED === true;
  const v = {
    keyId: env.RAZORPAY_KEY_ID ?? null,
    keySecret: env.RAZORPAY_KEY_SECRET ?? null,
    webhookSecret: env.RAZORPAY_WEBHOOK_SECRET ?? null,
    pro: env.RAZORPAY_PLAN_SOLO ?? null,
    team: env.RAZORPAY_PLAN_TEAM ?? null,
    founderPro: env.RAZORPAY_PLAN_FOUNDER_SOLO ?? null,
    founderTeam: env.RAZORPAY_PLAN_FOUNDER_TEAM ?? null,
  };
  const missing = (Object.keys(NAMES) as (keyof typeof NAMES)[]).filter((k) => !v[k]).map((k) => NAMES[k]);
  const configured = hosted && missing.length === 0;
  const legacy: Record<string, PlanKind> = Object.fromEntries(
    (env.RAZORPAY_PLAN_LEGACY_IDS ?? "")
      .split(",")
      .filter(Boolean)
      .map((pair) => pair.split(":") as [string, PlanKind]),
  );
  // The test plan must be a plan of its own: one that is also Pro, Team or a founder plan would mark real plans as tests.
  const test = env.RAZORPAY_PLAN_TEST ?? null;
  const testPlanClash = configured && !!test && [v.pro, v.team, v.founderPro, v.founderTeam, ...Object.keys(legacy)].includes(test);
  const base = env.NODE_ENV !== "production" && env.JADE_RAZORPAY_API_BASE ? env.JADE_RAZORPAY_API_BASE : "https://api.razorpay.com/v1";
  return {
    hosted,
    configured,
    keyId: configured ? v.keyId : null,
    keySecret: configured ? v.keySecret : null,
    webhookSecret: configured ? v.webhookSecret : null,
    plans: configured ? { pro: v.pro!, team: v.team!, founderPro: v.founderPro!, founderTeam: v.founderTeam! } : null,
    missing: hosted ? missing : [],
    apiBase: base.replace(/\/$/, ""),
    legacy,
    contact: env.BILLING_CONTACT ?? null,
    testPlan: configured && !testPlanClash ? test : null,
    testPlanClash,
  };
}

/** The one warning a hosted server without Razorpay logs at start (names only). */
export function billingWarning(c: BillingConfig): string | null {
  if (c.testPlanClash) return "billing: RAZORPAY_PLAN_TEST is the same plan id as another RAZORPAY_PLAN_* value; ignored (no test payment, no discount codes)";
  if (!c.hosted || c.configured) return null;
  return `billing: not set up (missing ${c.missing.join(", ")}); Free's limits aren't applied until it is`;
}

export const kindFor = (plan: Plan, founder: boolean): PlanKind => (founder ? (plan === "pro" ? "founderPro" : "founderTeam") : plan);

/**
 * Which plan (and whether the founder price) a Razorpay plan id is, or null for a plan this server doesn't sell. The
 * admin's test plan is Pro, at no founder price, with `test` set.
 */
export function planOfPlanId(c: BillingConfig, planId: string | null | undefined): { plan: Plan; founder: boolean; test?: true } | null {
  if (!c.plans || !planId) return null;
  if (c.testPlan && planId === c.testPlan) return { plan: "pro", founder: false, test: true };
  if (planId === c.plans.pro) return { plan: "pro", founder: false };
  if (planId === c.plans.team) return { plan: "team", founder: false };
  if (planId === c.plans.founderPro) return { plan: "pro", founder: true };
  if (planId === c.plans.founderTeam) return { plan: "team", founder: true };
  const old = c.legacy[planId];
  if (old) return { plan: old === "pro" || old === "founderPro" ? "pro" : "team", founder: old.startsWith("founder") };
  return null;
}

/** Pro is one person; Team is the seat count, at least 2. */
export const quantityFor = (plan: Plan, billableSeats: number) => (plan === "pro" ? 1 : Math.max(TEAM_MIN_SEATS, billableSeats));
