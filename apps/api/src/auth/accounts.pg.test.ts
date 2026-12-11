import { eq } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, expect, it } from "vitest";
import { describePg, TEST_DATABASE_URL } from "../../../../packages/core/src/test-helpers/pg.js";
import { emailCodes, invites, members, users, workspaces } from "../db/schema.js";
import { completeSignIn } from "./accounts.js";
import { cookieOf, makeApp, PEPPER } from "./auth.test-util.js";
import { issueCode } from "./codes.js";

/**
 * Task 26 on real Postgres (PGlite has one connection, so it can't show a race): an invite is used once however many
 * accepts arrive together; a code's 5-try cap holds under parallel guesses, and a right code signs in once; parallel
 * sign-ups of one new address make one account; parallel sends make one code.
 */
describePg("accounts under concurrency (real postgres)", () => {
  const dbName = `accounts_${Math.random().toString(36).slice(2, 10)}`;
  let admin: postgres.Sql;
  let a: Awaited<ReturnType<typeof makeApp>>;
  let owner = "";
  beforeAll(async () => {
    const url = new URL(TEST_DATABASE_URL!);
    url.pathname = `/${dbName}`;
    admin = postgres(TEST_DATABASE_URL!, { max: 1, onnotice: () => {} });
    await admin.unsafe(`create database ${dbName}`);
    a = await makeApp({ url: url.toString(), hosted: true });
    a.clock.t = new Date();
    owner = cookieOf(await a.setup());
  });
  afterAll(async () => {
    await a?.h.close();
    await admin.unsafe(`drop database if exists ${dbName}`);
    await admin.end();
  });

  it("eight accepts of one invite at once: exactly one wins, one membership", async () => {
    // Bea has an account (her own workspace) and eight signed-in browsers.
    const cookies: string[] = [];
    for (let i = 0; i < 8; i++) {
      a.clock.t = new Date(a.clock.t.getTime() + 13 * 60_000); // five codes an hour per address
      cookies.push(cookieOf(await a.codeSignIn("bea@example.com", { ip: `198.51.100.${i + 1}` })));
    }
    await a.req("/v1/workspaces/current/invites", { body: { email: "bea@example.com" }, cookie: owner });
    const token = a.lastInvite("bea@example.com");
    const results = await Promise.all(cookies.map((cookie) => a.req(`/v1/invites/${token}/accept`, { body: {}, cookie })));
    const statuses = results.map((r) => r.status).sort();
    expect(statuses.filter((s) => s === 200)).toHaveLength(1);
    expect(statuses.filter((s) => s === 410)).toHaveLength(7);
    const [founderWs] = await a.h.db.select().from(workspaces).orderBy(workspaces.createdAt).limit(1);
    const [bea] = await a.h.db.select().from(users).where(eq(users.email, "bea@example.com"));
    const rows = await a.h.db.select().from(members).where(eq(members.userId, bea!.id));
    expect(rows.filter((m) => m.workspaceId === founderWs!.id)).toHaveLength(1);
  });

  it("an invite racing an email-code sign-up for a new address: one account, one membership", async () => {
    await a.req("/v1/workspaces/current/invites", { body: { email: "cy@example.com", role: "viewer" }, cookie: owner });
    const token = a.lastInvite("cy@example.com");
    const opts = (i: number) => ({ hosted: true, pepper: PEPPER, now: new Date(), inviteToken: token, reserveWorkspace: () => true, releaseWorkspace: () => {}, i });
    const outs = await Promise.all(Array.from({ length: 6 }, (_, i) => completeSignIn(a.h.db, { kind: "email", email: "cy@example.com" }, opts(i))));
    expect(outs.every((o) => o.ok)).toBe(true);
    expect(outs.filter((o) => o.ok && o.invite === "accepted")).toHaveLength(1);
    const cys = await a.h.db.select().from(users).where(eq(users.email, "cy@example.com"));
    expect(cys).toHaveLength(1);
    expect(await a.h.db.select().from(members).where(eq(members.userId, cys[0]!.id))).toHaveLength(1);
  });

  it("six sign-ups of one new address at once: one account and one workspace", async () => {
    const opts = { hosted: true, pepper: PEPPER, now: new Date(), reserveWorkspace: () => true, releaseWorkspace: () => {} };
    const outs = await Promise.all(Array.from({ length: 6 }, () => completeSignIn(a.h.db, { kind: "email", email: "dee@example.com" }, opts)));
    expect(outs.filter((o) => o.ok && o.created)).toHaveLength(1);
    const dees = await a.h.db.select().from(users).where(eq(users.email, "dee@example.com"));
    expect(dees).toHaveLength(1);
    expect(await a.h.db.select().from(members).where(eq(members.userId, dees[0]!.id))).toHaveLength(1);
  });

  it("twenty wrong guesses at once use exactly five tries; the right code is dead after", async () => {
    a.clock.t = new Date(a.clock.t.getTime() + 3_600_000);
    const email = "eve@example.com";
    expect((await a.req("/v1/auth/email/start", { body: { email }, ip: "198.51.100.50" })).status).toBe(204);
    const right = a.lastCode(email);
    const wrong = right === "000000" ? "111111" : "000000";
    const results = await Promise.all(
      Array.from({ length: 20 }, async () => (await (await a.req("/v1/auth/email/verify", { body: { email, code: wrong }, ip: "198.51.100.50" })).json()) as { error: string }),
    );
    expect(results.filter((r) => r.error === "invalid_code")).toHaveLength(4);
    expect(results.filter((r) => r.error === "code_expired")).toHaveLength(16);
    const [row] = await a.h.db.select().from(emailCodes).where(eq(emailCodes.email, email));
    expect(row!.attempts).toBe(5);
    const late = await a.req("/v1/auth/email/verify", { body: { email, code: right }, ip: "198.51.100.50" });
    expect(late.status).toBe(401);
  });

  it("the right code sent eight times at once signs in once", async () => {
    a.clock.t = new Date(a.clock.t.getTime() + 3_600_000);
    const email = "finn@example.com";
    await a.req("/v1/auth/email/start", { body: { email }, ip: "198.51.100.60" });
    const code = a.lastCode(email);
    const results = await Promise.all(Array.from({ length: 8 }, () => a.req("/v1/auth/email/verify", { body: { email, code }, ip: "198.51.100.60" })));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 401)).toHaveLength(7);
    expect(await a.h.db.select().from(users).where(eq(users.email, email))).toHaveLength(1);
  });

  it("an owner demoted while their invite request waits on the workspace lock is refused (re-checked under the lock)", async () => {
    // A second owner, with a session of their own.
    a.clock.t = new Date(a.clock.t.getTime() + 3_600_000);
    const co = cookieOf(await a.codeSignIn("co@example.com", { ip: "198.51.100.80" }));
    const coId = ((await (await a.req("/v1/auth/me", { cookie: co })).json()) as { user: { id: string } }).user.id;
    const ws = ((await (await a.req("/v1/auth/me", { cookie: owner })).json()) as { workspace: { id: string } }).workspace.id;
    await a.h.db.insert(members).values({ workspaceId: ws, userId: coId, role: "owner" });
    expect((await a.req("/v1/auth/workspace", { body: { workspaceId: ws }, cookie: co })).status).toBe(200);
    // Another connection holds the workspace lock, the invite request passes its middleware (still an owner) and
    // waits; meanwhile the demotion commits; then the lock is released.
    const url = new URL(TEST_DATABASE_URL!);
    url.pathname = `/${dbName}`;
    const side = postgres(url.toString(), { max: 1, onnotice: () => {} });
    try {
      let release!: () => void;
      const held = new Promise<void>((r) => (release = r));
      const locked = side.begin(async (tx) => {
        await tx`select pg_advisory_xact_lock(hashtext(${ws}::text))`;
        await held;
        await tx`update members set role = 'member' where workspace_id = ${ws} and user_id = ${coId}`;
      });
      await new Promise((r) => setTimeout(r, 100));
      const pending = a.req("/v1/workspaces/current/invites", { body: { email: "sneaky@example.com" }, cookie: co });
      await new Promise((r) => setTimeout(r, 300));
      release();
      await locked;
      const r = await pending;
      expect(r.status).toBe(403);
      const left = await a.h.db.select().from(invites).where(eq(invites.email, "sneaky@example.com"));
      expect(left).toHaveLength(0);
    } finally {
      await side.end();
    }
  });

  it("the daily cap holds under a race: with 49 codes today, eight parallel sends make exactly one more", async () => {
    const now = new Date(a.clock.t.getTime() + 3_600_000);
    await a.h.db.insert(emailCodes).values(
      Array.from({ length: 49 }, (_, i) => ({ id: crypto.randomUUID(), email: "gil@example.com", codeHash: "0".repeat(64), clientHash: `b${i}`, createdAt: new Date(now.getTime() - 60_000), expiresAt: now })),
    );
    const outs = await Promise.all(Array.from({ length: 8 }, (_, i) => issueCode(a.h.db, "gil@example.com", `browser-${i}`, PEPPER, now)));
    expect(outs.filter((o) => o.ok)).toHaveLength(1);
    expect(await a.h.db.select().from(emailCodes).where(eq(emailCodes.email, "gil@example.com"))).toHaveLength(50);
  });
});
