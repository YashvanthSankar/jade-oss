import { createHash, randomBytes } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { Db } from "../db/client.js";
import { sessions } from "../db/schema.js";

export const COOKIE = "jade_session";
/** The cookie's names under earlier names (Ruling 51). Not accepted; cleared when a request still carries one. */
export const LEGACY_COOKIES = ["stw_session"]; // rebrand:legacy=cookie
export const SESSION_MS = 30 * 24 * 3600 * 1000;
export const SLIDE_AFTER_MS = 24 * 3600 * 1000;

export const hashToken = (token: string): string => createHash("sha256").update(token).digest("hex");

function cookieOpts(webOrigin: string, expires: Date) {
  return {
    httpOnly: true,
    sameSite: "Lax" as const,
    path: "/",
    secure: webOrigin.startsWith("https"),
    maxAge: SESSION_MS / 1000,
    expires,
  };
}

/**
 * Provider-agnostic: after any sign-in, issue a NEW session (a fresh random token: no fixation) and its cookie. A
 * session the browser already had is ended first. `workspaceId` starts the session in that workspace (a new
 * sign-up's own, or the one an invite just joined); otherwise the earliest membership is used on first request.
 */
export async function startSession(
  c: Context,
  deps: { db: Db; webOrigin: string; now: () => Date },
  userId: string,
  opts: { workspaceId?: string | null } = {},
): Promise<void> {
  const previous = getCookie(c, COOKIE);
  if (previous) await deps.db.delete(sessions).where(eq(sessions.tokenHash, hashToken(previous)));
  const token = randomBytes(32).toString("base64url");
  const now = deps.now();
  const expiresAt = new Date(now.getTime() + SESSION_MS);
  await deps.db.insert(sessions).values({
    userId,
    tokenHash: hashToken(token),
    expiresAt,
    createdAt: now,
    lastSeenAt: now,
    activeWorkspaceId: opts.workspaceId ?? null,
  });
  setCookie(c, COOKIE, token, cookieOpts(deps.webOrigin, expiresAt));
}

/** The NOTIFY channel for "this person's access changed" (Task 26): the payload is a user id. */
export const ACCESS_CHANNEL = "jade_access";

/**
 * Tells the realtime hub to re-check this person's open sockets now (removed, role changed, switched workspace,
 * signed out everywhere), instead of at the next periodic re-check. Sent on commit when called inside a transaction.
 */
export async function notifyAccess(db: Pick<Db, "execute">, userId: string): Promise<void> {
  await db.execute(sql`select pg_notify(${ACCESS_CHANNEL}, ${userId})`);
}

/** "Sign out everywhere": every session this person has, on every device. */
export async function endAllSessions(db: Db, userId: string): Promise<void> {
  await db.delete(sessions).where(eq(sessions.userId, userId));
  await notifyAccess(db, userId);
}

/** Sign out: ends only this browser's session. */
export async function endSession(c: Context, db: Db): Promise<void> {
  const token = getCookie(c, COOKIE);
  if (token) {
    const gone = await db.delete(sessions).where(eq(sessions.tokenHash, hashToken(token))).returning({ userId: sessions.userId });
    if (gone[0]) await notifyAccess(db, gone[0].userId);
  }
  deleteCookie(c, COOKIE, { path: "/" });
  clearLegacyCookie(c, null);
}

/** Drops a pre-rename session cookie if the browser still sends one (one sign-in again is the cost of a rename). */
export function clearLegacyCookie(c: Context, webOrigin: string | null): void {
  for (const name of LEGACY_COOKIES) {
    if (getCookie(c, name) === undefined) continue;
    deleteCookie(c, name, { path: "/", secure: webOrigin?.startsWith("https") ?? false, httpOnly: true, sameSite: "Lax" });
  }
}

export { cookieOpts, setCookie };
