import { and, eq, sql } from "drizzle-orm";
import { afterAll, describe, expect, it, vi } from "vitest";
import { createAgentKey } from "../agents/keys.js";
import { cookieOf, makeApp, PEPPER } from "../auth/auth.test-util.js";
import { agentKeys, inviteSends, invites, members, users, waitlist, workspaces } from "../db/schema.js";
import { type Api, makeApi } from "./routes.test-util.js";
import { purgeInviteSends } from "./workspaces.js";
import { plainName } from "../email/templates.js";

/* eslint-disable @typescript-eslint/no-explicit-any */
const closers: { h: { close(): Promise<void> } }[] = [];
afterAll(async () => {
  for (const a of closers) await a.h.close().catch(() => {});
});
const json = async (r: Response) => (r.status === 204 ? null : ((await r.json()) as any));
async function api(o: Parameters<typeof makeApi>[0] = {}): Promise<Api> {
  const a = await makeApi(o);
  closers.push(a);
  return a;
}
async function app(o: Parameters<typeof makeApp>[0] = {}) {
  const a = await makeApp(o);
  closers.push(a);
  return a;
}
const invite = (a: Api, email: string, role = "member", who: "owner" | "member" | "viewer" = "owner") => a.post(who, "/v1/workspaces/current/invites", { email, role });

