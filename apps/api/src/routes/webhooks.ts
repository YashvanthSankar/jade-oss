import { and, count, desc, eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { masterKeyFrom } from "../ai/crypto.js";
import { requireActor } from "../auth/middleware.js";
import type { AppDeps, AppEnv } from "../auth/types.js";
import { webhookOutbox, webhooks } from "../db/schema.js";
import { createRateLimiter } from "../net/rateLimit.js";
import { hostOf, resolvesPrivate } from "../net/outbound.js";
import { lockForWrite } from "../ops/engine.js";
import { assertWritable } from "../billing/gate.js";
import { conflict, forbidden, notFound } from "../ops/errors.js";
import { cancelPending, LOG_KEEP, logView, sendTest } from "../webhooks/deliver.js";
import { WEBHOOK_EVENTS } from "../webhooks/events.js";
import { checkWebhookUrl, type HookRow, headerProblem, HEADER_VALUE_MAX, MAX_HOOKS_PER_WORKSPACE, PRIVATE_URL, sealHeader, sealSecret, URL_MAX } from "../webhooks/hooks.js";
import { newSecret } from "../webhooks/signing.js";
import { parseBody } from "./http.js";

/** "Send test" per owner per minute. */
export const TESTS_PER_MINUTE = 10;

const Events = z.array(z.enum(WEBHOOK_EVENTS)).min(1).max(WEBHOOK_EVENTS.length);
const Header = z.object({ name: z.string().trim().max(64), value: z.string().max(HEADER_VALUE_MAX) });
export const CreateBody = z.object({ url: z.string().max(URL_MAX + 50), events: Events, header: Header.nullish() }).strict();
export const PatchBody = z.object({ url: z.string().max(URL_MAX + 50).optional(), events: Events.optional(), active: z.boolean().optional(), header: Header.nullish() }).strict();

type Latest = { status: string; statusCode: number | null; errorClass: string | null; at: Date; event: string };

/** What a hook looks like to the owner. Never the secret or the custom header's value. */
const view = (h: HookRow, last: Latest | null) => ({
  id: h.id,
  url: h.url,
  host: hostOf(h.url),
  events: h.events,
  active: h.active,
  headerName: h.headerName,
  createdAt: h.createdAt.toISOString(),
  updatedAt: h.updatedAt.toISOString(),
  lastDelivery: last ? { status: last.status, statusCode: last.statusCode, errorClass: last.errorClass, at: last.at.toISOString(), event: last.event } : null,
});

/**
 * Outgoing webhooks (Ruling 43): owner only (members, viewers and agent keys get 403). The signing secret is
 * returned once, by create and by rotate, and is stored only encrypted. URLs pass the shared outbound guard
 * as text and by DNS here, and again at every delivery.
 */
export function webhookRoutes(deps: AppDeps) {
  const { db, env } = deps;
  const now = deps.now ?? (() => new Date());
  const master = () => masterKeyFrom(env.JADE_MASTER_KEY);
  const tests = createRateLimiter({ max: TESTS_PER_MINUTE, windowMs: 60_000, now: deps.now });
  const app = new Hono<AppEnv>();
  app.use("*", requireActor(deps, { userOnly: true }));

  const owner = (a: AppEnv["Variables"]["actor"]) => {
    if (a.type !== "user" || a.role !== "owner") throw forbidden("only the owner manages webhooks");
    return a;
  };
  const load = async (workspaceId: string, id: string) => {
    if (!z.uuid().safeParse(id).success) throw notFound("webhook");
    const [h] = await db.select().from(webhooks).where(and(eq(webhooks.id, id), eq(webhooks.workspaceId, workspaceId)));
    if (!h) throw notFound("webhook");
    return h;
  };
  /** The URL rules: text first, then DNS (a name that resolves to a private address is refused now too). */
  const urlProblem = async (raw: string): Promise<{ url: string } | { message: string }> => {
    const c = checkWebhookUrl(raw, env.NODE_ENV);
    if (!c.ok) return { message: c.reason };
    const host = new URL(c.url).hostname;
    if ((await resolvesPrivate(host, env.NODE_ENV, deps.outbound?.resolve)) === "private") return { message: PRIVATE_URL };
    return { url: c.url };
  };
  const invalid = (field: string, message: string) => ({ error: "validation", issues: [field], message });
  const latest = async (ids: string[]) => {
    const out = new Map<string, Latest>();
    for (const id of ids) {
      const [r] = await db
        .select({ status: webhookOutbox.status, statusCode: webhookOutbox.statusCode, errorClass: webhookOutbox.errorClass, at: webhookOutbox.createdAt, event: webhookOutbox.event, lastAttemptAt: webhookOutbox.lastAttemptAt })
        .from(webhookOutbox)
        .where(eq(webhookOutbox.webhookId, id))
        .orderBy(desc(webhookOutbox.id))
        .limit(1);
      if (r) out.set(id, { ...r, at: r.lastAttemptAt ?? r.at });
    }
    return out;
  };

  app.get("/", async (c) => {
    const a = owner(c.var.actor);
    const rows = await db.select().from(webhooks).where(eq(webhooks.workspaceId, a.workspaceId)).orderBy(webhooks.createdAt, webhooks.id);
    const last = await latest(rows.map((r) => r.id));
    c.header("Cache-Control", "no-store");
    return c.json({ webhooks: rows.map((r) => view(r, last.get(r.id) ?? null)) });
  });

  app.post("/", async (c) => {
    const a = owner(c.var.actor);
    const body = await parseBody(c, CreateBody);
    const u = await urlProblem(body.url);
    if ("message" in u) return c.json(invalid("url", u.message), 400);
    const header = body.header ? { name: body.header.name, value: body.header.value } : null;
    const hp = header ? headerProblem(header.name, header.value) : null;
    if (hp) return c.json(invalid("header", hp), 400);
    const secret = newSecret();
    // Count and insert under the workspace lock, so two creates at once can't both pass the cap.
    const row = await db.transaction(async (tx) => {
      // The billing gate (Task 27): someone read-only on Free can't add hooks (402).
      await lockForWrite(tx, a);
      const [{ n }] = (await tx.select({ n: count() }).from(webhooks).where(eq(webhooks.workspaceId, a.workspaceId))) as [{ n: number }];
      if (n >= MAX_HOOKS_PER_WORKSPACE) return null;
      const [r] = await tx
        .insert(webhooks)
        .values({
          workspaceId: a.workspaceId,
          url: u.url,
          events: [...new Set(body.events)],
          ...sealSecret(master(), a.workspaceId, secret),
          ...sealHeader(master(), a.workspaceId, header),
          createdBy: a.userId,
          createdAt: now(),
          updatedAt: now(),
        })
        .returning();
      return r!;
    });
    if (!row) return c.json(invalid("url", `A workspace can have up to ${MAX_HOOKS_PER_WORKSPACE} webhooks.`), 400);
    c.header("Cache-Control", "no-store");
    return c.json({ webhook: view(row, null), secret }, 201);
  });

  app.patch("/:id", async (c) => {
    const a = owner(c.var.actor);
    const hook = await load(a.workspaceId, c.req.param("id"));
    const body = await parseBody(c, PatchBody);
    const set: Partial<typeof webhooks.$inferInsert> = { updatedAt: now() };
    if (body.url !== undefined) {
      const u = await urlProblem(body.url);
      if ("message" in u) return c.json(invalid("url", u.message), 400);
      set.url = u.url;
    }
    if (body.events) set.events = [...new Set(body.events)];
    if (body.active !== undefined) set.active = body.active;
    if (body.header !== undefined) {
      const header = body.header ? { name: body.header.name, value: body.header.value } : null;
      const hp = header ? headerProblem(header.name, header.value) : null;
      if (hp) return c.json(invalid("header", hp), 400);
      Object.assign(set, sealHeader(master(), a.workspaceId, header));
    }
    const row = await db.transaction(async (tx) => {
      // The billing gate (Task 27): turning a hook off (that only stops sending) always works; other edits pass the gate.
      const offOnly = Object.keys(body).length === 1 && body.active === false;
      if (!offOnly) await assertWritable(tx, a);
      const [r] = await tx.update(webhooks).set(set).where(eq(webhooks.id, hook.id)).returning();
      // Disabling stops deliveries: what was still queued is cancelled, and nothing new is queued.
      if (hook.active && body.active === false) await cancelPending(tx, [hook.id], now());
      return r!;
    });
    const last = await latest([row.id]);
    return c.json({ webhook: view(row, last.get(row.id) ?? null) });
  });

  /** A new signing secret, shown once; the old one stops working at once. */
  app.post("/:id/rotate", async (c) => {
    const a = owner(c.var.actor);
    const hook = await load(a.workspaceId, c.req.param("id"));
    const secret = newSecret();
    const [row] = await db.update(webhooks).set({ ...sealSecret(master(), a.workspaceId, secret), updatedAt: now() }).where(eq(webhooks.id, hook.id)).returning();
    const last = await latest([row!.id]);
    c.header("Cache-Control", "no-store");
    return c.json({ webhook: view(row!, last.get(row!.id) ?? null), secret });
  });

  /** Deleting a hook deletes its queue and log with it (ON DELETE CASCADE): nothing more is sent. */
  app.delete("/:id", async (c) => {
    const a = owner(c.var.actor);
    const hook = await load(a.workspaceId, c.req.param("id"));
    await db.delete(webhooks).where(eq(webhooks.id, hook.id));
    return c.body(null, 204);
  });

  app.post("/:id/test", async (c) => {
    const a = owner(c.var.actor);
    const hook = await load(a.workspaceId, c.req.param("id"));
    // A hook that is off sends nothing, tests included.
    if (!hook.active) throw conflict("disabled", "this webhook is off: enable it first");
    const wait = tests.take(`webhook-test:${a.userId}`);
    if (wait > 0) {
      c.header("Retry-After", String(wait));
      return c.json({ error: "rate_limited" }, 429);
    }
    const delivery = await sendTest(
      { db, masterKey: master(), nodeEnv: env.NODE_ENV, resolve: deps.outbound?.resolve, transport: deps.outbound?.transport, now },
      hook,
      a,
    );
    return c.json({ delivery });
  });

  /** The delivery log: the hook's newest deliveries (up to 50), newest first. Never a response body. */
  app.get("/:id/deliveries", async (c) => {
    const a = owner(c.var.actor);
    const hook = await load(a.workspaceId, c.req.param("id"));
    const rows = await db.select().from(webhookOutbox).where(eq(webhookOutbox.webhookId, hook.id)).orderBy(desc(webhookOutbox.id)).limit(LOG_KEEP);
    c.header("Cache-Control", "no-store");
    return c.json({ deliveries: rows.map(logView) });
  });

  return app;
}
