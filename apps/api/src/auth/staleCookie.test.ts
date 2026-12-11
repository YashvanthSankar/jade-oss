import { afterAll, describe, expect, it } from "vitest";
import { cookieOf, makeApp } from "./auth.test-util.js";
import { SESSION_MS } from "./sessions.js";

// Ruling 49: a session cookie the API can't use (unknown or expired token) is cleared in the 401, so a stale
// cookie never keeps sending the browser from the public landing page to /today and back to /login.

const apps: Awaited<ReturnType<typeof makeApp>>[] = [];
afterAll(async () => {
  for (const a of apps) await a.h.close();
});
const cleared = (r: Response) => /jade_session=;.*Max-Age=0/i.test(r.headers.get("set-cookie") ?? "");

describe("stale session cookies", () => {
  it("clears an unknown token", async () => {
    const a = await makeApp();
    apps.push(a);
    await a.setup();
    const r = await a.req("/v1/auth/me", { cookie: "jade_session=not-a-real-token" });
    expect(r.status).toBe(401);
    expect(cleared(r)).toBe(true);
    expect(r.headers.get("set-cookie")).toMatch(/Path=\//);
  });

  it("clears an expired session", async () => {
    const a = await makeApp();
    apps.push(a);
    const cookie = cookieOf(await a.setup());
    a.clock.t = new Date(a.clock.t.getTime() + SESSION_MS + 60_000);
    const r = await a.req("/v1/bootstrap", { cookie });
    expect(r.status).toBe(401);
    expect(cleared(r)).toBe(true);
  });

  it("clears the cookie from before the rename (the old `stw_session`) without accepting it (Ruling 51)", async () => {
    const a = await makeApp();
    apps.push(a);
    const cookie = cookieOf(await a.setup());
    const token = cookie.split("=").slice(1).join("=");
    const legacyCleared = (r: Response) => /stw_session=;.*Max-Age=0/i.test(r.headers.get("set-cookie") ?? ""); // rebrand:keep
    const old = await a.req("/v1/auth/me", { cookie: `stw_session=${token}` }); // rebrand:keep
    expect(old.status).toBe(401);
    expect(legacyCleared(old)).toBe(true);
    const both = await a.req("/v1/auth/me", { cookie: `${cookie}; stw_session=x` }); // rebrand:keep
    expect(both.status).toBe(200);
    expect(legacyCleared(both)).toBe(true);
    expect(cleared(both)).toBe(false);
  });

  it("leaves a request with no cookie, and a valid session, alone", async () => {
    const a = await makeApp();
    apps.push(a);
    const cookie = cookieOf(await a.setup());
    const none = await a.req("/v1/auth/me");
    expect(none.status).toBe(401);
    expect(none.headers.get("set-cookie")).toBeNull();
    const ok = await a.req("/v1/auth/me", { cookie });
    expect(ok.status).toBe(200);
    expect(cleared(ok)).toBe(false);
  });
});
