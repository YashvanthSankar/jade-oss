import type { Context } from "hono";
import { z } from "zod";
import { billingUrl, paymentRequiredText } from "../billing/gate.js";
import { isSecretRejection, OpsError, SECRET_REASON } from "../ops/errors.js";

/** zod issues reduced to dotted field paths. Never values. */
export const issuePaths = (issues: unknown): string[] =>
  Array.isArray(issues)
    ? [...new Set(issues.map((i) => (Array.isArray((i as { path?: unknown }).path) ? ((i as { path: unknown[] }).path).join(".") : "")))]
    : [];

/** Parses a JSON body; a bad body is a validation error carrying paths only. */
export async function parseBody<S extends z.ZodType>(c: Context, schema: S, opts: { optional?: boolean } = {}): Promise<z.infer<S>> {
  let raw: unknown = await c.req.json().catch(() => undefined);
  if (raw === undefined && opts.optional) raw = {};
  const r = schema.safeParse(raw);
  if (!r.success) throw new OpsError("validation", "invalid body", r.error.issues);
  return r.data;
}

export function parseQuery<S extends z.ZodType>(c: Context, schema: S): z.infer<S> {
  const r = schema.safeParse(c.req.query());
  if (!r.success) throw new OpsError("validation", "invalid query", r.error.issues);
  return r.data;
}

/**
 * The one place OpsError becomes an HTTP response. Invisible things are already not_found. `origin` (WEB_ORIGIN) goes
 * into the 402's message, which names where the owner chooses a plan.
 */
export function opsErrorResponse(c: Context, err: OpsError, origin = "") {
  switch (err.code) {
    case "payment_required": {
      // Billing (Task 27): a Free limit reached (plan_limit, naming it), or someone read-only on Free.
      const d = err.details as { kind?: string; limit?: string } | undefined;
      if (d?.kind === "plan_limit") return c.json({ error: "plan_limit", limit: d.limit, message: err.message, upgradeUrl: billingUrl(origin) }, 402);
      return c.json({ error: "payment_required", message: paymentRequiredText(origin), upgradeUrl: billingUrl(origin) }, 402);
    }
    case "forbidden":
      return c.json({ error: "forbidden" }, 403);
    case "not_found":
      return c.json({ error: "not_found" }, 404);
    case "validation":
      return c.json({ error: "validation", issues: issuePaths(err.details), ...(isSecretRejection(err) ? { reason: SECRET_REASON } : {}) }, 400);
    case "already_undone":
      return c.json({ error: "already_undone" }, 409);
    case "conflict": {
      const code = (err.details as { code?: unknown } | undefined)?.code;
      // A paused run (Task 25) carries the words the agent must follow.
      if (code === "paused") return c.json({ error: "conflict", code, message: `paused: ${err.message}` }, 409);
      return c.json({ error: "conflict", code: typeof code === "string" ? code : "conflict" }, 409);
    }
  }
}
