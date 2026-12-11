import { checkWaitlist } from "@jade/core";
import { desc, eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { allowedOrigins } from "../auth/csrf.js";
import { requireActor } from "../auth/middleware.js";
import type { AppDeps, AppEnv } from "../auth/types.js";
import { users, waitlist } from "../db/schema.js";
import { clientKey } from "../net/clientIp.js";
import { createRateLimiter } from "../net/rateLimit.js";

/** Request-access submissions per client address per hour. */
export const WAITLIST_PER_HOUR = 5;
/** The most rows the owner's list returns (newest first). */
export const WAITLIST_LIST_MAX = 500;

/**
 * Request access (Ruling 48). POST is public: no session needed, but it must come from our own web origin
 * (checked here even when a Bearer header is present, which the shared CSRF check would let through), and
 * each address may send 5 an hour. A repeat email is a silent no-op, and the answer never echoes the email,
 * so the endpoint can't be used to learn who asked. GET and DELETE are for the workspace owner only.
 */
export function waitlistRoutes(deps: AppDeps) {
  const { db, env } = deps;
  const origins = allowedOrigins(env);
  const limiter = createRateLimiter({ max: WAITLIST_PER_HOUR, windowMs: 3_600_000, now: deps.now });
  const app = new Hono<AppEnv>();
  const signedIn = requireActor(deps, { userOnly: true });
  /**
   * The list belongs to whoever runs this server (users.is_server_admin: set by first-run setup, Task 26 fix), not to
   * every workspace owner: on a hosted server every customer owns a workspace.
   */
  const owner = async (a: AppEnv["Variables"]["actor"]) => {
    if (a.type !== "user") return false;
    const [u] = await db.select({ admin: users.isServerAdmin }).from(users).where(eq(users.id, a.userId));
    return u?.admin === true;
  };

  app.post("/", async (c) => {
    const origin = c.req.header("origin");
    if (!origin || !origins.has(origin)) return c.json({ error: "forbidden_origin" }, 403);
    if (c.req.header("authorization")) return c.json({ error: "forbidden" }, 403); // people only
    const wait = limiter.take(`waitlist:${clientKey(c, env.TRUSTED_PROXY_CIDRS)}`); // reserve before any async work
    if (wait > 0) {
      c.header("Retry-After", String(wait));
      return c.json({ error: "rate_limited" }, 429);
    }
    const parsed = checkWaitlist(await c.req.json().catch(() => null));
    if (!parsed.ok) return c.json({ error: "invalid_body", issues: [parsed.field] }, 400);
    await db.insert(waitlist).values(parsed.value).onConflictDoNothing({ target: waitlist.email });
    return c.json({ ok: true }, 202);
  });

  app.get("/", signedIn, async (c) => {
    if (!(await owner(c.get("actor")))) return c.json({ error: "forbidden" }, 403);
    const rows = await db.select().from(waitlist).orderBy(desc(waitlist.createdAt)).limit(WAITLIST_LIST_MAX);
    return c.json({ requests: rows.map((r) => ({ id: r.id, email: r.email, note: r.note, createdAt: r.createdAt.toISOString() })) });
  });

  app.delete("/:id", signedIn, async (c) => {
    if (!(await owner(c.get("actor")))) return c.json({ error: "forbidden" }, 403);
    const id = c.req.param("id");
    if (!z.uuid().safeParse(id).success) return c.json({ error: "not_found" }, 404);
    const gone = await db.delete(waitlist).where(eq(waitlist.id, id)).returning({ id: waitlist.id });
    if (!gone.length) return c.json({ error: "not_found" }, 404);
    return c.body(null, 204);
  });

  return app;
}