describe("invites", () => {
  it("an owner invites by email: the email has the link, only the token's HMAC is stored, and the list shows it", async () => {
    const a = await api();
    const r = await invite(a, "Bea@Example.com");
    expect(r.status).toBe(201);
    expect(r.body.invite).toMatchObject({ email: "bea@example.com", role: "member", state: "open" });
    const msg = a.outbox.at(-1)!;
    expect(msg.subject).toBe("You're invited to a workspace on Jade");
    expect(msg.text).toContain("Invited by: Robin\nWorkspace: Robin's workspace\n");
    const token = a.lastInvite("bea@example.com");
    const [row] = await a.h.db.select().from(invites);
    expect(row!.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(row)).not.toContain(token);
    expect(row!.expiresAt.getTime() - row!.createdAt.getTime()).toBe(7 * 24 * 3600 * 1000);
    const list = await a.get("owner", "/v1/workspaces/current/invites");
    expect(list.body.invites).toEqual([expect.objectContaining({ email: "bea@example.com", invitedBy: "Robin", state: "open" })]);
    expect(JSON.stringify(list.body)).not.toContain(token);
    const pub = await a.call("anon", "GET", `/v1/invites/${token}`);
    expect(pub.body).toMatchObject({ email: "bea@example.com", role: "member", workspace: { name: "Robin's workspace" }, inviter: "Robin" });
    expect((await a.call("anon", "GET", `/v1/invites/${"x".repeat(43)}`)).status).toBe(404);
    expect((await a.call("anon", "GET", "/v1/invites/short")).status).toBe(404);
  });

  it("members and viewers can't invite, and agent keys can't touch invites", async () => {
    const a = await api();
    expect((await invite(a, "x@example.com", "member", "member")).status).toBe(403);
    expect((await invite(a, "x@example.com", "member", "viewer")).status).toBe(403);
    expect((await a.get("member", "/v1/workspaces/current/invites")).status).toBe(403);
    const p = await a.project("ORB");
    const { key } = await createAgentKey(a.h.db, a.workspaceId, { name: "Claude", projectIds: [p.id] }, { pepper: PEPPER, createdBy: a.ids.owner });
    const r = await a.req("/v1/workspaces/current/invites", { body: { email: "x@example.com" }, headers: { authorization: `Bearer ${key}` }, origin: null });
    expect(r.status).toBe(403);
    const accept = await a.req(`/v1/invites/${"x".repeat(43)}/accept`, { body: {}, headers: { authorization: `Bearer ${key}` }, origin: null });
    expect(accept.status).toBe(403);
  });

  it("self-hosted: a new person joins only through the invite (email code with the link), single use", async () => {
    const a = await api();
    await invite(a, "bea@example.com", "viewer");
    const token = a.lastInvite("bea@example.com");
    const r = await a.codeSignIn("bea@example.com", { invite: token });
    expect(r.status).toBe(200);
    expect(await json(r)).toEqual({ created: false, invite: "accepted", next: "/today" });
    const cookie = cookieOf(r);
    const boot = await json(await a.req("/v1/bootstrap", { cookie }));
    expect(boot).toMatchObject({ workspace: { id: a.workspaceId }, role: "viewer" });
    expect((await a.call("anon", "GET", `/v1/invites/${token}`)).status).toBe(410);
    expect((await a.call("anon", "GET", `/v1/invites/${token}`)).body.error).toBe("invite_used");
    // No invite, no account: a stranger can't use a code to get in.
    const s = await a.codeSignIn("stranger@example.com").catch(() => null);
    expect(s).toBeNull(); // no code was ever sent (only the no-account note)
  });

  it("hosted: a new person who comes through an invite gets no workspace of their own", async () => {
    const a = await app({ hosted: true });
    const owner = cookieOf(await a.setup());
    await a.req("/v1/workspaces/current/invites", { body: { email: "bea@example.com" }, cookie: owner });
    const r = await a.codeSignIn("bea@example.com", { invite: a.lastInvite("bea@example.com") });
    expect((await json(r)).created).toBe(false);
    const me = await json(await a.req("/v1/auth/me", { cookie: cookieOf(r) }));
    expect(me.workspaces.map((w: any) => w.name)).toEqual(["Robin's workspace"]);
  });

  it("a signed-in person accepts with POST /accept only if their proven address is the invite's", async () => {
    const a = await app({ hosted: true });
    const owner = cookieOf(await a.setup());
    const bea = cookieOf(await a.codeSignIn("bea@example.com"));
    const cy = cookieOf(await a.codeSignIn("cy@example.com"));
    await a.req("/v1/workspaces/current/invites", { body: { email: "bea@example.com" }, cookie: owner });
    const token = a.lastInvite("bea@example.com");
    const wrong = await a.req(`/v1/invites/${token}/accept`, { body: {}, cookie: cy });
    expect(wrong.status).toBe(403);
    expect((await json(wrong)).error).toBe("wrong_account");
    // An unproven address never matches.
    const [u] = await a.h.db.select().from(users).where(eq(users.email, "bea@example.com"));
    await a.h.db.update(users).set({ emailVerifiedAt: null }).where(eq(users.id, u!.id));
    expect((await a.req(`/v1/invites/${token}/accept`, { body: {}, cookie: bea })).status).toBe(403);
    await a.h.db.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, u!.id));
    const ok = await a.req(`/v1/invites/${token}/accept`, { body: {}, cookie: bea });
    expect(ok.status).toBe(200);
    expect((await json(ok)).workspace.name).toBe("Robin's workspace");
    const me = await json(await a.req("/v1/auth/me", { cookie: bea }));
    expect(me.workspace.name).toBe("Robin's workspace");
    expect(me.workspaces).toHaveLength(2);
    expect((await a.req(`/v1/invites/${token}/accept`, { body: {}, cookie: bea })).status).toBe(410);
    expect((await a.req(`/v1/invites/${token}/accept`, { body: {} })).status).toBe(401);
  });

  it("inviting the same address again refreshes the invite: new link, new role; the old link is dead", async () => {
    const a = await api();
    await invite(a, "bea@example.com", "member");
    const old = a.lastInvite("bea@example.com");
    const again = await invite(a, "bea@example.com", "viewer");
    expect(again.status).toBe(200);
    expect(again.body.invite.role).toBe("viewer");
    const fresh = a.lastInvite("bea@example.com");
    expect(fresh).not.toBe(old);
    expect((await a.call("anon", "GET", `/v1/invites/${old}`)).status).toBe(404);
    expect((await a.call("anon", "GET", `/v1/invites/${fresh}`)).body.role).toBe("viewer");
    expect(await a.h.db.select().from(invites)).toHaveLength(1);
  });

  it("someone already in the workspace is 409 already_member", async () => {
    const a = await api();
    const r = await invite(a, "member@example.com");
    expect(r.status).toBe(409);
    expect(r.body.code).toBe("already_member");
  });

  it("revoke, expiry and resend", async () => {
    const a = await api();
    const { body } = await invite(a, "bea@example.com");
    const t1 = a.lastInvite("bea@example.com");
    expect((await a.del("owner", `/v1/workspaces/current/invites/${body.invite.id}`)).status).toBe(204);
    expect((await a.call("anon", "GET", `/v1/invites/${t1}`)).body.error).toBe("invite_revoked");
    expect((await a.get("owner", "/v1/workspaces/current/invites")).body.invites).toEqual([]);
    expect((await a.del("owner", `/v1/workspaces/current/invites/${body.invite.id}`)).status).toBe(404);

    const second = await invite(a, "cy@example.com");
    const t2 = a.lastInvite("cy@example.com");
    a.clock.t = new Date(a.clock.t.getTime() + 7 * 24 * 3600 * 1000 + 1);
    expect((await a.call("anon", "GET", `/v1/invites/${t2}`)).body.error).toBe("invite_expired");
    expect((await a.get("owner", "/v1/workspaces/current/invites")).body.invites[0].state).toBe("expired");
    const re = await a.post("owner", `/v1/workspaces/current/invites/${second.body.invite.id}/resend`);
    expect(re.status).toBe(200);
    const t3 = a.lastInvite("cy@example.com");
    expect(t3).not.toBe(t2);
    expect((await a.call("anon", "GET", `/v1/invites/${t3}`)).status).toBe(200);
    expect((await a.call("anon", "GET", `/v1/invites/${t2}`)).status).toBe(404);
  });

  it("caps are counted from the database: 50 a day per workspace, and resends count", async () => {
    const a = await api();
    const { body } = await invite(a, "first@example.com");
    // 48 earlier sends today from this workspace, recorded as they would be (they survive a restart).
    await a.h.db.insert(inviteSends).values(Array.from({ length: 48 }, () => ({ workspaceId: a.workspaceId, invitedBy: null, createdAt: new Date() })));
    expect((await a.post("owner", `/v1/workspaces/current/invites/${body.invite.id}/resend`)).status).toBe(200); // the 50th
    const over = await invite(a, "one-more@example.com");
    expect(over.status).toBe(429);
    expect(over.body.error).toBe("invite_limit");
    expect(Number(over.headers.get("retry-after"))).toBeGreaterThan(3600);
    expect((await a.post("owner", `/v1/workspaces/current/invites/${body.invite.id}/resend`)).status).toBe(429);
    a.clock.t = new Date(a.clock.t.getTime() + 24 * 3600 * 1000 + 1000);
    expect((await invite(a, "one-more@example.com")).status).toBe(201);
  });

  it("300 invite emails an hour on the whole server: then 429 invite_limit_server", async () => {
    const a = await api();
    const [other] = await a.h.db.insert(workspaces).values({ name: "Lumen" }).returning();
    await a.h.db.insert(inviteSends).values(Array.from({ length: 300 }, () => ({ workspaceId: other!.id, invitedBy: null, createdAt: new Date(a.clock.t.getTime() - 60_000) })));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const r = await invite(a, "bea@example.com");
    expect(r.status).toBe(429);
    expect(r.body.error).toBe("invite_limit_server");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toBe(`invites: server-wide cap reached workspace=${a.workspaceId} sent_last_hour=300`);
    expect(String(warn.mock.calls[0]![0])).not.toContain("@");
    warn.mockRestore();
    expect(Number(r.headers.get("retry-after"))).toBeLessThanOrEqual(3600);
    a.clock.t = new Date(a.clock.t.getTime() + 3_600_000);
    expect((await invite(a, "bea@example.com")).status).toBe(201);
  });

  it("invite send records are kept a week, then purged", async () => {
    const a = await api();
    const t = a.clock.t.getTime();
    await a.h.db.insert(inviteSends).values([
      { workspaceId: a.workspaceId, invitedBy: a.ids.owner!, createdAt: new Date(t - 8 * 864e5) },
      { workspaceId: a.workspaceId, invitedBy: a.ids.owner!, createdAt: new Date(t - 6 * 864e5) },
    ]);
    expect(await purgeInviteSends(a.h.db, a.clock.t)).toBe(1);
    expect(await a.h.db.select().from(inviteSends)).toHaveLength(1);
  });

  it("names lose zero-width and bidi characters before they reach an email", () => {
    const tricky = "Sam\u202e\u2066gro.lapyap\u2069\u200b\ufeff team";
    expect(plainName(tricky)).toBe("Samgro.lapyap team");
    expect(plainName("a\u200b\u200c\u200d\u200e\u200f\u202a\u202b\u202c\u202d\u2067\u2068b")).toBe("ab");
  });

  it("50 a day per inviter across all their workspaces", async () => {
    const a = await api();
    await a.h.db.update(users).set({ createdAt: new Date(Date.now() - 7 * 864e5) }).where(eq(users.id, a.ids.owner!));
    const [other] = await a.h.db.insert(workspaces).values({ name: "Lumen" }).returning();
    await a.h.db.insert(inviteSends).values(Array.from({ length: 50 }, () => ({ workspaceId: other!.id, invitedBy: a.ids.owner!, createdAt: new Date() })));
    const r = await invite(a, "bea@example.com");
    expect(r.status).toBe(429);
    expect(r.body.error).toBe("invite_limit");
  });

  it("an account younger than a day may send 10 invites a day", async () => {
    const a = await app({ hosted: true });
    await a.setup();
    a.clock.t = new Date();
    const fresh = cookieOf(await a.codeSignIn("new@example.com"));
    const send = (i: number) => a.req("/v1/workspaces/current/invites", { body: { email: `p${i}@example.com` }, cookie: fresh });
    for (let i = 0; i < 10; i++) expect((await send(i)).status).toBe(201);
    const r = await send(10);
    expect(r.status).toBe(429);
    expect((await json(r)).error).toBe("invite_limit");
  });

  it("names people choose stay out of the subject, cut to 60 characters on their own labelled lines", async () => {
    const a = await api();
    const long = "Your account is locked\ncall +1 555 0100 now to restore access to everything you have";
    await a.patch("owner", "/v1/auth/me", { name: "Sam" });
    await a.patch("owner", "/v1/workspaces/current", { name: long });
    await invite(a, "bea@example.com");
    const msg = a.outbox.at(-1)!;
    expect(msg.subject).toBe("You're invited to a workspace on Jade");
    const line = msg.text.split("\n").find((l) => l.startsWith("Workspace: "))!;
    expect(line.length).toBeLessThanOrEqual("Workspace: ".length + 60);
    expect(line).toMatch(/…$/);
    expect(msg.text).not.toContain("locked\ncall");
    expect(msg.text.split("\n")[0]).toBe("You're invited to a workspace on Jade.");
    expect(msg.html).toContain("Invited by:");
  });

  it("503 email_not_configured when there's no email sender", async () => {
    const a = await api({ email: null });
    const r = await invite(a, "bea@example.com");
    expect(r.status).toBe(503);
    expect(r.body.error).toBe("email_not_configured");
  });
});

