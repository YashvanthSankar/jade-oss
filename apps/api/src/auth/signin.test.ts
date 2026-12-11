import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { emailCodes, members, projects, sessions, userIdentities, users, workspaces } from "../db/schema.js";
import { codeEmail, inviteEmail } from "../email/templates.js";
import { createResendSender, EmailError, type EmailSender } from "../email/sender.js";
import { parseEnv } from "../env.js";
import { setExtraBlocked } from "../net/outbound.js";
import { cookieOf, makeApp, PEPPER } from "./auth.test-util.js";
import { COOKIE } from "./sessions.js";

/* eslint-disable @typescript-eslint/no-explicit-any */
type App = Awaited<ReturnType<typeof makeApp>>;
const apps: App[] = [];
const mk = async (o: Parameters<typeof makeApp>[0] = {}) => {
  const a = await makeApp(o);
  apps.push(a);
  return a;
};
afterAll(async () => {
  for (const a of apps) await a.h.close().catch(() => {});
});
const json = async (r: Response) => (r.status === 204 ? null : ((await r.json()) as any));
const me = async (a: App, cookie: string) => json(await a.req("/v1/auth/me", { cookie }));
/** A hosted app with the founder set up (sign-ups wait for setup). */
async function hosted(o: Parameters<typeof makeApp>[0] = {}) {
  const a = await mk({ hosted: true, ...o });
  const founder = cookieOf(await a.setup());
  return { a, founder };
}

describe("email codes: start", () => {
  it("answers 204 for any address and emails a six-digit code; only an HMAC is stored", async () => {
    const { a } = await hosted();
    for (const email of ["robin@example.com", "nobody@example.com"]) {
      const r = await a.req("/v1/auth/email/start", { body: { email } });
      expect(r.status).toBe(204);
      expect(await r.text()).toBe("");
    }
    const code = a.lastCode("nobody@example.com");
    expect(code).toMatch(/^\d{6}$/);
    const msg = a.outbox.at(-1)!;
    expect(msg.text).toBe(`Your Jade sign-in code: ${code.slice(0, 3)} ${code.slice(3)}. It works for 10 minutes. If you didn't ask for it, ignore this email.\n`);
    const rows = await a.h.db.select().from(emailCodes).where(eq(emailCodes.email, "nobody@example.com"));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.codeHash).toMatch(/^[0-9a-f]{64}$/);
    expect(rows[0]!.codeHash).not.toContain(code);
    expect(rows[0]!.expiresAt.getTime() - rows[0]!.createdAt.getTime()).toBe(10 * 60_000);
  });

  it("lowercases the address and refuses a malformed one", async () => {
    const { a } = await hosted();
    expect((await a.req("/v1/auth/email/start", { body: { email: "  Bea@Example.COM " } })).status).toBe(204);
    expect(a.lastCode("bea@example.com")).toMatch(/^\d{6}$/);
    expect((await a.req("/v1/auth/email/start", { body: { email: "not-an-email" } })).status).toBe(400);
    expect((await a.req("/v1/auth/email/start", { body: {} })).status).toBe(400);
  });

  it("one code a minute and five an hour per address, with Retry-After", async () => {
    const { a } = await hosted();
    const start = () => a.req("/v1/auth/email/start", { body: { email: "bea@example.com" } });
    expect((await start()).status).toBe(204);
    const again = await start();
    expect(again.status).toBe(429);
    expect(Number(again.headers.get("retry-after"))).toBe(60);
    for (let i = 0; i < 4; i++) {
      a.clock.t = new Date(a.clock.t.getTime() + 61_000);
      expect((await start()).status).toBe(204);
    }
    a.clock.t = new Date(a.clock.t.getTime() + 61_000);
    const sixth = await start();
    expect(sixth.status).toBe(429);
    expect(Number(sixth.headers.get("retry-after"))).toBeGreaterThan(60);
    a.clock.t = new Date(a.clock.t.getTime() + 3_600_000);
    expect((await start()).status).toBe(204);
  });

  it("20 codes an hour per client address", async () => {
    const { a } = await hosted();
    for (let i = 0; i < 20; i++) expect((await a.req("/v1/auth/email/start", { body: { email: `p${i}@example.com` } })).status).toBe(204);
    const r = await a.req("/v1/auth/email/start", { body: { email: "p20@example.com" } });
    expect(r.status).toBe(429);
    expect((await a.req("/v1/auth/email/start", { body: { email: "p21@example.com" }, ip: "198.51.100.4" })).status).toBe(204);
  });

  it("503 email_not_configured without a sender (production with no key), and the config says so", async () => {
    const a = await mk({ hosted: true, email: null });
    await a.setup();
    expect((await json(await a.req("/v1/auth/config"))).methods).toEqual({ password: true, email: false, google: false });
    const r = await a.req("/v1/auth/email/start", { body: { email: "bea@example.com" } });
    expect(r.status).toBe(503);
    expect((await json(r)).error).toBe("email_not_configured");
  });

  it("a failed send answers 502 email_failed and forgets the code", async () => {
    const failing: EmailSender = { kind: "resend", send: async () => Promise.reject(new EmailError("email provider answered 500")) };
    const a = await mk({ hosted: true, email: failing });
    await a.setup();
    const r = await a.req("/v1/auth/email/start", { body: { email: "bea@example.com" } });
    expect(r.status).toBe(502);
    expect(await a.h.db.select().from(emailCodes)).toHaveLength(0);
  });

  it("self-hosted: an unknown address gets a 'no account' note instead of a code, with the same 204", async () => {
    const a = await mk();
    await a.setup();
    const r = await a.req("/v1/auth/email/start", { body: { email: "stranger@example.com" } });
    expect(r.status).toBe(204);
    const msg = a.outbox.at(-1)!;
    expect(msg.to).toBe("stranger@example.com");
    expect(msg.subject).toBe("Signing in to Jade");
    expect(msg.text).not.toMatch(/\d{3} \d{3}/);
    expect(() => a.lastCode("stranger@example.com")).toThrow();
    // Any guess fails; no account is made.
    const v = await a.req("/v1/auth/email/verify", { body: { email: "stranger@example.com", code: "123456" } });
    expect(v.status).toBe(401);
    expect(await a.h.db.select().from(users).where(eq(users.email, "stranger@example.com"))).toHaveLength(0);
  });
});

