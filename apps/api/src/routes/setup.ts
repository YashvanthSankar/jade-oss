import { createHash, timingSafeEqual } from "node:crypto";
import { count } from "drizzle-orm";
import { sql } from "drizzle-orm";
import { Hono } from "hono";
import { createBilling } from "../billing/store.js";
import { z } from "zod";
import { hashPassword } from "../auth/password.js";
import { startSession } from "../auth/sessions.js";
import type { AppDeps, AppEnv } from "../auth/types.js";
import { members, projects, users, workspaces } from "../db/schema.js";

export const Body = z.object({
  name: z.string().trim().min(1).max(200),
  email: z.email().transform((e) => e.toLowerCase()),
  password: z.string().min(12).max(1024),
  workspaceName: z.string().trim().min(1).max(200).optional(),
  /** The one-time setup code (production, or whenever SETUP_TOKEN is set). */
  token: z.string().max(512).optional(),
});

/** Constant-time comparison of two strings of any length (both are hashed to 32 bytes first). */
function sameSecret(a: string, b: string): boolean {
  const h = (s: string) => createHash("sha256").update(s, "utf8").digest();
  return timingSafeEqual(h(a), h(b));
}

const SETUP_LOCK = 482_001;

export function setupRoutes(deps: AppDeps) {
  const { db, env } = deps;
  const now = deps.now ?? (() => new Date());
  const app = new Hono<AppEnv>();
  // Production always needs the code (and refuses setup if none was configured); dev/test only when one is set.
  const tokenRequired = env.NODE_ENV === "production" || env.SETUP_TOKEN !== undefined;

  app.get("/", async (c) => {
    const [r] = await db.select({ n: count() }).from(users);
    return c.json({ needed: (r?.n ?? 0) === 0, tokenRequired });
  });

  app.post("/", async (c) => {
    const parsed = Body.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "invalid_body", issues: parsed.error.issues.map((i) => i.path.join(".")) }, 400);
    const { name, email, password, workspaceName } = parsed.data;
    const [existing] = await db.select({ n: count() }).from(users);
    if ((existing?.n ?? 0) > 0) return c.json({ error: "already_setup" }, 409); // cheap, before hashing
    // Once an owner exists the code is irrelevant (409 above, whatever was sent).
    if (tokenRequired) {
      const sent = parsed.data.token?.trim() ?? "";
      if (!sent) return c.json({ error: "setup_token_required" }, 403);
      if (!env.SETUP_TOKEN || !sameSecret(sent, env.SETUP_TOKEN)) return c.json({ error: "setup_token_invalid" }, 403);
    }
    const passwordHash = await hashPassword(password);

    const created = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${SETUP_LOCK})`);
      const [r] = await tx.select({ n: count() }).from(users);
      if ((r?.n ?? 0) > 0) return null;
      // The person who sets the server up runs it (is_server_admin, Task 26 fix), and owns this address: it is
      // verified for the same reason the 0014 backfill gives password accounts.
      const [user] = await tx
        .insert(users)
        .values({ name, email, passwordHash, authProvider: "password", emailVerifiedAt: new Date(), isServerAdmin: true })
        .returning();
      const [workspace] = await tx.insert(workspaces).values({ name: workspaceName ?? `${name}'s workspace` }).returning();
      await tx.insert(members).values({ workspaceId: workspace!.id, userId: user!.id, role: "owner" });
      await tx.insert(projects).values({ workspaceId: workspace!.id, key: "INB", name: "Inbox", color: "#8a8984" });
      // The server admin's own workspace never pays (Task 27).
      await createBilling(tx, workspace!.id, { exempt: true, now: new Date() });
      return { user: user!, workspace: workspace! };
    });
    if (!created) return c.json({ error: "already_setup" }, 409);

    await startSession(c, { db, webOrigin: env.WEB_ORIGIN, now }, created.user.id);
    return c.json(
      {
        user: { id: created.user.id, name: created.user.name, email: created.user.email },
        workspace: { id: created.workspace.id, name: created.workspace.name },
      },
      201,
    );
  });

  return app;
}
