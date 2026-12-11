import { and, asc, count, desc, eq, gt, inArray, isNull, lt, sql } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { z } from "zod";
import { defaultWorkspaceName, INVITE_MS, type InviteRow, createWorkspaceFor, inviteState, logMember, normalEmail } from "../auth/accounts.js";
import { requireActor, requireSession, type UserActor } from "../auth/middleware.js";
import { newToken, secretHash } from "../auth/secrets.js";
import { notifyAccess } from "../auth/sessions.js";
import type { AppDeps, AppEnv } from "../auth/types.js";
import type { Db } from "../db/client.js";
import { agentKeys, agentRuns, inviteSends, invites, members, projectMembers, projects, sessions, users, workspaces } from "../db/schema.js";
import { inviteEmail } from "../email/templates.js";
import { clientKey } from "../net/clientIp.js";
import { lockWorkspace } from "../ops/engine.js";
import { conflict, forbidden, notFound } from "../ops/errors.js";
import { endRun } from "../ops/runs.js";
import { parseBody } from "./http.js";
import { syncSeats } from "../billing/seats.js";
import { assertInviteAllowed, assertRoleChangeAllowed } from "../billing/gate.js";

/** Invite emails (first sends and resends) per inviter per day, across all their workspaces. */
export const INVITES_PER_INVITER_PER_DAY = 50;
/** Invite emails per workspace per day. */
export const INVITES_PER_WORKSPACE_PER_DAY = 50;
/** Invite emails per day for an account younger than a day. */
export const INVITES_NEW_ACCOUNT_PER_DAY = 10;
/** Invite emails per hour on the whole server: a circuit breaker for the sending domain's reputation. */
export const INVITES_PER_SERVER_PER_HOUR = 300;
const DAY = 24 * 3_600_000;

/**
 * How long until this person may send another invite email from this workspace (0 = now), counted from
 * invite_sends (persistent, unlike an in-memory limiter) under a lock on the inviter. Call inside the transaction
 * that records the send.
 */
async function inviteWait(tx: Db, workspaceId: string, userId: string, now: Date): Promise<{ wait: number; server: boolean }> {
  // Every send on the server is serialised here (the volume is small), so the server-wide count can't be raced.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('invite-sends'))`);
  const since = new Date(now.getTime() - DAY);
  const [u] = await tx.select({ createdAt: users.createdAt }).from(users).where(eq(users.id, userId));
  const mineMax = u && u.createdAt.getTime() > since.getTime() ? INVITES_NEW_ACCOUNT_PER_DAY : INVITES_PER_INVITER_PER_DAY;
  const wait = (rows: { createdAt: Date }[], max: number, windowMs = DAY) =>
    rows.length >= max ? Math.max(1, Math.ceil((rows[max - 1]!.createdAt.getTime() + windowMs - now.getTime()) / 1000)) : 0;
  const recent = (where: ReturnType<typeof and>, max: number, from = since) =>
    tx.select({ createdAt: inviteSends.createdAt }).from(inviteSends).where(and(where, gt(inviteSends.createdAt, from))).orderBy(desc(inviteSends.createdAt)).limit(max);
  const hourAgo = new Date(now.getTime() - 3_600_000);
  const all = await recent(and(sql`true`), INVITES_PER_SERVER_PER_HOUR, hourAgo);
  const serverWait = wait(all, INVITES_PER_SERVER_PER_HOUR, 3_600_000);
  if (serverWait > 0) {
    // Someone (or a bug) is sending invites fast: worth an operator's look. Never an address in the log.
    console.warn(`invites: server-wide cap reached workspace=${workspaceId} sent_last_hour=${all.length}`);
    return { wait: serverWait, server: true };
  }
  const mine = await recent(and(eq(inviteSends.invitedBy, userId)), mineMax);
  const here = await recent(and(eq(inviteSends.workspaceId, workspaceId)), INVITES_PER_WORKSPACE_PER_DAY);
  return { wait: Math.max(wait(mine, mineMax), wait(here, INVITES_PER_WORKSPACE_PER_DAY)), server: false };
}

/** Under the workspace lock: the actor must still be an owner (a removal or demotion may have committed meanwhile). */
async function assertStillOwner(tx: Db, actor: UserActor): Promise<void> {
  const [m] = await tx.select({ role: members.role }).from(members).where(and(eq(members.workspaceId, actor.workspaceId), eq(members.userId, actor.userId)));
  if (m?.role !== "owner") throw forbidden("only owners manage the workspace");
}

