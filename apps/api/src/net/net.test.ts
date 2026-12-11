import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { ipInCidrs, parseCidr, parseIp, clientIp } from "./clientIp.js";
import { createRateLimiter } from "./rateLimit.js";
import { isCidrList, parseEnv } from "../env.js";

const DEFAULT = "127.0.0.1/32,::1/128,172.16.0.0/12,192.168.0.0/16";

describe("cidr matching", () => {
  it("matches IPv4 ranges", () => {
    expect(ipInCidrs("172.18.0.5", DEFAULT)).toBe(true);
    expect(ipInCidrs("172.32.0.1", DEFAULT)).toBe(false);
    expect(ipInCidrs("192.168.1.1", DEFAULT)).toBe(true);
    expect(ipInCidrs("8.8.8.8", DEFAULT)).toBe(false);
  });
  it("matches IPv6 and IPv4-mapped", () => {
    expect(ipInCidrs("::1", DEFAULT)).toBe(true);
    expect(ipInCidrs("::ffff:127.0.0.1", DEFAULT)).toBe(true);
    expect(ipInCidrs("::ffff:8.8.8.8", DEFAULT)).toBe(false);
    expect(ipInCidrs("2001:db8::1", "2001:db8::/32")).toBe(true);
    expect(ipInCidrs("2001:db9::1", "2001:db8::/32")).toBe(false);
  });
  it("rejects junk", () => {
    expect(parseIp("999.1.1.1")).toBeNull();
    expect(parseCidr("10.0.0.0/33")).toBeNull();
    expect(ipInCidrs("not-an-ip", DEFAULT)).toBe(false);
  });
});

describe("TRUSTED_PROXY_CIDRS", () => {
  const base = {
    DATABASE_URL: "postgres://x",
    WEB_ORIGIN: "https://jade.example.com",
    AGENT_KEY_PEPPER: "p".repeat(32),
    JADE_MASTER_KEY: Buffer.alloc(32, 7).toString("base64"),
  };
  it("accepts a list of CIDRs and bare addresses, and has a default", () => {
    expect(parseEnv({ ...base, TRUSTED_PROXY_CIDRS: "10.203.57.0/24" }).TRUSTED_PROXY_CIDRS).toBe("10.203.57.0/24");
    expect(parseEnv({ ...base, TRUSTED_PROXY_CIDRS: "10.0.0.1, ::1/128,2001:db8::/32" }).TRUSTED_PROXY_CIDRS).toContain("::1/128");
    expect(parseEnv(base).TRUSTED_PROXY_CIDRS).toContain("127.0.0.1/32");
  });
  it("refuses to start on a CIDR that doesn't parse", () => {
    for (const bad of ["10.0.0.0/33", "10.0.0/24", "10.0.0.0/24,", "", "caddy", "10.0.0.0/8,,::1", "::1/129", "1.2.3.4/x"]) {
      expect(() => parseEnv({ ...base, TRUSTED_PROXY_CIDRS: bad }), bad).toThrow(/TRUSTED_PROXY_CIDRS/);
    }
    expect(isCidrList("10.0.0.0/8, 192.168.0.0/16")).toBe(true);
  });
});

describe("clientIp", () => {
  const app = new Hono().get("/", (c) => c.text(clientIp(c, DEFAULT)));
  const get = (peer: string, xff?: string) =>
    app.request("/", { headers: xff ? { "x-forwarded-for": xff } : {} }, { incoming: { socket: { remoteAddress: peer } } });
  it("uses X-Forwarded-For from a trusted proxy", async () => {
    expect(await (await get("::ffff:172.18.0.2", "9.9.9.9")).text()).toBe("9.9.9.9");
    expect(await (await get("127.0.0.1", " 9.9.9.9 ")).text()).toBe("9.9.9.9");
  });
  it("reads X-Forwarded-For from the right: entries the client wrote can't pick its address", async () => {
    // The client sent "X-Forwarded-For: 1.1.1.1"; Caddy appended the address it really saw.
    expect(await (await get("127.0.0.1", " 1.1.1.1 , 2.2.2.2")).text()).toBe("2.2.2.2");
    // A trusted inner proxy hop on the right is skipped.
    expect(await (await get("127.0.0.1", "1.1.1.1, 172.18.0.3")).text()).toBe("1.1.1.1");
    // Every hop is a trusted proxy: the leftmost is the best we know.
    expect(await (await get("127.0.0.1", "192.168.1.4, 172.18.0.3")).text()).toBe("192.168.1.4");
  });
  it("falls back to the peer when X-Forwarded-For is junk or empty", async () => {
    expect(await (await get("127.0.0.1", "1.1.1.1, not-an-ip")).text()).toBe("127.0.0.1");
    expect(await (await get("127.0.0.1", " , ")).text()).toBe("127.0.0.1");
    expect(await (await get("127.0.0.1")).text()).toBe("127.0.0.1");
  });
  it("ignores a forged header from an untrusted peer", async () => {
    expect(await (await get("203.0.113.9", "1.1.1.1")).text()).toBe("203.0.113.9");
  });
});

describe("rate limiter", () => {
  it("limits per key over a sliding window", () => {
    let t = 0;
    const l = createRateLimiter({ max: 2, windowMs: 1000, now: () => new Date(t) });
    l.record("a");
    l.record("a");
    expect(l.retryAfter("a")).toBeGreaterThan(0);
    expect(l.retryAfter("b")).toBe(0);
    t = 1001;
    expect(l.retryAfter("a")).toBe(0);
  });
});

describe("rate limiter take/release", () => {
  it("take reserves atomically; release gives the slot back", () => {
    const l = createRateLimiter({ max: 2, windowMs: 1000, now: () => new Date(0) });
    expect(l.take("k")).toBe(0);
    expect(l.take("k")).toBe(0);
    expect(l.take("k")).toBeGreaterThan(0);
    l.release("k");
    expect(l.take("k")).toBe(0);
  });
});
