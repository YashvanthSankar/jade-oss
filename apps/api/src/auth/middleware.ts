import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { verifyAgentKey } from "../agents/keys.js";
import { touchAgent } from "../ops/runActions.js";
import { deleteCookie, getCookie } from "hono/cookie";
import type { Actor } from "@jade/core";
import { members, sessions } from "../db/schema.js";
import { COOKIE, SESSION_MS, SLIDE_AFTER_MS, clearLegacyCookie, cookieOpts, hashToken, setCookie } from "./sessions.js";
import type { Db } from "../db/client.js";
import type { AppDeps, AppEnv, SignedIn } from "./types.js";

export type UserActor = Extract<Actor, { type: "user" }>;

/** The request header the web app sends with the workspace its page shows (Task 26). */
export const WORKSPACE_HEADER = "x-jade-workspace";

/**
 * The membership a session works in (Task 26): the session's active workspace if the person is still a member
 * there, else their earliest membership (members.created_at, then workspace id, so the choice is deterministic).
 * Null when they belong to no workspace.
 */
export async function activeMembership(db: Db, userId: string, preferred: string | null) {
  const [m] = await db
    .select({ workspaceId: members.workspaceId, role: members.role })
    .from(members)
    .where(eq(members.userId, userId))
    .orderBy(...(preferred ? [sql`(${members.workspaceId} = ${preferred}) desc`] : []), asc(members.createdAt), asc(members.workspaceId))
    .limit(1);
  return m ?? null;
}

/**
 * The session behind a cookie token, if it is live: its row, the person, and the user actor for the session's
 * active workspace with the CURRENT role, re-checked on every call (so removal or a role change applies at once).
 * `actor` is null when the person belongs to no workspace; the session stays valid. When the active workspace had to
 * fall back (left, removed, or never set), the session row is updated. An expired session is deleted.
 * Shared by the cookie middleware and the WebSocket (upgrade and re-check).
 */
export async function sessionActor(db: Db, token: string, now: Date) {
  const [session] = await db.select().from(sessions).where(eq(sessions.tokenHash, hashToken(token))).limit(1);
  if (!session) return null;
  if (session.expiresAt <= now) {
    await db.delete(sessions).where(eq(sessions.id, session.id));
    return null;
  }
  const m = await activeMembership(db, session.userId, session.activeWorkspaceId);
  const active = m?.workspaceId ?? null;
  if (active !== session.activeWorkspaceId) {
    // Only if nobody switched it meanwhile: a concurrent switch wins.
    const was = session.activeWorkspaceId;
    await db
      .update(sessions)
      .set({ activeWorkspaceId: active })
      .where(and(eq(sessions.id, session.id), was === null ? isNull(sessions.activeWorkspaceId) : eq(sessions.activeWorkspaceId, was)));
    session.activeWorkspaceId = active;
  }
  const actor: UserActor | null = m ? { type: "user", userId: session.userId, workspaceId: m.workspaceId, role: m.role as UserActor["role"] } : null;
  return { session, userId: session.userId, actor };
}

/**
 * The session behind the request's cookie, renewed as it is used, or the 401 to answer. Shared by requireSession and
 * requireUser.
 */
async function resolveSession(c: Context<AppEnv>, { db, env, now = () => new Date() }: Pick<AppDeps, "db" | "env" | "now">): Promise<SignedIn | Response> {
  clearLegacyCookie(c, env.WEB_ORIGIN);
  const token = getCookie(c, COOKIE);
  if (!token) return c.json({ error: "unauthorized" }, 401);
  const t = now();
  const found = await sessionActor(db, token, t);
  if (!found) {
    // An unknown or expired token: clear it (Ruling 49), so a stale cookie doesn't keep "/" redirecting to /today.
    deleteCookie(c, COOKIE, { path: "/", secure: env.WEB_ORIGIN.startsWith("https"), httpOnly: true, sameSite: "Lax" });
    return c.json({ error: "unauthorized" }, 401);
  }
  if (t.getTime() - found.session.lastSeenAt.getTime() > SLIDE_AFTER_MS) {
    const expiresAt = new Date(t.getTime() + SESSION_MS);
    await db.update(sessions).set({ lastSeenAt: t, expiresAt }).where(and(eq(sessions.id, found.session.id)));
    setCookie(c, COOKIE, token, cookieOpts(env.WEB_ORIGIN, expiresAt));
  }
  return { userId: found.userId, sessionId: found.session.id, actor: found.actor };
}