/** Invite send rows are kept a week (the caps look back a day), then the worker deletes them. */
export async function purgeInviteSends(db: Db, now: Date): Promise<number> {
  const gone = await db.delete(inviteSends).where(lt(inviteSends.createdAt, new Date(now.getTime() - 7 * DAY))).returning({ id: inviteSends.id });
  return gone.length;
}

/**
 * Revokes every open invite this person sent in the workspace (Task 26 fix): removed, left, or no longer an owner,
 * they must not get back in (or let anyone in) through a link they sent earlier. Logged per invite.
 */
export async function revokeInvitesBy(tx: Db, workspaceId: string, inviterId: string, actorUserId: string, now: Date, reason: string): Promise<number> {
  const gone = await tx
    .update(invites)
    .set({ revokedAt: now })
    .where(and(eq(invites.workspaceId, workspaceId), eq(invites.invitedBy, inviterId), isNull(invites.acceptedAt), isNull(invites.revokedAt)))
    .returning();
  for (const i of gone) await logMember(tx, workspaceId, actorUserId, "delete", { email: i.email, role: i.role }, { reason }, now, { type: "invite", id: i.id });
  return gone.length;
}

export const CreateWorkspaceBody = z.object({ name: z.string().trim().min(1).max(200).optional() }).strict();
export const RenameWorkspaceBody = z.object({ name: z.string().trim().min(1).max(200) }).strict();
export const RoleBody = z.object({ role: z.enum(["owner", "member", "viewer"]) }).strict();
export const InviteBody = z.object({ email: z.string().trim().max(254).pipe(z.email()).transform(normalEmail), role: z.enum(["member", "viewer"]).default("member") }).strict();

const isUuid = (v: string) => z.uuid().safeParse(v).success;

/** What the app shows for an invite. Never the token or its hash. */
function inviteView(i: InviteRow, inviter: string | null, now: Date) {
  return {
    id: i.id,
    email: i.email,
    role: i.role,
    invitedBy: inviter,
    createdAt: i.createdAt.toISOString(),
    expiresAt: i.expiresAt.toISOString(),
    state: inviteState(i, now),
  };
}

/** Owners + members (viewers are free): what Task 27 bills. Counted, never enforced here. */
export async function seatCount(db: Db, workspaceId: string) {
  const rows = await db.select({ role: members.role, n: count() }).from(members).where(eq(members.workspaceId, workspaceId)).groupBy(members.role);
  const by = Object.fromEntries(rows.map((r) => [r.role, Number(r.n)])) as Partial<Record<"owner" | "member" | "viewer", number>>;
  const owners = by.owner ?? 0;
  const membersN = by.member ?? 0;
  return { owners, members: membersN, viewers: by.viewer ?? 0, billable: owners + membersN };
}

/**
 * Removes someone from the actor's workspace (an owner removing a person, or someone leaving), under the workspace
 * lock. The last owner can't go. Their private-project memberships there go, their agent keys there are revoked
 * (their live runs end), and their open sockets are re-checked at once. Their sessions stay valid: each one falls
 * back to another workspace of theirs, or to none.
 */
async function removeMember(db: Db, actor: UserActor, userId: string, now: Date): Promise<void> {
  await db.transaction(async (tx) => {
    await lockWorkspace(tx, actor.workspaceId);
    const [m] = await tx.select().from(members).where(and(eq(members.workspaceId, actor.workspaceId), eq(members.userId, userId)));
    if (!m) throw notFound("member");
    if (m.role === "owner") {
      const [o] = await tx.select({ n: count() }).from(members).where(and(eq(members.workspaceId, actor.workspaceId), eq(members.role, "owner")));
      if ((o?.n ?? 0) <= 1) throw conflict("last_owner", "the last owner can't leave or be removed");
    }
    await tx.delete(members).where(and(eq(members.workspaceId, actor.workspaceId), eq(members.userId, userId)));
    const here = tx.select({ id: projects.id }).from(projects).where(eq(projects.workspaceId, actor.workspaceId));
    await tx.delete(projectMembers).where(and(eq(projectMembers.userId, userId), inArray(projectMembers.projectId, here)));
    await revokeInvitesBy(tx, actor.workspaceId, userId, actor.userId, now, userId === actor.userId ? "inviter left" : "inviter removed");
    const keys = await tx
      .update(agentKeys)
      .set({ revokedAt: now })
      .where(and(eq(agentKeys.workspaceId, actor.workspaceId), eq(agentKeys.createdBy, userId), isNull(agentKeys.revokedAt)))
      .returning({ keyId: agentKeys.keyId });
    if (keys.length) {
      const live = await tx.select().from(agentRuns).where(and(inArray(agentRuns.agentKeyId, keys.map((k) => k.keyId)), isNull(agentRuns.endedAt)));
      for (const run of live) await endRun(tx, actor, run, "revoked", now);
    }
    await logMember(tx, actor.workspaceId, actor.userId, "delete", { userId, role: m.role }, null, now);
    await notifyAccess(tx, userId);
  });
}

