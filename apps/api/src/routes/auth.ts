import { randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { Context } from "hono";
import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { syncSeats } from "../billing/seats.js";
import { completeSignIn, inviteByToken, inviteState, normalEmail, type SignInOutcome, workspacesOf } from "../auth/accounts.js";
import { checkCode, CODE_RESEND_MS, CODES_PER_HOUR, dropCode, issueCode, requesterHash } from "../auth/codes.js";
import { createGoogle, GoogleError } from "../auth/google.js";
import { requireSession } from "../auth/middleware.js";
import { AuthError, createPasswordProvider, type AuthProvider } from "../auth/provider.js";
import { newToken } from "../auth/secrets.js";
import { COOKIE, endAllSessions, endSession, notifyAccess, startSession } from "../auth/sessions.js";
import type { AppDeps, AppEnv } from "../auth/types.js";
import { members, sessions, userIdentities, users, workspaces } from "../db/schema.js";
import { codeEmail, noAccountEmail } from "../email/templates.js";
import { clientKey } from "../net/clientIp.js";
import { createRateLimiter } from "../net/rateLimit.js";

/** Sign-in codes asked for per client address per hour. */
export const CODES_PER_IP_PER_HOUR = 20;
/** Code checks per client address per 10 minutes (on top of the 5 tries each code has). */
export const VERIFIES_PER_IP = 30;

const EmailField = z.string().trim().max(254).pipe(z.email()).transform(normalEmail);
const InviteField = z.string().max(64).optional();
const StartBody = z.object({ email: EmailField, invite: InviteField });
const VerifyBody = z.object({ email: EmailField, code: z.string().max(20), invite: InviteField });
export const MeBody = z.object({ name: z.string().trim().min(1).max(200) }).strict();
export const SwitchBody = z.object({ workspaceId: z.uuid() }).strict();
export { StartBody as EmailStartBody, VerifyBody as EmailVerifyBody };

/**
 * The browser a sign-in code was asked for from (Task 26 fix 2): a random 128-bit value in a short-lived cookie.
 * A code can only be checked from that same browser, whatever network it is on by then.
 */
const CODE_COOKIE = "jade_code";
const CODE_COOKIE_S = 15 * 60;
const CODE_COOKIE_RE = /^[A-Za-z0-9_-]{22}$/;

/** The short-lived cookie that carries PKCE verifier, state and nonce through Google's redirect. */
const OAUTH_COOKIE = "jade_oauth";
const OAUTH_MS = 10 * 60_000;

/** Google is offered only when both values are set. */
export const googleConfigured = (env: AppDeps["env"]) => !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);

