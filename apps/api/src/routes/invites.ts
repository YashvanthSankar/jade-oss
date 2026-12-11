import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { acceptInvite, inviteByToken, inviteState } from "../auth/accounts.js";
import { requireSession } from "../auth/middleware.js";
import { notifyAccess } from "../auth/sessions.js";
import type { AppDeps, AppEnv } from "../auth/types.js";
import { sessions, users, workspaces } from "../db/schema.js";
import { clientKey } from "../net/clientIp.js";
import { syncSeats } from "../billing/seats.js";
import { assertInviteAllowed } from "../billing/gate.js";
import { createRateLimiter } from "../net/rateLimit.js";

/** Invite link lookups per client address per hour. */
export const INVITE_LOOKUPS_PER_HOUR = 60;

/**
 * The invite link (/invite/<token>, Task 26). The token is the capability: whoever holds it may see which workspace
 * and address it is for. Unknown tokens are 404; used, revoked or expired ones are 410 with just the reason.
 * Accepting needs a signed-in person whose proven address is the invite's.
 */
export function inviteRoutes(deps: AppDeps) {
  const { db, env } = deps;
  const now = deps.now ?? (() => new Date());
  const limiter = createRateLimiter({ max: INVITE_LOOKUPS_PER_HOUR, windowMs: 3_600_000, now });
  const app = new Hono<AppEnv>();

  app.get("/:token", async (c) => {
    const wait = limiter.take(`invite:${clientKey(c, env.TRUSTED_PROXY_CIDRS)}`);
    if (wait > 0) {
      c.header("Retry-After", String(wait));
      return c.json({ error: "rate_limited" }, 429);
    }
    const invite = await inviteByToken(db, env.AGENT_KEY_PEPPER, c.req.param("token"));
    if (!invite) return c.json({ error: "not_found" }, 404);
    const state = inviteState(invite, now());
    if (state !== "open") return c.json({ error: `invite_${state}` }, 410);
    const [ws] = await db.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, invite.workspaceId));
    const [by] = invite.invitedBy ? await db.select({ name: users.name }).from(users).where(eq(users.id, invite.invitedBy)) : [];
    c.header("Cache-Control", "no-store");
    return c.json({ email: invite.email, role: invite.role, workspace: { name: ws?.name ?? "" }, inviter: by?.name ?? null, expiresAt: invite.expiresAt.toISOString() });
  });

  app.post("/:token/accept", requireSession(deps), async (c) => {
    const invite = await inviteByToken(db, env.AGENT_KEY_PEPPER, c.req.param("token"));
    if (!invite) return c.json({ error: "not_found" }, 404);
    const t = now();
    const state = inviteState(invite, t);
    if (state !== "open") return c.json({ error: `invite_${state}` }, 410);
    const { userId, sessionId } = c.var.who;
    const [u] = await db.select({ email: users.email, verified: users.emailVerifiedAt }).from(users).where(eq(users.id, userId));
    // Only the person who proved this address: never by a typed or unproven one.
    if (!u || u.email !== invite.email || !u.verified) return c.json({ error: "wrong_account" }, 403);
    // Free and Pro are for one person (Task 27): an invite can't be used there until the owner switches to Team (402).
    await assertInviteAllowed(db, invite.workspaceId);
    const ok = await db.transaction(async (tx) => {
      if (!(await acceptInvite(tx, invite, userId, t))) return false;
      await tx.update(sessions).set({ activeWorkspaceId: invite.workspaceId }).where(eq(sessions.id, sessionId));
      await notifyAccess(tx, userId);
      return true;
    });
    if (!ok) return c.json({ error: "invite_used" }, 410);
    await syncSeats(db, deps.billing, invite.workspaceId, t);
    const [ws] = await db.select({ id: workspaces.id, name: workspaces.name }).from(workspaces).where(eq(workspaces.id, invite.workspaceId));
    return c.json({ workspace: ws });
  });

  return app;
}