describe("email codes: verify", () => {
  it("hosted: a new address makes the account, '<First name>'s workspace', an owner membership and an empty Inbox", async () => {
    const { a } = await hosted();
    const r = await a.codeSignIn("sam.lee@example.com");
    expect(r.status).toBe(200);
    expect(await json(r)).toEqual({ created: true, invite: null, next: "/onboarding" });
    const cookie = cookieOf(r);
    const m = await me(a, cookie);
    expect(m.user).toMatchObject({ name: "sam.lee", email: "sam.lee@example.com", emailVerified: true });
    expect(m.workspace.name).toBe("sam.lee's workspace");
    expect(m.role).toBe("owner");
    expect(m.workspaces).toEqual([{ id: m.workspace.id, name: "sam.lee's workspace", role: "owner" }]);
    const ps = await a.h.db.select().from(projects).where(eq(projects.workspaceId, m.workspace.id));
    expect(ps.map((p) => p.key)).toEqual(["INB"]);
    const boot = await json(await a.req("/v1/bootstrap", { cookie }));
    expect(boot.tasks).toEqual([]);
  });

  it("an existing account (the founder's, made by setup) signs in by code: same user, no new workspace", async () => {
    const { a } = await hosted();
    const before = await a.h.db.select().from(workspaces);
    const r = await a.codeSignIn("robin@example.com");
    expect(await json(r)).toMatchObject({ created: false, next: "/today" });
    expect((await me(a, cookieOf(r))).user.name).toBe("Robin");
    expect(await a.h.db.select().from(workspaces)).toHaveLength(before.length);
  });

  it("five wrong tries kill the code, even the right one after; triesLeft counts down", async () => {
    const { a } = await hosted();
    await a.req("/v1/auth/email/start", { body: { email: "bea@example.com" } });
    const right = a.lastCode("bea@example.com");
    const wrong = right === "000000" ? "111111" : "000000";
    for (const left of [4, 3, 2, 1]) {
      const r = await a.req("/v1/auth/email/verify", { body: { email: "bea@example.com", code: wrong } });
      expect(r.status).toBe(401);
      expect(await json(r)).toEqual({ error: "invalid_code", triesLeft: left });
    }
    expect(await json(await a.req("/v1/auth/email/verify", { body: { email: "bea@example.com", code: wrong } }))).toEqual({ error: "code_expired" });
    const late = await a.req("/v1/auth/email/verify", { body: { email: "bea@example.com", code: right } });
    expect(late.status).toBe(401);
    expect((await json(late)).error).toBe("code_expired");
  });

  it("a code works for 10 minutes, once, and only the newest code for the address counts", async () => {
    const { a } = await hosted();
    const email = "bea@example.com";
    await a.req("/v1/auth/email/start", { body: { email } });
    const first = a.lastCode(email);
    a.clock.t = new Date(a.clock.t.getTime() + 10 * 60_000 + 1);
    expect((await json(await a.req("/v1/auth/email/verify", { body: { email, code: first } }))).error).toBe("code_expired");
    await a.req("/v1/auth/email/start", { body: { email } });
    const second = a.lastCode(email);
    a.clock.t = new Date(a.clock.t.getTime() + 61_000);
    await a.req("/v1/auth/email/start", { body: { email } });
    const third = a.lastCode(email);
    if (second !== third) expect((await a.req("/v1/auth/email/verify", { body: { email, code: second } })).status).toBe(401);
    const ok = await a.req("/v1/auth/email/verify", { body: { email, code: third.replace(/(\d{3})/, "$1 ") } });
    expect(ok.status).toBe(200);
    // Used: the browser's code cookie is cleared, so the same code can't be tried again from here.
    expect((await json(await a.req("/v1/auth/email/verify", { body: { email, code: third } }))).error).toBe("no_code_here");
    const [row] = await a.h.db.select().from(emailCodes).where(eq(emailCodes.email, email)).orderBy(desc(emailCodes.createdAt)).limit(1);
    expect(row!.consumedAt).not.toBeNull();
  });

  it("refuses a code that isn't six digits without using a try", async () => {
    const { a } = await hosted();
    await a.req("/v1/auth/email/start", { body: { email: "bea@example.com" } });
    expect((await a.req("/v1/auth/email/verify", { body: { email: "bea@example.com", code: "12ab56" } })).status).toBe(400);
    const [row] = await a.h.db.select().from(emailCodes);
    expect(row!.attempts).toBe(0);
  });

  it("self-hosted: only existing accounts can sign in by code (the founder can)", async () => {
    const a = await mk();
    await a.setup();
    const r = await a.codeSignIn("robin@example.com");
    expect(r.status).toBe(200);
    expect((await json(r)).created).toBe(false);
  });

  it("hosted sign-ups wait until the server is set up", async () => {
    const a = await mk({ hosted: true });
    const r = await a.codeSignIn("bea@example.com");
    expect(r.status).toBe(503);
    expect((await json(r)).error).toBe("setup_needed");
    expect(await a.h.db.select().from(users)).toHaveLength(0);
  });

  it("at most 10 new workspaces per client address a day; existing accounts still sign in", async () => {
    const { a } = await hosted();
    for (let i = 0; i < 10; i++) expect((await a.codeSignIn(`s${i}@example.com`, { ip: "198.51.100.7" })).status).toBe(200);
    const r = await a.codeSignIn("s10@example.com", { ip: "198.51.100.7" });
    expect(r.status).toBe(429);
    expect((await json(r)).error).toBe("signup_limit");
    expect(await a.h.db.select().from(users).where(eq(users.email, "s10@example.com"))).toHaveLength(0);
    a.clock.t = new Date(a.clock.t.getTime() + 61_000);
    expect((await a.codeSignIn("s1@example.com", { ip: "198.51.100.7" })).status).toBe(200);
  });

  it("sign-up never goes through setup: setup stays closed once an owner exists", async () => {
    const { a } = await hosted();
    await a.codeSignIn("bea@example.com");
    expect((await json(await a.req("/v1/setup"))).needed).toBe(false);
    expect((await a.setup({ email: "x@example.com" })).status).toBe(409);
  });
});

