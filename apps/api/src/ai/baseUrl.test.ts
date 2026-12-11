import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BlockedUrlError, OPENROUTER_BASE_URL, checkBaseUrl, guardedFetch, guardedLookup, isBlockedIp, type Resolver } from "./baseUrl.js";

const ok = (raw: string, env = "production") => checkBaseUrl(raw, env);
const okUrl = (raw: string, env = "production") => {
  const r = checkBaseUrl(raw, env);
  return r.ok ? r.url : `REJECTED: ${r.reason}`;
};

describe("checkBaseUrl", () => {
  it("accepts public https URLs and normalises the trailing slash", () => {
    expect(okUrl("https://api.together.xyz/v1")).toBe("https://api.together.xyz/v1");
    expect(okUrl("https://api.together.xyz/v1/")).toBe("https://api.together.xyz/v1");
    expect(okUrl("  https://LiteLLM.Example.com:8443/v1  ")).toBe("https://litellm.example.com:8443/v1");
    expect(okUrl(OPENROUTER_BASE_URL)).toBe(OPENROUTER_BASE_URL);
    expect(okUrl("https://8.8.8.8/v1")).toBe("https://8.8.8.8/v1");
  });

  it("requires https; http only for localhost or 127.0.0.1 outside production", () => {
    expect(ok("http://api.together.xyz/v1").ok).toBe(false);
    expect(ok("http://localhost:11434/v1").ok).toBe(false);
    expect(ok("http://127.0.0.1:11434/v1").ok).toBe(false);
    expect(ok("http://localhost:11434/v1", "development").ok).toBe(true);
    expect(ok("http://127.0.0.1:11434/v1", "development").ok).toBe(true);
    expect(ok("http://127.0.0.1:11434/v1", "test").ok).toBe(true);
    expect(ok("http://api.together.xyz/v1", "development").ok).toBe(false);
    expect(ok("http://10.0.0.5/v1", "development").ok).toBe(false);
    for (const bad of ["ftp://example.com", "file:///etc/passwd", "javascript:alert(1)", "not a url", "", "//example.com/v1"]) expect(ok(bad).ok).toBe(false);
  });

  it("rejects credentials, query strings, fragments and very long URLs", () => {
    expect(ok("https://user:pass@example.com/v1").ok).toBe(false);
    expect(ok("https://example.com/v1?x=1").ok).toBe(false);
    expect(ok("https://example.com/v1#x").ok).toBe(false);
    expect(ok(`https://example.com/${"a".repeat(600)}`).ok).toBe(false);
  });

  it("rejects link-local and metadata addresses everywhere", () => {
    for (const env of ["production", "development"]) {
      for (const u of ["https://169.254.169.254/latest", "https://[fe80::1]/v1", "https://0.0.0.0/v1", "https://[::]/v1", "https://[::ffff:169.254.169.254]/v1", "https://224.0.0.1/v1", "https://metadata.google.internal/v1"]) {
        expect(ok(u, env).ok, `${u} in ${env}`).toBe(false);
      }
    }
  });

  it("rejects private and loopback ranges in production only", () => {
    const priv = ["https://10.1.2.3/v1", "https://172.16.0.1/v1", "https://172.31.255.255/v1", "https://192.168.1.10/v1", "https://127.0.0.1/v1", "https://127.8.8.8/v1", "https://[::1]/v1", "https://[fc00::1]/v1", "https://[fd12:3456::1]/v1", "https://[::ffff:10.0.0.1]/v1", "https://[::ffff:7f00:1]/v1"];
    for (const u of priv) {
      expect(ok(u).ok, u).toBe(false);
      expect(ok(u, "development").ok, `${u} in development`).toBe(true);
    }
    expect(ok("https://172.32.0.1/v1").ok).toBe(true);
    expect(ok("https://11.0.0.1/v1").ok).toBe(true);
  });

  it("rejects the docker service names always, and localhost / bare names in production", () => {
    for (const name of ["api", "web", "postgres", "caddy", "worker", "API"]) {
      expect(ok(`https://${name}/v1`).ok).toBe(false);
      expect(ok(`https://${name}:3001/v1`, "development").ok).toBe(false);
    }
    expect(ok("https://localhost/v1").ok).toBe(false);
    expect(ok("https://foo.localhost/v1").ok).toBe(false);
    expect(ok("https://jade-postgres-1/v1").ok).toBe(false);
    expect(ok("https://localhost/v1", "development").ok).toBe(true);
    expect(ok("https://api.example.com/v1").ok).toBe(true); // "api" only as the whole host
  });

  it("gives a plain reason, never echoing the URL", () => {
    const r = checkBaseUrl("https://10.0.0.1/v1?token=SECRET123", "production");
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.reason).not.toContain("SECRET123");
      expect(r.reason.length).toBeLessThan(140);
    }
  });
});