/**
 * Requires a valid cookie session, with or without a workspace; sets c.var.who (Task 26: /auth/me, switching
 * workspace, accepting an invite and creating a workspace work with no workspace yet).
 */
export function requireSession(deps: Pick<AppDeps, "db" | "env" | "now">) {
  return createMiddleware<AppEnv>(async (c, next) => {
    const who = await resolveSession(c, deps);
    if (who instanceof Response) return who;
    c.set("who", who);
    if (who.actor) c.set("actor", who.actor);
    await next();
  });
}

/**
 * Requires a valid cookie session in a workspace; sets c.var.actor. No workspace → 403 no_workspace. When the
 * request says which workspace its page shows (X-Jade-Workspace) and the session now works in another one (a switch
 * in another tab, or removal), 409 workspace_changed: the page reloads instead of mixing two workspaces.
 */
export function requireUser(deps: Pick<AppDeps, "db" | "env" | "now">) {
  return createMiddleware<AppEnv>(async (c, next) => {
    const who = await resolveSession(c, deps);
    if (who instanceof Response) return who;
    c.set("who", who);
    if (!who.actor) return c.json({ error: "no_workspace" }, 403);
    const shown = c.req.header(WORKSPACE_HEADER);
    if (shown && shown !== who.actor.workspaceId) return c.json({ error: "workspace_changed" }, 409);
    c.set("actor", who.actor);
    await next();
  });
}

export const AGENT_REQUESTS_PER_MINUTE = 120;
const BEARER = /^Bearer\s/i;

/**
 * The one auth gate for data routes. A cookie session makes a user actor, an
 * `Authorization: Bearer jade_live_...` header makes an agent actor, and anything else is 401.
 * Both at once is 400 (ambiguous). Agents are rate-limited per key, and need `tasks:read` for reads
 * (the ops engine checks `tasks:write` for writes). With `userOnly`, agents get 403.
 */
export function requireActor(deps: AppDeps, opts: { userOnly?: boolean } = {}) {
  const limiter = deps.agentLimiter;
  const user = requireUser(deps);
  return createMiddleware<AppEnv>(async (c, next) => {
    const auth = c.req.header("authorization");
    const bearer = auth !== undefined && BEARER.test(auth);
    const cookie = getCookie(c, COOKIE);
    if (cookie && bearer) return c.json({ error: "ambiguous_credentials" }, 400);
    if (cookie || !bearer) return user(c, next); // no cookie and no Bearer: requireUser answers 401
    const actor = await verifyAgentKey(deps.db, auth, { pepper: deps.env.AGENT_KEY_PEPPER, now: deps.now });
    if (!actor) return c.json({ error: "unauthorized" }, 401);
    const wait = limiter.take(`agent:${actor.keyId}`);
    if (wait > 0) {
      c.header("Retry-After", String(wait));
      return c.json({ error: "rate_limited" }, 429);
    }
    if (opts.userOnly) return c.json({ error: "forbidden" }, 403);
    const read = c.req.method === "GET" || c.req.method === "HEAD";
    if (read && !actor.scopes.includes("tasks:read")) return c.json({ error: "forbidden" }, 403);
    // Every request with the key marks its live runs as seen (Task 25); task routes also renew that claim's lease.
    await touchAgent(deps.db, actor, null, (deps.now ?? (() => new Date()))());
    c.set("actor", actor);
    await next();
  });
}