describe("email codes: no lockout by someone else (Task 26 fix)", () => {
  const VICTIM = "198.51.100.10";
  const ATTACKER = "203.0.113.66";
  const start = (a: App, ip: string, email = "bea@example.com") => a.req("/v1/auth/email/start", { body: { email }, ip });
  const verify = (a: App, ip: string, code: string, email = "bea@example.com") => a.req("/v1/auth/email/verify", { body: { email, code }, ip });

  it("limits are per address and requester: a stranger asking for codes neither blocks yours nor replaces it", async () => {
    const { a } = await hosted();
    expect((await start(a, VICTIM)).status).toBe(204);
    const mine = a.lastCode("bea@example.com");
    // The attacker asks five times an hour from elsewhere and guesses wrong five times on their own codes.
    for (let i = 0; i < 5; i++) {
      expect((await start(a, ATTACKER)).status).toBe(204);
      const theirs = a.lastCode("bea@example.com");
      const wrong = theirs === "000000" ? "111111" : "000000";
      await verify(a, ATTACKER, wrong);
      a.clock.t = new Date(a.clock.t.getTime() + 61_000);
    }
    expect((await start(a, ATTACKER)).status).toBe(429);
    // Five minutes on, the victim's own code still works (it lasts ten), from where it was asked for.
    const ok = await verify(a, VICTIM, mine);
    expect(ok.status).toBe(200);
  });

  it("one requester's wrong guesses never touch another requester's code", async () => {
    const { a } = await hosted();
    await start(a, VICTIM);
    const mine = a.lastCode("bea@example.com");
    for (let i = 0; i < 6; i++) expect((await verify(a, ATTACKER, mine === "000000" ? "111111" : "000000")).status).toBe(401);
    expect((await verify(a, VICTIM, mine)).status).toBe(200);
  });

  it("50 codes a day per address, whoever asks (a circuit breaker)", async () => {
    const { a } = await hosted();
    for (let i = 0; i < 50; i++) expect((await start(a, `198.51.100.${i + 20}`)).status).toBe(204);
    const r = await start(a, "198.51.100.99");
    expect(r.status).toBe(429);
    expect(Number(r.headers.get("retry-after"))).toBeGreaterThan(3600);
  });

  it("30 wrong checks a day from one browser: its checks are refused until a day has passed; other browsers are unaffected", async () => {
    const { a } = await hosted();
    // One browser, moving between six networks, asks six times and guesses wrong five times each.
    for (let i = 0; i < 6; i++) {
      const ip = `198.51.101.${i + 1}`;
      a.clock.t = new Date(a.clock.t.getTime() + 1000);
      await a.req("/v1/auth/email/start", { body: { email: "bea@example.com" }, ip, browser: "attacker" });
      const c = a.lastCode("bea@example.com");
      for (let k = 0; k < 5; k++) await a.req("/v1/auth/email/verify", { body: { email: "bea@example.com", code: c === "000000" ? "111111" : "000000" }, ip, browser: "attacker" });
    }
    a.clock.t = new Date(a.clock.t.getTime() + 1000);
    await a.req("/v1/auth/email/start", { body: { email: "bea@example.com" }, ip: "198.51.101.50", browser: "attacker" });
    const r = await a.req("/v1/auth/email/verify", { body: { email: "bea@example.com", code: a.lastCode("bea@example.com") }, ip: "198.51.101.50", browser: "attacker" });
    expect(r.status).toBe(429);
    expect((await json(r)).error).toBe("too_many_failed_codes");
    // The real person, in their own browser, signs in fine.
    a.clock.t = new Date(a.clock.t.getTime() + 1000);
    await start(a, VICTIM);
    expect((await verify(a, VICTIM, a.lastCode("bea@example.com"))).status).toBe(200);
    a.clock.t = new Date(a.clock.t.getTime() + 24 * 3600 * 1000 + 1000);
    await a.req("/v1/auth/email/start", { body: { email: "bea@example.com" }, ip: "198.51.101.60", browser: "attacker" });
    expect((await a.req("/v1/auth/email/verify", { body: { email: "bea@example.com", code: a.lastCode("bea@example.com") }, ip: "198.51.101.60", browser: "attacker" })).status).toBe(200);
  });

  it("100 wrong checks a day for an address from all browsers together: then no code is checked for it", async () => {
    const { a } = await hosted();
    // Twenty browsers, each on its own network, five wrong tries each (none reaches its own 30).
    for (let i = 0; i < 20; i++) {
      const o = { ip: `198.51.102.${i + 1}`, browser: `b${i}` };
      await a.req("/v1/auth/email/start", { body: { email: "bea@example.com" }, ...o });
      const c = a.lastCode("bea@example.com");
      for (let k = 0; k < 5; k++) await a.req("/v1/auth/email/verify", { body: { email: "bea@example.com", code: c === "000000" ? "111111" : "000000" }, ...o });
    }
    // The real person, in a fresh browser, with the right code: refused, plainly.
    await start(a, VICTIM);
    const r = await verify(a, VICTIM, a.lastCode("bea@example.com"));
    expect(r.status).toBe(429);
    expect((await json(r)).error).toBe("too_many_failed_codes");
    a.clock.t = new Date(a.clock.t.getTime() + 24 * 3600 * 1000 + 1000);
    await start(a, VICTIM);
    expect((await verify(a, VICTIM, a.lastCode("bea@example.com"))).status).toBe(200);
  });

  it("the code is tied to the browser: a new network between asking and typing still works", async () => {
    const { a } = await hosted();
    await a.req("/v1/auth/email/start", { body: { email: "bea@example.com" }, ip: "198.51.100.10", browser: "phone" });
    const cookie = a.codeCookieOf("phone")!;
    expect(cookie).toMatch(/^__Host-jade_code=[A-Za-z0-9_-]{22}$/);
    const r = await a.req("/v1/auth/email/verify", { body: { email: "bea@example.com", code: a.lastCode("bea@example.com") }, ip: "2001:db8:9::1", browser: "phone" });
    expect(r.status).toBe(200);
  });

  it("another browser's cookie can neither use nor burn the code; no cookie gets a plain error", async () => {
    const { a } = await hosted();
    await a.req("/v1/auth/email/start", { body: { email: "bea@example.com" }, browser: "mine" });
    const code = a.lastCode("bea@example.com");
    // A stranger with a code cookie of their own (from asking for some other address) tries Bea's code.
    await a.req("/v1/auth/email/start", { body: { email: "other@example.com" }, ip: "203.0.113.70", browser: "theirs" });
    for (let i = 0; i < 6; i++) {
      const r = await a.req("/v1/auth/email/verify", { body: { email: "bea@example.com", code }, ip: "203.0.113.70", browser: "theirs" });
      expect(r.status).toBe(401);
      expect((await json(r)).error).toBe("code_expired");
    }
    const none = await a.req("/v1/auth/email/verify", { body: { email: "bea@example.com", code }, ip: "203.0.113.71", browser: "fresh" });
    expect(none.status).toBe(401);
    expect((await json(none)).error).toBe("no_code_here");
    const [row] = await a.h.db.select().from(emailCodes).where(eq(emailCodes.email, "bea@example.com"));
    expect(row!.attempts).toBe(0);
    expect((await a.req("/v1/auth/email/verify", { body: { email: "bea@example.com", code }, browser: "mine" })).status).toBe(200);
  });

  it("the code cookie is HttpOnly, Secure, SameSite=Strict, host-only, and short-lived", async () => {
    const { a } = await hosted();
    const r = await a.req("/v1/auth/email/start", { body: { email: "bea@example.com" } });
    const sc = r.headers.getSetCookie().find((x) => x.startsWith("__Host-jade_code="))!;
    expect(sc).toMatch(/HttpOnly/i);
    expect(sc).toMatch(/Secure/);
    expect(sc).toMatch(/SameSite=Strict/i);
    expect(sc).toMatch(/Path=\//);
    expect(sc).not.toMatch(/Domain=/i);
    expect(sc).toMatch(/Max-Age=900/);
    const dev = await mk({ hosted: true, origin: "http://localhost:3110" });
    await dev.setup();
    const d = await dev.req("/v1/auth/email/start", { body: { email: "bea@example.com" } });
    const dsc = d.headers.getSetCookie().find((x) => x.startsWith("jade_code="))!;
    expect(dsc).toBeDefined();
    expect(dsc).not.toMatch(/Secure/);
  });
});

describe("IPv6 clients are limited by /64 (Task 26 fix)", () => {
  it("rateKey groups IPv6 by /64 and leaves IPv4 alone", async () => {
    const { rateKey } = await import("../net/clientIp.js");
    expect(rateKey("2001:db8:1:2::1")).toBe("2001:db8:1:2::/64");
    expect(rateKey("2001:db8:1:2:aaaa:bbbb:cccc:dddd")).toBe("2001:db8:1:2::/64");
    expect(rateKey("2001:db8:1:3::1")).toBe("2001:db8:1:3::/64");
    expect(rateKey("203.0.113.9")).toBe("203.0.113.9");
    expect(rateKey("::ffff:203.0.113.9")).toBe("203.0.113.9");
    expect(rateKey("unknown")).toBe("unknown");
  });
  it("20 codes an hour per /64, however many addresses in it are used", async () => {
    const { a } = await hosted();
    for (let i = 0; i < 20; i++) expect((await a.req("/v1/auth/email/start", { body: { email: `v${i}@example.com` }, ip: `2001:db8:1:2::${(i + 1).toString(16)}` })).status).toBe(204);
    expect((await a.req("/v1/auth/email/start", { body: { email: "v20@example.com" }, ip: "2001:db8:1:2:ffff::1" })).status).toBe(429);
    expect((await a.req("/v1/auth/email/start", { body: { email: "v21@example.com" }, ip: "2001:db8:1:3::1" })).status).toBe(204);
  });
});

describe("sessions", () => {
  it("every sign-in is a new token, and the browser's old session ends (no fixation)", async () => {
    const { a, founder } = await hosted();
    const r = await a.codeSignIn("robin@example.com", { cookie: founder });
    const fresh = cookieOf(r);
    expect(fresh).not.toBe(founder);
    expect((await a.req("/v1/auth/me", { cookie: founder })).status).toBe(401);
    expect((await a.req("/v1/auth/me", { cookie: fresh })).status).toBe(200);
  });

  it("sign out ends only this session; sign out everywhere ends them all", async () => {
    const { a, founder } = await hosted();
    const two = cookieOf(await a.codeSignIn("robin@example.com"));
    a.clock.t = new Date(a.clock.t.getTime() + 61_000);
    const three = cookieOf(await a.codeSignIn("robin@example.com"));
    expect((await a.req("/v1/auth/logout", { method: "POST", body: {}, cookie: two })).status).toBe(204);
    expect((await a.req("/v1/auth/me", { cookie: two })).status).toBe(401);
    expect((await a.req("/v1/auth/me", { cookie: founder })).status).toBe(200);
    const all = await a.req("/v1/auth/logout-all", { method: "POST", body: {}, cookie: three });
    expect(all.status).toBe(204);
    expect(all.headers.get("set-cookie")).toContain(`${COOKIE}=;`);
    for (const c of [founder, three]) expect((await a.req("/v1/auth/me", { cookie: c })).status).toBe(401);
    expect(await a.h.db.select().from(sessions)).toHaveLength(0);
  });

  it("PATCH /auth/me renames you", async () => {
    const { a, founder } = await hosted();
    const r = await a.req("/v1/auth/me", { method: "PATCH", body: { name: "Robin S" }, cookie: founder });
    expect((await json(r)).user.name).toBe("Robin S");
    expect((await a.req("/v1/auth/me", { method: "PATCH", body: { name: "" }, cookie: founder })).status).toBe(400);
  });
});

describe("several workspaces per person", () => {
  /** The founder, plus Bea who signed up (her own workspace) and was then added to the founder's as a member. */
  async function twoWorkspaces() {
    const { a, founder } = await hosted();
    const bea = cookieOf(await a.codeSignIn("bea@example.com"));
    const mine = (await me(a, bea)).workspace;
    const founders = (await me(a, founder)).workspace;
    const [u] = await a.h.db.select().from(users).where(eq(users.email, "bea@example.com"));
    await a.h.db.insert(members).values({ workspaceId: founders.id, userId: u!.id, role: "member", createdAt: new Date(Date.now() + 60_000) }); // joined after her own
    return { a, founder, bea, mine, founders, beaId: u!.id };
  }

  it("/auth/me lists every workspace; switching moves bootstrap; a workspace you're not in is 404", async () => {
    const { a, bea, mine, founders } = await twoWorkspaces();
    const m = await me(a, bea);
    expect(m.workspaces.map((w: any) => [w.name, w.role])).toEqual([
      ["bea's workspace", "owner"],
      [founders.name, "member"],
    ]);
    expect(m.workspace.id).toBe(mine.id);
    const sw = await a.req("/v1/auth/workspace", { body: { workspaceId: founders.id }, cookie: bea });
    expect(sw.status).toBe(200);
    expect((await json(await a.req("/v1/bootstrap", { cookie: bea }))).workspace.id).toBe(founders.id);
    expect((await me(a, bea)).role).toBe("member");
    const other = await a.h.db.insert(workspaces).values({ name: "Not hers" }).returning();
    const no = await a.req("/v1/auth/workspace", { body: { workspaceId: other[0]!.id }, cookie: bea });
    expect(no.status).toBe(404);
    expect((await a.req("/v1/auth/workspace", { body: { workspaceId: "nope" }, cookie: bea })).status).toBe(404);
  });

  it("a page showing another workspace than the session's gets 409 workspace_changed", async () => {
    const { a, bea, mine, founders } = await twoWorkspaces();
    const ok = await a.req("/v1/bootstrap", { cookie: bea, headers: { "x-jade-workspace": mine.id } });
    expect(ok.status).toBe(200);
    await a.req("/v1/auth/workspace", { body: { workspaceId: founders.id }, cookie: bea });
    const stale = await a.req("/v1/tasks", { cookie: bea, headers: { "x-jade-workspace": mine.id } });
    expect(stale.status).toBe(409);
    expect((await json(stale)).error).toBe("workspace_changed");
  });

  it("removed from the active workspace: the session falls back to the earliest membership; none left: no_workspace", async () => {
    const { a, bea, mine, founders, beaId } = await twoWorkspaces();
    await a.req("/v1/auth/workspace", { body: { workspaceId: founders.id }, cookie: bea });
    await a.h.db.delete(members).where(and(eq(members.workspaceId, founders.id), eq(members.userId, beaId)));
    expect((await json(await a.req("/v1/bootstrap", { cookie: bea }))).workspace.id).toBe(mine.id);
    const [s] = await a.h.db.select().from(sessions).where(eq(sessions.userId, beaId));
    expect(s!.activeWorkspaceId).toBe(mine.id);
    await a.h.db.delete(members).where(eq(members.userId, beaId));
    const boot = await a.req("/v1/bootstrap", { cookie: bea });
    expect(boot.status).toBe(403);
    expect((await json(boot)).error).toBe("no_workspace");
    const m = await me(a, bea);
    expect(m).toMatchObject({ workspace: null, role: null, workspaces: [] });
  });

  it("with no active workspace set, the earliest membership wins (deterministic)", async () => {
    const { a, beaId, mine } = await twoWorkspaces();
    await a.h.db.update(sessions).set({ activeWorkspaceId: null }).where(eq(sessions.userId, beaId));
    a.clock.t = new Date(a.clock.t.getTime() + 61_000);
    const bea = cookieOf(await a.codeSignIn("bea@example.com"));
    expect((await me(a, bea)).workspace.id).toBe(mine.id);
  });

  it("POST /workspaces (hosted only) makes another workspace you own and switches to it", async () => {
    const { a, bea } = await twoWorkspaces();
    const r = await a.req("/v1/workspaces", { body: { name: "Lumen" }, cookie: bea });
    expect(r.status).toBe(201);
    const body = await json(r);
    expect(body).toMatchObject({ workspace: { name: "Lumen" }, role: "owner" });
    expect((await me(a, bea)).workspace.id).toBe(body.workspace.id);
    expect((await me(a, bea)).workspaces).toHaveLength(3);
    const self = await mk();
    const c = cookieOf(await self.setup());
    const refused = await self.req("/v1/workspaces", { body: { name: "Second" }, cookie: c });
    expect(refused.status).toBe(403);
    expect((await json(refused)).error).toBe("not_hosted");
  });
});

/* ---------- Google ---------- */

const CLIENT = { clientId: "jade-test.apps.googleusercontent.com", clientSecret: "test-google-secret" };
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const KID = "test-kid-1";

function idToken(claims: Record<string, unknown>, o: { kid?: string; alg?: string; key?: typeof privateKey } = {}) {
  const h = Buffer.from(JSON.stringify({ alg: o.alg ?? "RS256", kid: o.kid ?? KID, typ: "JWT" })).toString("base64url");
  const p = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const s = sign("RSA-SHA256", Buffer.from(`${h}.${p}`), o.key ?? privateKey).toString("base64url");
  return `${h}.${p}.${s}`;
}

/** A fake Google: the token endpoint (checks the PKCE verifier against the challenge it was given) and the JWKS. */
function fakeGoogle() {
  const calls: string[] = [];
  let challenge = "";
  let nonce = "";
  let claims: Record<string, unknown> = {};
  let tokenOverride: string | null = null;
  const transport = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    calls.push(url.split("?")[0]!);
    if (url === "https://www.googleapis.com/oauth2/v3/certs") {
      return new Response(JSON.stringify({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: KID, alg: "RS256", use: "sig" }] }), {
        headers: { "content-type": "application/json", "cache-control": "public, max-age=3600" },
      });
    }
    if (url === "https://oauth2.googleapis.com/token") {
      const body = new URLSearchParams(String(init?.body));
      const sha = createHash("sha256").update(body.get("code_verifier") ?? "").digest("base64url");
      if (sha !== challenge || body.get("code") !== "good-code" || body.get("client_secret") !== CLIENT.clientSecret) return new Response("{}", { status: 400 });
      const now = Math.floor(Date.now() / 1000);
      return new Response(
        JSON.stringify({ id_token: tokenOverride ?? idToken({ iss: "https://accounts.google.com", aud: CLIENT.clientId, iat: now, exp: now + 3600, nonce, ...claims }) }),
        { headers: { "content-type": "application/json" } },
      );
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  return {
    calls,
    outbound: { transport, resolve: async () => [{ address: "142.250.80.4", family: 4 }] },
    /** Reads the challenge and nonce off the authorization URL, as Google would. */
    authorize(location: string) {
      const u = new URL(location);
      challenge = u.searchParams.get("code_challenge") ?? "";
      nonce = u.searchParams.get("nonce") ?? "";
      return u.searchParams.get("state") ?? "";
    },
    setClaims(c: Record<string, unknown>) {
      claims = c;
    },
    setToken(t: string | null) {
      tokenOverride = t;
    },
    get nonce() {
      return nonce;
    },
  };
}