describe("isBlockedIp", () => {
  it("classifies addresses by environment", () => {
    expect(isBlockedIp("169.254.169.254", "development")).toBe(true);
    expect(isBlockedIp("10.0.0.1", "production")).toBe(true);
    expect(isBlockedIp("10.0.0.1", "development")).toBe(false);
    expect(isBlockedIp("100.100.100.200", "production")).toBe(true); // CGNAT range (Alibaba metadata)
    expect(isBlockedIp("8.8.8.8", "production")).toBe(false);
    expect(isBlockedIp("2606:4700::1111", "production")).toBe(false);
    expect(isBlockedIp("fe80::abcd", "development")).toBe(true);
    expect(isBlockedIp("::ffff:192.168.0.1", "production")).toBe(true);
    expect(isBlockedIp("not-an-ip", "development")).toBe(true);
  });
});

/* ---------- request-time DNS checks ---------- */

const resolverOf = (map: Record<string, string[]>): Resolver & { calls: string[] } => {
  const calls: string[] = [];
  const fn = (async (host: string) => {
    calls.push(host);
    const list = map[host];
    if (!list) throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: "ENOTFOUND" });
    return list.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
  }) as Resolver & { calls: string[] };
  fn.calls = calls;
  return fn;
};

describe("guardedFetch", () => {
  afterEach(() => vi.restoreAllMocks());

  it("resolves the host at request time and passes a public address through, with redirects off", async () => {
    const resolve = resolverOf({ "api.together.xyz": ["104.18.1.1"] });
    const transport = vi.fn(async () => new Response("{}", { status: 200 }));
    const f = guardedFetch({ nodeEnv: "production", resolve, transport });
    const r = await f("https://api.together.xyz/v1/chat/completions", { method: "POST", body: "{}" });
    expect(r.status).toBe(200);
    expect(resolve.calls).toEqual(["api.together.xyz"]);
    expect(transport).toHaveBeenCalledOnce();
    expect((transport.mock.calls[0] as unknown[])[1]).toMatchObject({ method: "POST", redirect: "error" });
  });

  it("blocks a hostname that resolves to a private or metadata address (DNS rebinding)", async () => {
    const transport = vi.fn(async () => new Response("{}"));
    for (const addr of ["10.0.0.7", "169.254.169.254", "127.0.0.1", "::1", "fd00::5"]) {
      const f = guardedFetch({ nodeEnv: "production", resolve: resolverOf({ "evil.example.com": ["104.18.1.1", addr] }), transport });
      await expect(f("https://evil.example.com/v1/chat/completions", {})).rejects.toBeInstanceOf(BlockedUrlError);
    }
    expect(transport).not.toHaveBeenCalled();
  });

  it("re-checks the URL itself on every request (literal IPs, http, docker names)", async () => {
    const transport = vi.fn(async () => new Response("{}"));
    const f = guardedFetch({ nodeEnv: "production", resolve: resolverOf({}), transport });
    for (const u of ["https://169.254.169.254/v1", "http://example.com/v1", "https://postgres/v1", "https://10.0.0.1/v1"]) await expect(f(u, {})).rejects.toBeInstanceOf(BlockedUrlError);
    expect(transport).not.toHaveBeenCalled();
  });

  it("a host that doesn't resolve fails as a connection error, not a block", async () => {
    const f = guardedFetch({ nodeEnv: "production", resolve: resolverOf({}), transport: vi.fn() });
    const err = await f("https://nowhere.example.com/v1", {}).catch((e: unknown) => e);
    expect(err).not.toBeInstanceOf(BlockedUrlError);
    expect((err as { code?: string }).code).toBe("ENOTFOUND");
  });
});

