import { z } from "zod";
import { withLegacyEnv } from "./envCompat.js";
import { parseCidr } from "./net/clientIp.js";
import { parseBlockedCidrs } from "./net/outbound.js";

/** Strict base64 that decodes to exactly 32 bytes. */
function isMasterKey(v: string): boolean {
  const b = Buffer.from(v, "base64");
  return b.length === 32 && b.toString("base64") === v.trim();
}

/** "a/n,b/m": every comma-separated entry is a valid CIDR or address (no empty entries). */
export function isCidrList(v: string): boolean {
  const parts = v.split(",");
  return parts.length > 0 && parts.every((p) => p.trim() !== "" && parseCidr(p) !== null);
}

/** Empty strings count as unset. */
const optional = (inner: z.ZodString) => z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? undefined : v), inner.optional());

/** "true"/"1"/"yes"/"on" or "false"/"0"/"no"/"off" (any case); unset or empty is false. Anything else stops the start. */
export const envFlag = z.preprocess((v) => {
  if (v === undefined || v === null) return false;
  const t = String(v).trim().toLowerCase();
  if (t === "" || ["false", "0", "no", "off"].includes(t)) return false;
  if (["true", "1", "yes", "on"].includes(t)) return true;
  return v; // not a boolean: refused below
}, z.boolean());

/**
 * Razorpay billing for hosted Jade (Task 27). Used only with JADE_HOSTED and when all seven are set; otherwise billing
 * is "not set up" (Free's limits aren't applied) and the API logs one warning at start. A value of the wrong kind stops the
 * start. Never log the key secret or the webhook secret. Shared by the API and the worker.
 */
export const billingEnvShape = {
  /**
   * The hosted service (Task 26): anyone may sign up by email code or Google and gets a workspace of their own. Off
   * (self-host): first-run setup makes the owner, and new people join only by invite; no billing. The old
   * STEWARD_HOSTED name is accepted too (envCompat).
   */
  JADE_HOSTED: envFlag,
  RAZORPAY_KEY_ID: optional(z.string().regex(/^rzp_(test|live)_[A-Za-z0-9]{6,}$/)),
  RAZORPAY_KEY_SECRET: optional(z.string().regex(/^[A-Za-z0-9_-]{8,}$/)),
  RAZORPAY_WEBHOOK_SECRET: optional(z.string().regex(/^\S{8,}$/)),
  RAZORPAY_PLAN_SOLO: optional(z.string().regex(/^plan_[A-Za-z0-9]+$/)),
  RAZORPAY_PLAN_TEAM: optional(z.string().regex(/^plan_[A-Za-z0-9]+$/)),
  RAZORPAY_PLAN_FOUNDER_SOLO: optional(z.string().regex(/^plan_[A-Za-z0-9]+$/)),
  RAZORPAY_PLAN_FOUNDER_TEAM: optional(z.string().regex(/^plan_[A-Za-z0-9]+$/)),
  /**
   * Optional (Task 32): a small monthly plan (₹10) only the server admin can check out on, to test a real payment. Not
   * one of the seven: billing turns on without it, and the test option exists only when it is set too.
   */
  RAZORPAY_PLAN_TEST: optional(z.string().regex(/^plan_[A-Za-z0-9]+$/)),
  /**
   * Plan ids this server sold before (changing a RAZORPAY_PLAN_* value must keep the old id mapped, or its subscribers
   * would be "a plan this server doesn't sell"): `plan_old1:pro,plan_old2:team,plan_old3:founderTeam`.
   */
  RAZORPAY_PLAN_LEGACY_IDS: optional(z.string().regex(/^plan_[A-Za-z0-9]+:(pro|team|founderPro|founderTeam)(,plan_[A-Za-z0-9]+:(pro|team|founderPro|founderTeam))*$/)),
  /** Where owners write about billing (shown in plain notices, e.g. a refund for a double charge). */
  BILLING_CONTACT: optional(z.string().regex(/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/)),
  /** Dev and e2e only: send Razorpay API calls to this base URL (a fake Razorpay), e.g. http://localhost:3112/v1. Ignored in production. */
  JADE_RAZORPAY_API_BASE: optional(z.string().regex(/^https?:\/\/[^\s/]+(:\d+)?(\/[^\s]*)?$/)),
  NODE_ENV: z.enum(["development", "test", "production"]).default("production"),
};