describe("members", () => {
  it("anyone in the workspace sees the members; seats count owners and members, not viewers", async () => {
    const a = await api();
    const r = await a.get("viewer", "/v1/workspaces/current/members");
    expect(r.status).toBe(200);
    // Earliest first; the two added in the same instant may come in either order.
    const rows = r.body.members.map((m: any) => [m.name, m.role, m.you]);
    expect(rows[0]).toEqual(["Robin", "owner", false]);
    expect(rows.slice(1).sort()).toEqual([
      ["member", "member", false],
      ["viewer", "viewer", true],
    ]);
    expect(r.body.seats).toEqual({ owners: 1, members: 1, viewers: 1, billable: 2 });
    const cur = await a.get("member", "/v1/workspaces/current");
    expect(cur.body).toMatchObject({ id: a.workspaceId, role: "member", seats: { billable: 2 }, owners: [{ name: "Robin", email: "robin@example.com" }] });
  });

  it("owners change roles; the last owner can't be demoted; non-owners can't change roles", async () => {
    const a = await api();
    expect((await a.patch("member", `/v1/workspaces/current/members/${a.ids.viewer}`, { role: "member" })).status).toBe(403);
    expect((await a.patch("owner", `/v1/workspaces/current/members/${a.ids.viewer}`, { role: "member" })).body).toEqual({ userId: a.ids.viewer, role: "member" });
    const last = await a.patch("owner", `/v1/workspaces/current/members/${a.ids.owner}`, { role: "member" });
    expect(last.status).toBe(409);
    expect(last.body.code).toBe("last_owner");
    expect((await a.patch("owner", `/v1/workspaces/current/members/${a.ids.member}`, { role: "owner" })).status).toBe(200);
    expect((await a.patch("owner", `/v1/workspaces/current/members/${a.ids.owner}`, { role: "member" })).status).toBe(200);
    expect((await a.get("owner", "/v1/workspaces/current")).body.role).toBe("member");
    expect((await a.patch("member", `/v1/workspaces/current/members/${crypto.randomUUID()}`, { role: "viewer" })).status).toBe(404);
  });

  it("removing someone ends their access at once, and their agent keys stop working", async () => {
    const a = await api();
    const p = await a.project("ORB");
    const { key } = await createAgentKey(a.h.db, a.workspaceId, { name: "Codex", projectIds: [p.id] }, { pepper: PEPPER, createdBy: a.ids.member });
    const asKey = () => a.req("/v1/tasks", { headers: { authorization: `Bearer ${key}` }, origin: null });
    expect((await asKey()).status).toBe(200);
    expect((await a.get("member", "/v1/bootstrap")).status).toBe(200);
    expect((await a.del("member", `/v1/workspaces/current/members/${a.ids.viewer}`)).status).toBe(403);
    expect((await a.del("owner", `/v1/workspaces/current/members/${a.ids.member}`)).status).toBe(204);
    const after = await a.get("member", "/v1/bootstrap");
    expect(after.status).toBe(403);
    expect(after.body.error).toBe("no_workspace");
    expect((await a.get("member", "/v1/auth/me")).body.workspace).toBeNull();
    expect((await asKey()).status).toBe(401);
    const [k] = await a.h.db.select().from(agentKeys);
    expect(k!.revokedAt).not.toBeNull();
    expect((await a.del("owner", `/v1/workspaces/current/members/${a.ids.member}`)).status).toBe(404);
  });

  it("an agent key stops the moment its creator's membership goes, even without a revoke (keyAccess is recomputed)", async () => {
    const a = await api();
    const p = await a.project("ORB");
    const { key } = await createAgentKey(a.h.db, a.workspaceId, { name: "Codex", projectIds: [p.id] }, { pepper: PEPPER, createdBy: a.ids.member });
    const asKey = () => a.req("/v1/tasks", { headers: { authorization: `Bearer ${key}` }, origin: null });
    expect((await asKey()).status).toBe(200);
    await a.h.db.delete(members).where(and(eq(members.workspaceId, a.workspaceId), eq(members.userId, a.ids.member!)));
    expect((await asKey()).status).toBe(401);
    const [k] = await a.h.db.select().from(agentKeys);
    expect(k!.revokedAt).toBeNull();
  });

  it("a co-owner who invites an address they control and is then removed can't use that invite", async () => {
    const a = await api();
    await a.patch("owner", `/v1/workspaces/current/members/${a.ids.member}`, { role: "owner" });
    // The co-owner ("member" user) invites their own second address.
    expect((await invite(a, "spare@example.com", "member", "member")).status).toBe(201);
    const token = a.lastInvite("spare@example.com");
    expect((await a.del("owner", `/v1/workspaces/current/members/${a.ids.member}`)).status).toBe(204);
    expect((await a.call("anon", "GET", `/v1/invites/${token}`)).body.error).toBe("invite_revoked");
    const r = await a.codeSignIn("spare@example.com", { invite: token }).catch((e: Error) => e);
    // A self-hosted server sends no code to an address with no account and no open invite.
    expect(r).toBeInstanceOf(Error);
    expect(await a.h.db.select().from(users).where(eq(users.email, "spare@example.com"))).toHaveLength(0);
    const logged = await a.h.db.execute(sql`select count(*)::int as n from activity where entity_type = 'invite' and action = 'delete'`);
    expect((Array.isArray(logged) ? logged : (logged as { rows: { n: number }[] }).rows)[0]).toMatchObject({ n: 1 });
  });

  it("hosted: the removed co-owner's signed-in second account can't accept either", async () => {
    const a = await app({ hosted: true });
    const owner = cookieOf(await a.setup());
    a.clock.t = new Date();
    const co = cookieOf(await a.codeSignIn("co@example.com"));
    const coId = (await json(await a.req("/v1/auth/me", { cookie: co }))).user.id;
    const ws = (await json(await a.req("/v1/auth/me", { cookie: owner }))).workspace.id;
    await a.h.db.insert(members).values({ workspaceId: ws, userId: coId, role: "owner" });
    await a.req("/v1/auth/workspace", { body: { workspaceId: ws }, cookie: co });
    expect((await a.req("/v1/workspaces/current/invites", { body: { email: "spare@example.com" }, cookie: co })).status).toBe(201);
    const token = a.lastInvite("spare@example.com");
    const spare = cookieOf(await a.codeSignIn("spare@example.com"));
    expect((await a.req(`/v1/workspaces/current/members/${coId}`, { method: "DELETE", cookie: owner })).status).toBe(204);
    const r = await a.req(`/v1/invites/${token}/accept`, { body: {}, cookie: spare });
    expect(r.status).toBe(410);
    expect((await json(r)).error).toBe("invite_revoked");
  });

  it("leaving, or no longer being an owner, revokes the invites you sent", async () => {
    const a = await api();
    await a.patch("owner", `/v1/workspaces/current/members/${a.ids.member}`, { role: "owner" });
    await invite(a, "x1@example.com", "member", "member");
    await invite(a, "x2@example.com", "member", "owner");
    await a.patch("owner", `/v1/workspaces/current/members/${a.ids.member}`, { role: "member" });
    const open = (await a.get("owner", "/v1/workspaces/current/invites")).body.invites.map((i: any) => i.email);
    expect(open).toEqual(["x2@example.com"]);
    await a.patch("owner", `/v1/workspaces/current/members/${a.ids.member}`, { role: "owner" });
    await invite(a, "x3@example.com", "member", "member");
    expect((await a.post("member", "/v1/workspaces/current/leave")).status).toBe(204);
    expect((await a.get("owner", "/v1/workspaces/current/invites")).body.invites.map((i: any) => i.email)).toEqual(["x2@example.com"]);
  });

  it("members can leave; the last owner can't", async () => {
    const a = await api();
    expect((await a.post("member", "/v1/workspaces/current/leave")).status).toBe(204);
    expect((await a.get("member", "/v1/bootstrap")).body.error).toBe("no_workspace");
    const last = await a.post("owner", "/v1/workspaces/current/leave");
    expect(last.status).toBe(409);
    expect(last.body.code).toBe("last_owner");
    expect((await a.del("owner", `/v1/workspaces/current/members/${a.ids.owner}`)).status).toBe(409);
  });

  it("only owners rename the workspace", async () => {
    const a = await api();
    expect((await a.patch("member", "/v1/workspaces/current", { name: "Orbit team" })).status).toBe(403);
    expect((await a.patch("owner", "/v1/workspaces/current", { name: "Orbit team" })).body.name).toBe("Orbit team");
    expect((await a.get("owner", "/v1/bootstrap")).body.workspace.name).toBe("Orbit team");
  });
});

