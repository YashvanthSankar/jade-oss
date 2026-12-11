import { and, asc, desc, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { requireSession } from "../auth/middleware.js";
import type { AppDeps, AppEnv } from "../auth/types.js";
import { CODE_RE, normalizeCode } from "../billing/codes.js";
import { effectiveState, ensureBilling } from "../billing/store.js";
import { billingCodeRedemptions, billingCodes, members, users, workspaceBilling, workspaces } from "../db/schema.js";
import { conflict, notFound } from "../ops/errors.js";
import { parseBody } from "./http.js";

/** `exempt` marks or unmarks the workspace; `refunded: true` clears a refund the admin has made (a charged duplicate). */
/** A new discount code (Task 33): 8–32 letters, digits or dashes (any case), max uses (default 50), an optional end. */
export const CodeBody = z
  .object({
    code: z.string().trim().min(8).max(32).regex(/^[A-Za-z0-9-]+$/),
    maxUses: z.number().int().min(1).max(100_000).optional(),
    expiresAt: z.iso.datetime({ offset: true }).nullable().optional(),
  })
  .strict();
/** Switch a code off or on (codes are never deleted). */
export const CodeActiveBody = z.object({ active: z.boolean() }).strict();

export const ExemptBody = z.object({ exempt: z.boolean().optional(), refunded: z.literal(true).optional() }).strict().refine((b) => b.exempt !== undefined || b.refunded === true);

/**
 * The server admin's list (Task 27, hosted only): every workspace on the server with its owners' emails, billing
 * state, seats and creation date, and a switch to mark one exempt from billing (or unmark it). Only for the person
 * who runs the server (users.is_server_admin); everyone else gets 403, a self-hosted server 404.
 */
export function adminRoutes(deps: AppDeps) {
  const { db, billing } = deps;
  const now = deps.now ?? (() => new Date());
  const app = new Hono<AppEnv>();
  app.use("*", requireSession(deps));
  app.use("*", async (c, next) => {
    if (!billing.config.hosted) return c.json({ error: "not_hosted" }, 404);
    const [u] = await db.select({ admin: users.isServerAdmin }).from(users).where(eq(users.id, c.var.who.userId));
    if (u?.admin !== true) return c.json({ error: "forbidden" }, 403);
    await next();
  });

  app.get("/workspaces", async (c) => {
    const ws = await db
      .select({ id: workspaces.id, name: workspaces.name, createdAt: workspaces.createdAt, b: workspaceBilling })
      .from(workspaces)
      .leftJoin(workspaceBilling, eq(workspaceBilling.workspaceId, workspaces.id))
      .orderBy(desc(workspaces.createdAt))
      .limit(500);
    const ids = ws.map((w) => w.id);
    const people = ids.length
      ? await db
          .select({ workspaceId: members.workspaceId, role: members.role, email: users.email })
          .from(members)
          .innerJoin(users, eq(users.id, members.userId))
          .where(inArray(members.workspaceId, ids))
      : [];
    // What needs the admin, from every workspace (not just the newest 500): a refund due, a founder overflow, or a
    // duplicate subscription whose cancel is still pending or has to be done by hand in Razorpay.
    const flagged = await db
      .select({ id: workspaces.id, name: workspaces.name, b: workspaceBilling })
      .from(workspaceBilling)
      .innerJoin(workspaces, eq(workspaces.id, workspaceBilling.workspaceId))
      .where(
        or(
          isNotNull(workspaceBilling.refundDueAt),
          isNotNull(workspaceBilling.founderOverflowAt),
          sql`${workspaceBilling.cancelQueue} @> '[{"status":"pending"}]'::jsonb`,
          sql`${workspaceBilling.cancelQueue} @> '[{"status":"manual"}]'::jsonb`,
        ),
      )
      .orderBy(asc(workspaces.createdAt))
      .limit(500);
    const flaggedOwners = flagged.length
      ? await db
          .select({ workspaceId: members.workspaceId, email: users.email })
          .from(members)
          .innerJoin(users, eq(users.id, members.userId))
          .where(and(inArray(members.workspaceId, flagged.map((f) => f.id)), eq(members.role, "owner")))
      : [];
    c.header("Cache-Control", "no-store");
    return c.json({
      attention: flagged.map((f) => ({
        id: f.id,
        name: f.name,
        owners: flaggedOwners.filter((o) => o.workspaceId === f.id).map((o) => o.email),
        refundDueAt: f.b.refundDueAt?.toISOString() ?? null,
        founderOverflowAt: f.b.founderOverflowAt?.toISOString() ?? null,
        /** Duplicate subscriptions Jade is still trying to cancel. */
        pendingCancels: f.b.cancelQueue.filter((e) => e.status === "pending").map((e) => e.id),
        /** Duplicate subscriptions to cancel by hand in Razorpay (refused, or 7 days of retries failed). */
        manualCancels: f.b.cancelQueue.filter((e) => e.status === "manual").map((e) => e.id),
      })),
      workspaces: ws.map((w) => {
        const mine = people.filter((p) => p.workspaceId === w.id);
        return {
          id: w.id,
          name: w.name,
          createdAt: w.createdAt.toISOString(),
          owners: mine.filter((p) => p.role === "owner").map((p) => p.email),
          seats: mine.filter((p) => p.role !== "viewer").length,
          state: w.b ? effectiveState(w.b) : "free",
          plan: w.b?.plan ?? null,
          exempt: w.b?.exempt ?? false,
          /** A charged duplicate subscription was cancelled: refund it in Razorpay, then mark it refunded here. */
          refundDueAt: w.b?.refundDueAt?.toISOString() ?? null,
          /** Charged the founder price though all 10 places were taken (honoured: it paid). */
          founderOverflowAt: w.b?.founderOverflowAt?.toISOString() ?? null,
        };
      }),
    });
  });

  /**
   * Mark a workspace exempt (no plan limits, never pays), or unmark it: then its own plan applies again (Free, unless
   * it has a paid one). Nothing is deleted either way.
   */
  app.patch("/workspaces/:id", async (c) => {
    const id = c.req.param("id");
    if (!z.uuid().safeParse(id).success) throw notFound("workspace");
    const { exempt, refunded } = await parseBody(c, ExemptBody);
    const [ws] = await db.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.id, id));
    if (!ws) throw notFound("workspace");
    // The server admin's own workspaces are always exempt (what the Admin page says): that mark can't be removed.
    if (exempt === false) {
      const [own] = await db
        .select({ id: users.id })
        .from(members)
        .innerJoin(users, eq(users.id, members.userId))
        .where(and(eq(members.workspaceId, id), eq(members.role, "owner"), eq(users.isServerAdmin, true)));
      if (own) throw conflict("admin_workspace", "the server admin's own workspaces are always exempt");
    }
    const t = now();
    await ensureBilling(db, id, t);
    await db
      .update(workspaceBilling)
      .set({ ...(exempt !== undefined ? { exempt } : {}), ...(refunded ? { refundDueAt: null } : {}), updatedAt: t })
      .where(and(eq(workspaceBilling.workspaceId, id)));
    console.log(`billing: admin set workspace=${id}${exempt !== undefined ? ` exempt=${exempt}` : ""}${refunded ? " refunded" : ""}`);
    const after = (await db.select().from(workspaceBilling).where(eq(workspaceBilling.workspaceId, id)))[0]!;
    return c.json({ id, exempt: after.exempt, state: effectiveState(after), plan: after.plan, refundDueAt: after.refundDueAt?.toISOString() ?? null });
  });

  /** Discount codes (Task 33): every code, newest first, with its uses, reservations waiting, end and state. */
  app.get("/codes", async (c) => {
    const rows = await db.select().from(billingCodes).orderBy(desc(billingCodes.createdAt)).limit(500);
    const held = await db
      .select({ code: billingCodeRedemptions.code, n: sql<number>`count(*)::int` })
      .from(billingCodeRedemptions)
      .where(eq(billingCodeRedemptions.status, "held"))
      .groupBy(billingCodeRedemptions.code);
    const t = now();
    c.header("Cache-Control", "no-store");
    return c.json({
      /** Codes work once billing is set up (Task 34: a code's month is a ₹10 add-on on normal Pro). */
      available: billing.config.configured,
      codes: rows.map((r) => codeView(r, held.find((h) => h.code === r.code)?.n ?? 0, t)),
    });
  });

  app.post("/codes", async (c) => {
    const body = await parseBody(c, CodeBody);
    const code = normalizeCode(body.code);
    const t = now();
    const [made] = await db
      .insert(billingCodes)
      .values({ code, maxUses: body.maxUses ?? 50, expiresAt: body.expiresAt ? new Date(body.expiresAt) : null, active: true, createdAt: t, createdBy: c.var.who.userId })
      .onConflictDoNothing()
      .returning();
    if (!made) throw conflict("code_taken", "that code already exists");
    console.log(`billing: admin made discount code ${code} max_uses=${made.maxUses}`);
    return c.json(codeView(made, 0, t), 201);
  });

  app.patch("/codes/:code", async (c) => {
    const code = normalizeCode(c.req.param("code"));
    if (!CODE_RE.test(code)) throw notFound("code");
    const { active } = await parseBody(c, CodeActiveBody);
    const [r] = await db.update(billingCodes).set({ active }).where(eq(billingCodes.code, code)).returning();
    if (!r) throw notFound("code");
    console.log(`billing: admin switched discount code ${code} ${active ? "on" : "off"}`);
    const [h] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(billingCodeRedemptions)
      .where(and(eq(billingCodeRedemptions.code, code), eq(billingCodeRedemptions.status, "held")));
    return c.json(codeView(r, h?.n ?? 0, now()));
  });

  return app;
}

/** A code as the admin sees it: `state` is on, off, expired or used_up. */
function codeView(r: typeof billingCodes.$inferSelect, held: number, t: Date) {
  const state = !r.active ? "off" : r.expiresAt && r.expiresAt.getTime() <= t.getTime() ? "expired" : r.uses >= r.maxUses ? "used_up" : "on";
  return { code: r.code, maxUses: r.maxUses, uses: r.uses, held: Number(held), expiresAt: r.expiresAt?.toISOString() ?? null, active: r.active, state, createdAt: r.createdAt.toISOString() };
}