export function authRoutes(deps: AppDeps, provider: AuthProvider = createPasswordProvider(deps.db)) {
  const { db, env } = deps;
  const now = deps.now ?? (() => new Date());
  const limiter = createRateLimiter({ max: 5, windowMs: 60_000, now });
  const codeIpLimiter = createRateLimiter({ max: CODES_PER_IP_PER_HOUR, windowMs: 3_600_000, now });
  const verifyIpLimiter = createRateLimiter({ max: VERIFIES_PER_IP, windowMs: 600_000, now });
  const https = env.WEB_ORIGIN.startsWith("https");
  // __Host-: Secure, path "/", no Domain, so a sibling subdomain can't plant one (https only, so dev uses the plain name).
  const oauthCookie = https ? `__Host-${OAUTH_COOKIE}` : OAUTH_COOKIE;
  const codeCookie = https ? `__Host-${CODE_COOKIE}` : CODE_COOKIE;
  // Per address and network: one code a minute, five an hour. Networks only loosen these, never fail a sign-in.
  const resendLimiter = createRateLimiter({ max: 1, windowMs: CODE_RESEND_MS, now });
  const hourLimiter = createRateLimiter({ max: CODES_PER_HOUR, windowMs: 3_600_000, now });
  const origin = env.WEB_ORIGIN.replace(/\/$/, "");
  const google = googleConfigured(env)
    ? createGoogle({
        clientId: env.GOOGLE_CLIENT_ID!,
        clientSecret: env.GOOGLE_CLIENT_SECRET!,
        redirectUri: `${origin}/api/v1/auth/google/callback`,
        nodeEnv: env.NODE_ENV,
        now,
        resolve: deps.outbound?.resolve,
        transport: deps.outbound?.transport,
      })
    : null;
  const signedIn = requireSession(deps);
  const app = new Hono<AppEnv>();
  const ipOf = (c: Context) => clientKey(c, env.TRUSTED_PROXY_CIDRS);
  const tooMany = (c: Context, wait: number, error = "rate_limited") => {
    c.header("Retry-After", String(wait));
    return c.json({ error }, 429);
  };
  const signupKey = (c: Context) => `signup:${ipOf(c)}`;
  const signInOpts = (c: Context, inviteToken: string | null | undefined) => ({
    hosted: env.JADE_HOSTED,
    pepper: env.AGENT_KEY_PEPPER,
    now: now(),
    inviteToken,
    reserveWorkspace: () => deps.signupLimiter.take(signupKey(c)) === 0,
    releaseWorkspace: () => deps.signupLimiter.release(signupKey(c)),
  });

  /** Public: which sign-in methods this server offers, and whether anyone may sign up. Nothing secret. */
  app.get("/config", (c) =>
    c.json({ hosted: env.JADE_HOSTED, methods: { password: true, email: deps.email !== null, google: google !== null } }),
  );

  app.post("/login", async (c) => {
    const key = `login:${ipOf(c)}`;
    const wait = limiter.take(key); // reserve before any async work so parallel requests can't slip past
    if (wait > 0) return tooMany(c, wait, "too_many_attempts");
    try {
      const { userId } = await provider.complete(c);
      limiter.release(key);
      await startSession(c, { db, webOrigin: env.WEB_ORIGIN, now }, userId);
      return c.body(null, 204);
    } catch (e) {
      if (!(e instanceof AuthError)) {
        limiter.release(key);
        throw e;
      }
      return c.json({ error: "invalid_credentials" }, 401);
    }
  });

  /** Ends only this browser's session. */
  app.post("/logout", async (c) => {
    await endSession(c, db);
    return c.body(null, 204);
  });

  /** "Sign out everywhere": every session of this person, this one included. */
  app.post("/logout-all", signedIn, async (c) => {
    await endAllSessions(db, c.var.who.userId);
    deleteCookie(c, COOKIE, { path: "/", secure: https, httpOnly: true, sameSite: "Lax" });
    return c.body(null, 204);
  });

  app.get("/me", signedIn, async (c) => {
    const { userId, actor } = c.var.who;
    const [u] = await db.select().from(users).where(eq(users.id, userId));
    if (!u) return c.json({ error: "unauthorized" }, 401);
    const list = await workspacesOf(db, userId);
    const active = actor ? list.find((w) => w.id === actor.workspaceId) : undefined;
    const ids = await db.select({ provider: userIdentities.provider, email: userIdentities.email }).from(userIdentities).where(eq(userIdentities.userId, userId));
    return c.json({
      user: { id: u.id, name: u.name, email: u.email, emailVerified: u.emailVerifiedAt !== null },
      workspace: active ? { id: active.id, name: active.name } : null,
      role: actor?.role ?? null,
      workspaces: list,
      signIn: { password: u.passwordHash !== null, google: ids.filter((i) => i.provider === "google").map((i) => i.email), email: deps.email !== null && u.email !== null },
      hosted: env.JADE_HOSTED,
      /** Runs this server (Task 27: Settings → Admin on a hosted server). */
      serverAdmin: u.isServerAdmin,
    });
  });

  /** Your own name (Settings → Account). */
  app.patch("/me", signedIn, async (c) => {
    const parsed = MeBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "invalid_body", issues: parsed.error.issues.map((i) => i.path.join(".")) }, 400);
    const [u] = await db.update(users).set({ name: parsed.data.name }).where(eq(users.id, c.var.who.userId)).returning();
    return c.json({ user: { id: u!.id, name: u!.name, email: u!.email } });
  });

  /** Switch this session to another workspace you belong to (anything else is 404). Other tabs reload. */
  app.post("/workspace", signedIn, async (c) => {
    const parsed = SwitchBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "not_found" }, 404);
    const { userId, sessionId } = c.var.who;
    const [m] = await db
      .select({ id: workspaces.id, name: workspaces.name, role: members.role })
      .from(members)
      .innerJoin(workspaces, eq(workspaces.id, members.workspaceId))
      .where(and(eq(members.userId, userId), eq(members.workspaceId, parsed.data.workspaceId)));
    if (!m) return c.json({ error: "not_found" }, 404);
    await db.update(sessions).set({ activeWorkspaceId: m.id }).where(eq(sessions.id, sessionId));
    await notifyAccess(db, userId);
    return c.json({ workspace: { id: m.id, name: m.name }, role: m.role });
  });

  /**
   * Email me a code. Always 204 for a well-formed address, account or not, so the answer never says who has an
   * account. Hosted servers (and an address with an account, or with an open invite in hand) get the code; a
   * self-hosted server sends an address it doesn't know a plain "no account here" note instead.
   */
  app.post("/email/start", async (c) => {
    const parsed = StartBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "invalid_body", issues: parsed.error.issues.map((i) => i.path.join(".")) }, 400);
    const sender = deps.email;
    if (!sender) return c.json({ error: "email_not_configured" }, 503);
    const ipWait = codeIpLimiter.take(`code:${ipOf(c)}`);
    if (ipWait > 0) return tooMany(c, ipWait);
    const { email, invite } = parsed.data;
    const pairKey = `${email}|${ipOf(c)}`;
    const w1 = resendLimiter.take(pairKey);
    if (w1 > 0) return tooMany(c, w1);
    const w2 = hourLimiter.take(pairKey);
    if (w2 > 0) {
      resendLimiter.release(pairKey);
      return tooMany(c, w2);
    }
    const giveBack = () => {
      resendLimiter.release(pairKey);
      hourLimiter.release(pairKey);
    };
    // This browser's code cookie: kept if it has one, so a resend stays checkable here.
    const had = getCookie(c, codeCookie);
    const browser = had && CODE_COOKIE_RE.test(had) ? had : randomBytes(16).toString("base64url");
    const issued = await issueCode(db, email, requesterHash(env.AGENT_KEY_PEPPER, browser), env.AGENT_KEY_PEPPER, now());
    if (!issued.ok) {
      giveBack();
      return tooMany(c, issued.retryAfter);
    }
    let canSignIn = env.JADE_HOSTED;
    if (!canSignIn) {
      const [u] = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
      const inv = invite ? await inviteByToken(db, env.AGENT_KEY_PEPPER, invite) : null;
      canSignIn = !!u || (inv !== null && inv.email === email && inviteState(inv, now()) === "open");
    }
    try {
      await sender.send(canSignIn ? codeEmail(email, issued.code) : noAccountEmail(email, env.WEB_ORIGIN));
    } catch (err) {
      await dropCode(db, issued.id);
      giveBack();
      console.error(`email: sign-in code not sent name=${(err as Error).name}`);
      return c.json({ error: "email_failed" }, 502);
    }
    setCookie(c, codeCookie, browser, { httpOnly: true, secure: https, sameSite: "Strict", path: "/", maxAge: CODE_COOKIE_S });
    return c.body(null, 204);
  });

  /** Check the code and sign in (or, on a hosted server, sign up). */
  app.post("/email/verify", async (c) => {
    const parsed = VerifyBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "invalid_body", issues: parsed.error.issues.map((i) => i.path.join(".")) }, 400);
    const code = parsed.data.code.replace(/[\s-]/g, "");
    if (!/^\d{6}$/.test(code)) return c.json({ error: "invalid_body", issues: ["code"] }, 400);
    const wait = verifyIpLimiter.take(`verify:${ipOf(c)}`);
    if (wait > 0) return tooMany(c, wait);
    const { email, invite } = parsed.data;
    const browser = getCookie(c, codeCookie);
    // No code cookie: this browser never asked for a code (or it was cleared). Nothing to check against.
    if (!browser || !CODE_COOKIE_RE.test(browser)) return c.json({ error: "no_code_here" }, 401);
    const check = await checkCode(db, email, requesterHash(env.AGENT_KEY_PEPPER, browser), code, env.AGENT_KEY_PEPPER, now());
    if (!check.ok && check.reason === "locked") return c.json({ error: "too_many_failed_codes" }, 429);
    if (!check.ok) return c.json(check.reason === "invalid" ? { error: "invalid_code", triesLeft: check.triesLeft } : { error: "code_expired" }, 401);
    deleteCookie(c, codeCookie, { path: "/", secure: https, httpOnly: true, sameSite: "Strict" });
    const out = await completeSignIn(db, { kind: "email", email }, signInOpts(c, invite));
    if (!out.ok) return signInRefusal(c, out);
    if (out.invite === "accepted" && out.workspaceId) await syncSeats(db, deps.billing, out.workspaceId, now());
    await startSession(c, { db, webOrigin: env.WEB_ORIGIN, now }, out.userId, { workspaceId: out.workspaceId });
    return c.json({ created: out.created, invite: out.invite, next: nextPath(out) });
  });

  /** Sends the browser to Google. Only fixed destinations come back: never a URL from the query. */
  app.get("/google/start", (c) => {
    if (!google) return c.redirect(`${origin}/signin?error=google_unavailable`, 302);
    const invite = c.req.query("invite");
    const state = newToken();
    const nonce = newToken();
    const verifier = newToken();
    const value = Buffer.from(JSON.stringify({ s: state, n: nonce, v: verifier, i: invite && /^[A-Za-z0-9_-]{43}$/.test(invite) ? invite : null })).toString("base64url");
    setCookie(c, oauthCookie, value, { httpOnly: true, secure: https, sameSite: "Lax", path: "/", maxAge: OAUTH_MS / 1000 });
    const hint = c.req.query("hint");
    return c.redirect(google.authUrl({ state, nonce, verifier, loginHint: hint && hint.length <= 254 && hint.includes("@") ? hint : undefined }), 302);
  });

  app.get("/google/callback", async (c) => {
    const raw = getCookie(c, oauthCookie);
    deleteCookie(c, oauthCookie, { path: "/", secure: https, httpOnly: true, sameSite: "Lax" });
    type Saved = { s?: unknown; n?: unknown; v?: unknown; i?: unknown };
    let saved: Saved | null;
    try {
      saved = raw ? (JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as Saved) : null;
    } catch {
      saved = null;
    }
    const invite = typeof saved?.i === "string" ? saved.i : null;
    const fail = (error: string) => c.redirect(invite ? `${origin}/invite/${invite}?error=${error}` : `${origin}/signin?error=${error}`, 302);
    if (!google) return fail("google_unavailable");
    if (c.req.query("error")) return fail("google_cancelled");
    const state = c.req.query("state") ?? "";
    const code = c.req.query("code") ?? "";
    if (!saved || typeof saved.s !== "string" || typeof saved.n !== "string" || typeof saved.v !== "string") return fail("google_failed");
    if (!state || !sameText(state, saved.s) || !code || code.length > 2048) return fail("google_failed");
    let claims;
    try {
      claims = await google.complete(code, saved.v, saved.n);
    } catch (err) {
      if (!(err instanceof GoogleError)) throw err;
      console.error(`google sign-in refused: ${err.message}`);
      return fail(err.message === "email_not_verified" ? "google_unverified" : "google_failed");
    }
    const out = await completeSignIn(db, { kind: "google", ...claims }, signInOpts(c, invite));
    if (!out.ok) return fail(out.error);
    if (out.invite === "accepted" && out.workspaceId) await syncSeats(db, deps.billing, out.workspaceId, now());
    await startSession(c, { db, webOrigin: env.WEB_ORIGIN, now }, out.userId, { workspaceId: out.workspaceId });
    if (invite && out.invite !== "accepted") return c.redirect(`${origin}/invite/${invite}`, 302);
    return c.redirect(`${origin}${nextPath(out)}`, 302);
  });

  return app;
}

/** Where the web app goes after a sign-in: onboarding for a new workspace, else Today. */
const nextPath = (out: Extract<SignInOutcome, { ok: true }>) => (out.created ? "/onboarding" : "/today");

function signInRefusal(c: Context, out: Extract<SignInOutcome, { ok: false }>) {
  if (out.error === "signup_limit") return c.json({ error: "signup_limit" }, 429);
  if (out.error === "setup_needed") return c.json({ error: "setup_needed" }, 503);
  if (out.error === "invite_invalid") return c.json({ error: "invite_invalid" }, 410);
  return c.json({ error: "no_account" }, 401);
}

function sameText(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  if (x.length !== y.length) return false;
  let d = 0;
  for (let i = 0; i < x.length; i++) d |= x[i]! ^ y[i]!;
  return d === 0;
}