export function workspacesRoutes(deps: AppDeps) {
  const { db, env } = deps;
  const now = deps.now ?? (() => new Date());
  const origin = env.WEB_ORIGIN.replace(/\/$/, "");
  const app = new Hono<AppEnv>();
  const person = requireActor(deps, { userOnly: true });
  const signedIn = requireSession(deps);
  for (const p of ["/current", "/current/*"]) app.use(p, person);

  const user = (a: AppEnv["Variables"]["actor"]): UserActor => {
    if (a.type !== "user") throw forbidden();
    return a;
  };
  const owner = (a: AppEnv["Variables"]["actor"]): UserActor => {
    const u = user(a);
    if (u.role !== "owner") throw forbidden("only owners manage the workspace");
    return u;
  };

  /** Hosted mode: make another workspace you own, and switch this session to it. */
  app.post("/", signedIn, async (c) => {
    if (!env.JADE_HOSTED) return c.json({ error: "not_hosted" }, 403);
    const body = await parseBody(c, CreateWorkspaceBody, { optional: true });
    const key = `signup:${clientKey(c, env.TRUSTED_PROXY_CIDRS)}`;
    const wait = deps.signupLimiter.take(key);
    if (wait > 0) {
      c.header("Retry-After", String(wait));
      return c.json({ error: "signup_limit" }, 429);
    }
    const { userId, sessionId } = c.var.who;
    try {
      const ws = await db.transaction(async (tx) => {
        const [u] = await tx.select({ name: users.name }).from(users).where(eq(users.id, userId));
        const created = await createWorkspaceFor(tx, userId, body.name ?? defaultWorkspaceName(u?.name ?? ""), now());
        await tx.update(sessions).set({ activeWorkspaceId: created.id }).where(eq(sessions.id, sessionId));
        await notifyAccess(tx, userId);
        return created;
      });
      return c.json({ workspace: { id: ws.id, name: ws.name }, role: "owner" }, 201);
    } catch (err) {
      deps.signupLimiter.release(key);
      throw err;
    }
  });

  /** The active workspace: name, your role, seats (for billing, Task 27) and its owners. */
  app.get("/current", async (c) => {
    const actor = user(c.var.actor);
    const [ws] = await db.select().from(workspaces).where(eq(workspaces.id, actor.workspaceId));
    if (!ws) throw notFound("workspace");
    const owners = await db
      .select({ id: users.id, name: users.name, email: users.email })
      .from(members)
      .innerJoin(users, eq(users.id, members.userId))
      .where(and(eq(members.workspaceId, actor.workspaceId), eq(members.role, "owner")))
      .orderBy(asc(members.createdAt));
    return c.json({ id: ws.id, name: ws.name, createdAt: ws.createdAt.toISOString(), role: actor.role, seats: await seatCount(db, actor.workspaceId), owners, hosted: env.JADE_HOSTED });
  });

  app.patch("/current", async (c) => {
    const actor = owner(c.var.actor);
    const { name } = await parseBody(c, RenameWorkspaceBody);
    const [ws] = await db.update(workspaces).set({ name }).where(eq(workspaces.id, actor.workspaceId)).returning();
    return c.json({ id: ws!.id, name: ws!.name });
  });

  /** Everyone in the workspace (any member may look). */
  app.get("/current/members", async (c) => {
    const actor = user(c.var.actor);
    const rows = await db
      .select({ userId: users.id, name: users.name, email: users.email, role: members.role, joinedAt: members.createdAt })
      .from(members)
      .innerJoin(users, eq(users.id, members.userId))
      .where(eq(members.workspaceId, actor.workspaceId))
      .orderBy(asc(members.createdAt), asc(users.id));
    return c.json({ members: rows.map((r) => ({ ...r, joinedAt: r.joinedAt.toISOString(), you: r.userId === actor.userId })), seats: await seatCount(db, actor.workspaceId) });
  });

  app.patch("/current/members/:userId", async (c) => {
    const actor = owner(c.var.actor);
    const userId = c.req.param("userId");
    if (!isUuid(userId)) throw notFound("member");
    const { role } = await parseBody(c, RoleBody);
    const row = await db.transaction(async (tx) => {
      await lockWorkspace(tx, actor.workspaceId);
      const [m] = await tx.select().from(members).where(and(eq(members.workspaceId, actor.workspaceId), eq(members.userId, userId)));
      if (!m) throw notFound("member");
      if (m.role === role) return m;
      // Free is for one person (Task 27): giving someone more access there is refused (it can't buy back writes).
      await assertRoleChangeAllowed(tx, actor.workspaceId, m.role, role);
      if (m.role === "owner") {
        const [o] = await tx.select({ n: count() }).from(members).where(and(eq(members.workspaceId, actor.workspaceId), eq(members.role, "owner")));
        if ((o?.n ?? 0) <= 1) throw conflict("last_owner", "the last owner can't be demoted");
      }
      const [u] = await tx.update(members).set({ role }).where(and(eq(members.workspaceId, actor.workspaceId), eq(members.userId, userId))).returning();
      // Only owners invite: someone who stops being one loses the invites they sent.
      if (m.role === "owner") await revokeInvitesBy(tx, actor.workspaceId, userId, actor.userId, now(), "inviter no longer an owner");
      await logMember(tx, actor.workspaceId, actor.userId, "update", { userId, role: m.role }, { userId, role }, now());
      await notifyAccess(tx, userId);
      return u!;
    });
    // Team bills seats: Razorpay's quantity follows (in this request; the worker retries a failure).
    await syncSeats(db, deps.billing, actor.workspaceId, now());
    return c.json({ userId: row.userId, role: row.role });
  });

  /** An owner removes someone (themselves too, unless they are the last owner). */
  app.delete("/current/members/:userId", async (c) => {
    const actor = owner(c.var.actor);
    const userId = c.req.param("userId");
    if (!isUuid(userId)) throw notFound("member");
    await removeMember(db, actor, userId, now());
    await syncSeats(db, deps.billing, actor.workspaceId, now());
    return c.body(null, 204);
  });

  /** Leave the active workspace (not as its last owner). The session moves to another workspace of yours, or none. */
  app.post("/current/leave", async (c) => {
    const actor = user(c.var.actor);
    await removeMember(db, actor, actor.userId, now());
    await syncSeats(db, deps.billing, actor.workspaceId, now());
    return c.body(null, 204);
  });

  /** Open invites (not accepted, not revoked), expired ones included with state "expired". Owners only. */
  app.get("/current/invites", async (c) => {
    const actor = owner(c.var.actor);
    const rows = await db
      .select({ i: invites, inviter: users.name })
      .from(invites)
      .leftJoin(users, eq(users.id, invites.invitedBy))
      .where(and(eq(invites.workspaceId, actor.workspaceId), isNull(invites.acceptedAt), isNull(invites.revokedAt)))
      .orderBy(asc(invites.createdAt));
    const t = now();
    return c.json({ invites: rows.map((r) => inviteView(r.i, r.inviter, t)) });
  });

  /** Gives the invite a new token and seven more days, then emails the link. */
  async function sendInvite(actor: UserActor, row: InviteRow, token: string) {
    const [ws] = await db.select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, actor.workspaceId));
    const [me] = await db.select({ name: users.name }).from(users).where(eq(users.id, actor.userId));
    await deps.email!.send(inviteEmail({ to: row.email, inviter: me?.name ?? "Someone", workspace: ws?.name ?? "a workspace", url: `${origin}/invite/${token}`, expiresAt: row.expiresAt }));
  }

  /** Thrown inside the invite transactions when a cap is reached. */
  class InviteLimit extends Error {
    constructor(readonly wait: number, readonly server: boolean) {
      super("invite limit");
    }
  }
  const limitReply = (c: Context, err: InviteLimit) => {
    c.header("Retry-After", String(err.wait));
    return c.json({ error: err.server ? "invite_limit_server" : "invite_limit" }, 429);
  };

  /**
   * Invite an address as a member or viewer. One open invite per address: inviting again refreshes it (new link,
   * new role, seven more days). Someone already in the workspace is 409 already_member.
   */
  app.post("/current/invites", async (c) => {
    const actor = owner(c.var.actor);
    const { email, role } = await parseBody(c, InviteBody);
    if (!deps.email) return c.json({ error: "email_not_configured" }, 503);
    const token = newToken();
    const t = now();
    let sent: { row: InviteRow; fresh: boolean };
    try {
      sent = await db.transaction(async (tx) => {
      await lockWorkspace(tx, actor.workspaceId);
      const [already] = await tx
        .select({ id: users.id })
        .from(members)
        .innerJoin(users, eq(users.id, members.userId))
        .where(and(eq(members.workspaceId, actor.workspaceId), eq(users.email, email)));
      await assertStillOwner(tx, actor);
      if (already) throw conflict("already_member", "already in this workspace");
      // Free and Pro are for one person (Task 27): inviting anyone needs Team (402 plan_limit).
      await assertInviteAllowed(tx, actor.workspaceId);
      const w = await inviteWait(tx, actor.workspaceId, actor.userId, t);
      if (w.wait > 0) throw new InviteLimit(w.wait, w.server);
      const values = { role, tokenHash: secretHash(env.AGENT_KEY_PEPPER, "invite", token), expiresAt: new Date(t.getTime() + INVITE_MS), invitedBy: actor.userId };
      const [open] = await tx
        .update(invites)
        .set(values)
        .where(and(eq(invites.workspaceId, actor.workspaceId), eq(invites.email, email), isNull(invites.acceptedAt), isNull(invites.revokedAt)))
        .returning();
      const row = open ?? (await tx.insert(invites).values({ workspaceId: actor.workspaceId, email, createdAt: t, ...values }).returning())[0]!;
      await logMember(tx, actor.workspaceId, actor.userId, open ? "update" : "create", null, { email, role }, t, { type: "invite", id: row.id });
      await tx.insert(inviteSends).values({ workspaceId: actor.workspaceId, invitedBy: actor.userId, inviteId: row.id, createdAt: t });
      return { row, fresh: !open };
      });
    } catch (err) {
      if (err instanceof InviteLimit) return limitReply(c, err);
      throw err;
    }
    const { row, fresh } = sent;
    try {
      await sendInvite(actor, row, token);
    } catch (err) {
      console.error(`email: invite not sent name=${(err as Error).name}`);
      return c.json({ error: "email_failed", invite: inviteView(row, null, t) }, 502);
    }
    return c.json({ invite: inviteView(row, null, t) }, fresh ? 201 : 200);
  });

  app.post("/current/invites/:id/resend", async (c) => {
    const actor = owner(c.var.actor);
    const id = c.req.param("id");
    if (!isUuid(id)) throw notFound("invite");
    if (!deps.email) return c.json({ error: "email_not_configured" }, 503);
    const token = newToken();
    const t = now();
    let row: InviteRow;
    try {
      row = await db.transaction(async (tx) => {
        await lockWorkspace(tx, actor.workspaceId);
        const [open] = await tx
          .select()
          .from(invites)
          .where(and(eq(invites.id, id), eq(invites.workspaceId, actor.workspaceId), isNull(invites.acceptedAt), isNull(invites.revokedAt)));
        await assertStillOwner(tx, actor);
        if (!open) throw notFound("invite");
        await assertInviteAllowed(tx, actor.workspaceId);
        const w = await inviteWait(tx, actor.workspaceId, actor.userId, t);
        if (w.wait > 0) throw new InviteLimit(w.wait, w.server);
        const [updated] = await tx
          .update(invites)
          .set({ tokenHash: secretHash(env.AGENT_KEY_PEPPER, "invite", token), expiresAt: new Date(t.getTime() + INVITE_MS), invitedBy: actor.userId })
          .where(eq(invites.id, id))
          .returning();
        await tx.insert(inviteSends).values({ workspaceId: actor.workspaceId, invitedBy: actor.userId, inviteId: id, createdAt: t });
        return updated!;
      });
    } catch (err) {
      if (err instanceof InviteLimit) return limitReply(c, err);
      throw err;
    }
    try {
      await sendInvite(actor, row, token);
    } catch (err) {
      console.error(`email: invite not sent name=${(err as Error).name}`);
      return c.json({ error: "email_failed" }, 502);
    }
    return c.json({ invite: inviteView(row, null, t) });
  });

  app.delete("/current/invites/:id", async (c) => {
    const actor = owner(c.var.actor);
    const id = c.req.param("id");
    if (!isUuid(id)) throw notFound("invite");
    const t = now();
    const [row] = await db
      .update(invites)
      .set({ revokedAt: t })
      .where(and(eq(invites.id, id), eq(invites.workspaceId, actor.workspaceId), isNull(invites.acceptedAt), isNull(invites.revokedAt)))
      .returning();
    if (!row) throw notFound("invite");
    await logMember(db, actor.workspaceId, actor.userId, "delete", { email: row.email, role: row.role }, null, t, { type: "invite", id: row.id });
    return c.body(null, 204);
  });

  return app;
}