/** "Jade <hello@example.com>" or "hello@example.com": one address, no line breaks. */
export const isEmailFrom = (v: string) => !/[\r\n]/.test(v) && /^(?:[^<>@]{1,100} <[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+>|[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+)$/.test(v.trim());

const schema = z.object({
  DATABASE_URL: z.string().min(1),
  WEB_ORIGIN: z.url(),
  /** Pepper for hashing agent API keys. Never log it. */
  AGENT_KEY_PEPPER: z.string().min(32),
  /** Base64 of 32 random bytes; encrypts stored secrets such as AI provider keys (AES-256-GCM). Never log it. */
  JADE_MASTER_KEY: z.string().refine(isMasterKey),
  /**
   * Comma-separated CIDRs (or bare addresses) of the proxies whose X-Forwarded-For is believed. Every entry must
   * parse: a typo would otherwise silently trust nothing (or the wrong peer), so the API refuses to start.
   * Production sets it to the compose network only (infra/deploy.sh).
   */
  TRUSTED_PROXY_CIDRS: z
    .string()
    .default("127.0.0.1/32,::1/128,172.16.0.0/12,192.168.0.0/16")
    .refine(isCidrList),
  /**
   * Comma-separated addresses or CIDRs that Custom AI and webhook requests may never reach, on top of the built-in
   * private ranges, in every mode. The deploy writes the server's own public address here. Empty = none. A bad
   * entry stops the API at start (a typo must not silently block nothing).
   */
  OUTBOUND_BLOCKED_CIDRS: z
    .string()
    .default("")
    .refine((v) => parseBlockedCidrs(v) !== null),
  /**
   * One-time code for first-run setup (Ruling 40): in production POST /v1/setup needs it until an owner exists, so
   * the first stranger to open the public URL can't claim the workspace. Made by infra/server-deploy.sh. Optional in
   * dev/test (required there only when set). Empty = unset. Never log it.
   */
  SETUP_TOKEN: z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? undefined : v), z.string().min(16).optional()),
  /** Resend (https://resend.com) API key for sign-in codes and invites. Without it: the dev outbox, or 503 in production. Never log it. */
  RESEND_API_KEY: optional(z.string().min(8)),
  /** The From line of Jade's emails, e.g. `Jade <hello@jade.example.com>`. Required with RESEND_API_KEY. */
  EMAIL_FROM: optional(z.string().refine(isEmailFrom)),
  /** Google sign-in (OIDC). Used only when both are set (otherwise the button is hidden). Never log the secret. */
  GOOGLE_CLIENT_ID: optional(z.string().min(8)),
  GOOGLE_CLIENT_SECRET: optional(z.string().min(8)),
  /** Dev and e2e only: serves the dev email outbox at GET /v1/dev/outbox. Ignored in production. */
  JADE_DEV_OUTBOX: envFlag,
  ...billingEnvShape,
}).superRefine((e, ctx) => {
  if (e.RESEND_API_KEY && !e.EMAIL_FROM) ctx.addIssue({ code: "custom", path: ["EMAIL_FROM"], message: "EMAIL_FROM is required with RESEND_API_KEY" });
});
export type Env = z.infer<typeof schema>;

/** Validates the process environment (the old `STEWARD_*` names accepted); throws a readable error listing bad variables. */
export function parseEnv(source: Record<string, string | undefined> = process.env): Env {
  const r = schema.safeParse(withLegacyEnv(source));
  if (!r.success) {
    const bad = r.error.issues.map((i) => i.path.join(".")).join(", ");
    throw new Error(`Invalid environment: ${bad}`);
  }
  return r.data;
}