describe("the waitlist belongs to the server's owner, not every workspace owner (hosted)", () => {
  it("a customer who owns their own workspace gets 403; the founder reads it", async () => {
    const a = await app({ hosted: true });
    const founder = cookieOf(await a.setup());
    await a.h.db.insert(waitlist).values({ email: "someone@example.com" });
    const customer = cookieOf(await a.codeSignIn("bea@example.com"));
    expect((await a.req("/v1/waitlist", { cookie: customer })).status).toBe(403);
    const [row] = await a.h.db.select().from(waitlist);
    expect((await a.req(`/v1/waitlist/${row!.id}`, { method: "DELETE", cookie: customer })).status).toBe(403);
    expect((await json(await a.req("/v1/waitlist", { cookie: founder }))).requests).toHaveLength(1);
  });

  it("the server admin is an explicit flag set by setup (with a verified email), not 'the oldest workspace'", async () => {
    const a = await api();
    const [founder] = await a.h.db.select().from(users).where(eq(users.email, "robin@example.com"));
    expect(founder).toMatchObject({ isServerAdmin: true });
    expect(founder!.emailVerifiedAt).not.toBeNull();
    // Another owner of the same workspace is not the server admin.
    await a.patch("owner", `/v1/workspaces/current/members/${a.ids.member}`, { role: "owner" });
    expect((await a.get("member", "/v1/waitlist")).status).toBe(403);
    expect((await a.get("owner", "/v1/waitlist")).status).toBe(200);
    expect((await a.get("owner", "/v1/auth/me")).body.user.emailVerified).toBe(true);
  });
});