/** start → Google → callback; returns the callback response. */
async function googleFlow(a: App, g: ReturnType<typeof fakeGoogle>, o: { state?: string; invite?: string } = {}) {
  const start = await a.req(`/v1/auth/google/start${o.invite ? `?invite=${o.invite}` : ""}`, { origin: null });
  expect(start.status).toBe(302);
  const oauth = (start.headers.get("set-cookie") ?? "").split(";")[0]!;
  const state = g.authorize(start.headers.get("location")!);
  return a.req(`/v1/auth/google/callback?code=good-code&state=${o.state ?? state}`, { origin: null, cookie: oauth });
}

describe("Google sign-in", () => {
  const googleApp = async (o: { hosted?: boolean } = { hosted: true }) => {
    const g = fakeGoogle();
    const a = await mk({ hosted: o.hosted, google: CLIENT, outbound: g.outbound });
    a.clock.t = new Date(); // the fake Google stamps real time
    await a.setup();
    return { a, g };
  };

  it("start: PKCE S256, state and nonce, our redirect URI, and a 10-minute HttpOnly Lax cookie", async () => {
    const { a } = await googleApp();
    expect((await json(await a.req("/v1/auth/config"))).methods.google).toBe(true);
    const r = await a.req("/v1/auth/google/start", { origin: null });
    const u = new URL(r.headers.get("location")!);
    expect(u.origin + u.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(Object.fromEntries(u.searchParams)).toMatchObject({
      client_id: CLIENT.clientId,
      redirect_uri: "https://jade.example.com/api/v1/auth/google/callback",
      response_type: "code",
      scope: "openid email profile",
      code_challenge_method: "S256",
    });
    expect(u.searchParams.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(u.searchParams.get("state")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(u.searchParams.get("nonce")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const cookie = r.headers.get("set-cookie")!;
    expect(cookie).toMatch(/^__Host-jade_oauth=/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).toMatch(/Max-Age=600/);
    expect(cookie).toMatch(/Path=\//);
    expect(cookie).toMatch(/Secure/);
  });

  it("hosted: a new Google account signs up with its name; the identity is stored by sub; keys are cached", async () => {
    const { a, g } = await googleApp();
    g.setClaims({ sub: "g-123", email: "Sam@Example.com", email_verified: true, name: "Sam Rivera", given_name: "Sam" });
    const r = await googleFlow(a, g);
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toBe("https://jade.example.com/onboarding");
    const cookie = (r.headers.getSetCookie?.() ?? [r.headers.get("set-cookie")!]).find((x) => x.startsWith(`${COOKIE}=`))!.split(";")[0]!;
    const m = await me(a, cookie);
    expect(m.user).toMatchObject({ name: "Sam Rivera", email: "sam@example.com", emailVerified: true });
    expect(m.workspace.name).toBe("Sam's workspace");
    expect(m.signIn.google).toEqual(["sam@example.com"]);
    expect(await a.h.db.select().from(userIdentities)).toMatchObject([{ provider: "google", subject: "g-123" }]);
    // The same Google account again: the same person, and the keys came from the cache.
    const again = await googleFlow(a, g);
    expect(again.headers.get("location")).toBe("https://jade.example.com/today");
    expect(g.calls.filter((c) => c.endsWith("/certs"))).toHaveLength(1);
    expect(await a.h.db.select().from(users).where(eq(users.email, "sam@example.com"))).toHaveLength(1);
  });

  it("links to the existing account with the same verified address (the founder keeps his workspace)", async () => {
    const { a, g } = await googleApp({ hosted: false });
    g.setClaims({ sub: "g-robin", email: "robin@example.com", email_verified: true, name: "Robin" });
    const r = await googleFlow(a, g);
    expect(r.headers.get("location")).toBe("https://jade.example.com/today");
    const [u] = await a.h.db.select().from(users).where(eq(users.email, "robin@example.com"));
    expect(await a.h.db.select().from(userIdentities).where(eq(userIdentities.userId, u!.id))).toHaveLength(1);
    expect(await a.h.db.select().from(workspaces)).toHaveLength(1);
  });

  it("self-hosted: an unknown Google account is sent back with no_account", async () => {
    const { a, g } = await googleApp({ hosted: false });
    g.setClaims({ sub: "g-x", email: "x@example.com", email_verified: true });
    const r = await googleFlow(a, g);
    expect(r.headers.get("location")).toBe("https://jade.example.com/signin?error=no_account");
    expect(await a.h.db.select().from(users).where(eq(users.email, "x@example.com"))).toHaveLength(0);
  });

  it.each([
    ["a wrong state", { state: "x".repeat(43) }, {}, "google_failed"],
    ["an unverified email", {}, { email_verified: false }, "google_unverified"],
  ])("refuses %s", async (_what, flow, claims, error) => {
    const { a, g } = await googleApp();
    g.setClaims({ sub: "g-1", email: "bea@example.com", email_verified: true, ...claims });
    const r = await googleFlow(a, g, flow as { state?: string });
    expect(r.headers.get("location")).toBe(`https://jade.example.com/signin?error=${error}`);
    expect(await a.h.db.select().from(users).where(eq(users.email, "bea@example.com"))).toHaveLength(0);
  });

  it("refuses id_tokens with a bad signature, issuer, audience, expiry, nonce or algorithm", async () => {
    const { a, g } = await googleApp();
    const now = Math.floor(Date.now() / 1000);
    const other = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
    const base = () => ({ iss: "https://accounts.google.com", aud: CLIENT.clientId, iat: now, exp: now + 3600, nonce: g.nonce, sub: "g-2", email: "bea@example.com", email_verified: true });
    const bad: [string, () => string][] = [
      ["signature", () => idToken(base(), { key: other })],
      ["issuer", () => idToken({ ...base(), iss: "https://evil.example.com" })],
      ["audience", () => idToken({ ...base(), aud: "someone-else" })],
      ["expiry", () => idToken({ ...base(), exp: now - 3600 })],
      ["nonce", () => idToken({ ...base(), nonce: "n".repeat(43) })],
      ["algorithm", () => idToken(base(), { alg: "none" })],
      ["kid", () => idToken(base(), { kid: "unknown" })],
    ];
    for (const [what, make] of bad) {
      const start = await a.req("/v1/auth/google/start", { origin: null });
      const oauth = (start.headers.get("set-cookie") ?? "").split(";")[0]!;
      const state = g.authorize(start.headers.get("location")!);
      g.setToken(make());
      const r = await a.req(`/v1/auth/google/callback?code=good-code&state=${state}`, { origin: null, cookie: oauth });
      expect(r.headers.get("location"), what).toBe("https://jade.example.com/signin?error=google_failed");
    }
    expect(await a.h.db.select().from(users).where(eq(users.email, "bea@example.com"))).toHaveLength(0);
  });

  it("no oauth cookie (or a cancelled consent) signs nobody in", async () => {
    const { a, g } = await googleApp();
    g.setClaims({ sub: "g-3", email: "bea@example.com", email_verified: true });
    const r = await a.req("/v1/auth/google/callback?code=good-code&state=abc", { origin: null });
    expect(r.headers.get("location")).toBe("https://jade.example.com/signin?error=google_failed");
    const c = await a.req("/v1/auth/google/callback?error=access_denied", { origin: null });
    expect(c.headers.get("location")).toBe("https://jade.example.com/signin?error=google_cancelled");
    expect(r.headers.getSetCookie?.().some((x) => x.startsWith(`${COOKIE}=`) && !x.startsWith(`${COOKIE}=;`))).toBeFalsy();
  });

  it("without both Google values the button is hidden and start sends you back", async () => {
    const a = await mk({ hosted: true });
    expect((await json(await a.req("/v1/auth/config"))).methods.google).toBe(false);
    const r = await a.req("/v1/auth/google/start", { origin: null });
    expect(r.headers.get("location")).toBe("https://jade.example.com/signin?error=google_unavailable");
  });

  it("the outbound blocklist (the server's own address) doesn't block Google, but a Google name resolving there is refused", async () => {
    const prev = setExtraBlocked([{ address: "203.0.113.50", prefix: 32, type: "ipv4" }]);
    try {
      const { a, g } = await googleApp();
      g.setClaims({ sub: "g-4", email: "bea@example.com", email_verified: true });
      expect((await googleFlow(a, g)).headers.get("location")).toBe("https://jade.example.com/onboarding");
      const g2 = fakeGoogle();
      const b = await mk({ hosted: true, google: CLIENT, outbound: { ...g2.outbound, resolve: async () => [{ address: "203.0.113.50", family: 4 }] } });
      b.clock.t = new Date();
      await b.setup();
      g2.setClaims({ sub: "g-5", email: "cy@example.com", email_verified: true });
      expect((await googleFlow(b, g2)).headers.get("location")).toBe("https://jade.example.com/signin?error=google_failed");
    } finally {
      setExtraBlocked(prev);
    }
  });
});

describe("email sender and templates", () => {
  it("Resend: one HTTPS POST to api.resend.com with the Bearer key, From, To and both bodies", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const prev = setExtraBlocked([{ address: "203.0.113.50", prefix: 32, type: "ipv4" }]);
    try {
      const s = createResendSender({
        apiKey: "re_test_key",
        from: "Jade <hello@example.com>",
        nodeEnv: "production",
        resolve: async () => [{ address: "44.228.10.1", family: 4 }],
        transport: (async (url: string, init: RequestInit) => {
          seen.push({ url, init });
          return new Response('{"id":"x"}', { status: 200 });
        }) as unknown as typeof fetch,
      });
      await s.send(codeEmail("bea@example.com", "123456"));
      expect(seen[0]!.url).toBe("https://api.resend.com/emails");
      expect(seen[0]!.init.method).toBe("POST");
      expect((seen[0]!.init.headers as Record<string, string>).authorization).toBe("Bearer re_test_key");
      expect(JSON.parse(String(seen[0]!.init.body))).toMatchObject({
        from: "Jade <hello@example.com>",
        to: ["bea@example.com"],
        subject: "Your Jade sign-in code: 123 456",
      });
      const failing = createResendSender({
        apiKey: "k".repeat(10),
        from: "a@example.com",
        nodeEnv: "production",
        resolve: async () => [{ address: "44.228.10.1", family: 4 }],
        transport: (async () => new Response("no", { status: 422 })) as unknown as typeof fetch,
      });
      await expect(failing.send(codeEmail("bea@example.com", "123456"))).rejects.toThrow("email provider answered 422");
      const blocked = createResendSender({ apiKey: "k".repeat(10), from: "a@example.com", nodeEnv: "production", resolve: async () => [{ address: "203.0.113.50", family: 4 }] });
      await expect(blocked.send(codeEmail("bea@example.com", "123456"))).rejects.toThrow(EmailError);
    } finally {
      setExtraBlocked(prev);
    }
  });

  it("the invite email names inviter and workspace, escapes HTML, and carries no tracking", () => {
    const m = inviteEmail({ to: "bea@example.com", inviter: "Sam", workspace: "Orbit <b>", url: "https://jade.example.com/invite/abc", expiresAt: new Date("2026-12-17T12:00:00Z") });
    expect(m.subject).toBe("You're invited to a workspace on Jade");
    expect(m.text).toContain("Invited by: Sam\nWorkspace: Orbit <b>\n");
    expect(m.text).toContain("https://jade.example.com/invite/abc");
    expect(m.text).toContain("December 17, 2026");
    expect(m.html).toContain("Orbit &lt;b&gt;");
    expect(m.html).not.toContain("<img");
  });
});

describe("env (Task 26)", () => {
  const base = { DATABASE_URL: "postgres://x", WEB_ORIGIN: "https://jade.example.com", AGENT_KEY_PEPPER: PEPPER, JADE_MASTER_KEY: Buffer.alloc(32, 7).toString("base64") };
  it("JADE_HOSTED (or the old STEWARD_HOSTED) turns on hosted mode; nonsense refuses to start", () => {
    expect(parseEnv(base).JADE_HOSTED).toBe(false);
    expect(parseEnv({ ...base, JADE_HOSTED: "true" }).JADE_HOSTED).toBe(true);
    expect(parseEnv({ ...base, STEWARD_HOSTED: "1" }).JADE_HOSTED).toBe(true); // rebrand:keep
    expect(parseEnv({ ...base, JADE_HOSTED: "0", STEWARD_HOSTED: "1" }).JADE_HOSTED).toBe(false); // rebrand:keep
    expect(() => parseEnv({ ...base, JADE_HOSTED: "maybe" })).toThrow(/JADE_HOSTED/);
  });
  it("RESEND_API_KEY needs EMAIL_FROM; a From with a line break is refused", () => {
    expect(() => parseEnv({ ...base, RESEND_API_KEY: "re_123456789" })).toThrow(/EMAIL_FROM/);
    expect(parseEnv({ ...base, RESEND_API_KEY: "re_123456789", EMAIL_FROM: "Jade <hello@jade.example.com>" }).EMAIL_FROM).toBe("Jade <hello@jade.example.com>");
    expect(() => parseEnv({ ...base, EMAIL_FROM: "Jade <a@b.co>\r\nBcc: x@y.z" })).toThrow(/EMAIL_FROM/);
  });
  it("the dev outbox route exists only when asked for, outside production", async () => {
    const off = await mk();
    expect((await off.req("/v1/dev/outbox")).status).toBe(404);
    const on = await mk({ devOutbox: true, hosted: true });
    await on.setup();
    await on.req("/v1/auth/email/start", { body: { email: "bea@example.com" } });
    const r = await json(await on.req("/v1/dev/outbox?to=bea@example.com"));
    expect(r.messages).toHaveLength(1);
    const prod = await mk({ devOutbox: true, nodeEnv: "production", setupToken: "s".repeat(20) });
    expect((await prod.req("/v1/dev/outbox")).status).toBe(404);
  }, 20_000); // three apps, each migrating a fresh database
});