describe("guardedLookup (the connect-time check)", () => {
  const lookupOnce = (lookup: ReturnType<typeof guardedLookup>, host: string, options: { all?: boolean; family?: number }) =>
    new Promise<{ err: Error | null; address?: unknown; family?: number }>((resolve) => {
      lookup(host, options, (err: Error | null, address?: unknown, family?: number) => resolve({ err, address, family }));
    });

  it("returns the checked addresses (single or all) and pins the socket to them", async () => {
    const lookup = guardedLookup("production", resolverOf({ "api.together.xyz": ["104.18.1.1", "2606:4700::1"] }));
    expect(await lookupOnce(lookup, "api.together.xyz", {})).toEqual({ err: null, address: "104.18.1.1", family: 4 });
    expect(await lookupOnce(lookup, "api.together.xyz", { all: true })).toEqual({
      err: null,
      address: [
        { address: "104.18.1.1", family: 4 },
        { address: "2606:4700::1", family: 6 },
      ],
      family: undefined,
    });
    expect((await lookupOnce(lookup, "api.together.xyz", { family: 6 })).address).toBe("2606:4700::1");
  });

  it("fails when DNS answers a private address at connect time, even if it was public a moment earlier", async () => {
    let n = 0;
    const flip: Resolver = async () => [{ address: n++ === 0 ? "104.18.1.1" : "10.0.0.7", family: 4 }];
    const transport = vi.fn(async () => new Response("{}"));
    // The request-time check sees the public address ...
    await guardedFetch({ nodeEnv: "production", resolve: flip, transport })("https://rebind.example.com/v1", {});
    // ... and the connect-time lookup sees the private one and refuses.
    const r = await lookupOnce(guardedLookup("production", flip), "rebind.example.com", { all: true });
    expect(r.err).toBeInstanceOf(BlockedUrlError);
  });

  it("the real transport refuses a rebind between the request-time check and the connect", async () => {
    let n = 0;
    const flip: Resolver = async () => [{ address: n++ === 0 ? "104.18.1.1" : "127.0.0.1", family: 4 }];
    const err = await guardedFetch({ nodeEnv: "production", resolve: flip })("https://rebind.example.com/v1", {}).catch((e: unknown) => e);
    expect(n).toBe(2); // checked at request time, then again by the socket's own lookup
    let e: unknown = err;
    while (e && !(e instanceof BlockedUrlError)) e = (e as { cause?: unknown }).cause;
    expect(e).toBeInstanceOf(BlockedUrlError);
  });

  it("works end to end through the real pinned transport (a local server, development only)", async () => {
    const server = createServer((_req, res) => res.end("pong"));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;
    try {
      const resolve = resolverOf({ localhost: ["127.0.0.1"] });
      const dev = guardedFetch({ nodeEnv: "development", resolve });
      expect(await (await dev(`http://localhost:${port}/v1`, {})).text()).toBe("pong");
      // The same server is refused in production (http and loopback).
      await expect(guardedFetch({ nodeEnv: "production", resolve })(`http://localhost:${port}/v1`, {})).rejects.toBeInstanceOf(BlockedUrlError);
    } finally {
      server.close();
    }
  });
});
