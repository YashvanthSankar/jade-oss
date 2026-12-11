import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { MASTER_KEY } from "../auth/auth.test-util.js";
import { parseEnv } from "../env.js";
import { BlockedUrlError, checkOutboundUrl, guardedFetch, isBlockedIp, parseBlockedCidrs, resolvesPrivate, setExtraBlocked, untilAborted, type Resolver } from "./outbound.js";

/**
 * Task 17b: the outbound guard (Custom AI and webhooks) also refuses the server's own address
 * (OUTBOUND_BLOCKED_CIDRS), NAT64 / 6to4 / IPv4-compatible IPv6, and stops waiting on DNS when the request
 * is aborted. The deploy writes the server's address into .env once.
 */

let restore: ReturnType<typeof setExtraBlocked> | null = null;
afterEach(() => {
  if (restore) setExtraBlocked(restore);
  restore = null;
});
const block = (raw: string) => {
  const list = parseBlockedCidrs(raw);
  if (!list) throw new Error(`bad list ${raw}`);
  const prev = setExtraBlocked(list);
  restore ??= prev;
};

describe("OUTBOUND_BLOCKED_CIDRS", () => {
  it("parses addresses and CIDRs, IPv4 and IPv6; empty is none; any bad entry fails the whole list", () => {
    expect(parseBlockedCidrs("")).toEqual([]);
    expect(parseBlockedCidrs(undefined)).toEqual([]);
    expect(parseBlockedCidrs(" 203.0.113.7 , 198.51.100.0/24,2001:db8::1/128,[2001:db8::2]")).toEqual([
      { address: "203.0.113.7", prefix: 32, type: "ipv4" },
      { address: "198.51.100.0", prefix: 24, type: "ipv4" },
      { address: "2001:db8::1", prefix: 128, type: "ipv6" },
      { address: "2001:db8::2", prefix: 128, type: "ipv6" },
    ]);
    for (const bad of ["203.0.113.7/33", "2001:db8::/129", "example.com", "203.0.113.7,", ",", "1.2.3", "203.0.113.7/24/1", "203.0.113.7/-1", "203.0.113.7/x"])
      expect(parseBlockedCidrs(bad), bad).toBeNull();
  });

  it("is validated at start: the API refuses to start on a bad entry", () => {
    const base = { DATABASE_URL: "x", WEB_ORIGIN: "https://a.example.com", AGENT_KEY_PEPPER: "p".repeat(32), JADE_MASTER_KEY: MASTER_KEY };
    expect(parseEnv(base).OUTBOUND_BLOCKED_CIDRS).toBe("");
    expect(parseEnv({ ...base, OUTBOUND_BLOCKED_CIDRS: "203.0.113.7/32,2001:db8::5/128" }).OUTBOUND_BLOCKED_CIDRS).toContain("203.0.113.7");
    expect(() => parseEnv({ ...base, OUTBOUND_BLOCKED_CIDRS: "203.0.113.7/40" })).toThrow(/OUTBOUND_BLOCKED_CIDRS/);
    expect(() => parseEnv({ ...base, OUTBOUND_BLOCKED_CIDRS: "my-server" })).toThrow(/OUTBOUND_BLOCKED_CIDRS/);
  });

  it("blocks the listed addresses in every mode: literal URLs, DNS answers and IPv4-mapped forms", async () => {
    expect(isBlockedIp("203.0.113.7", "production")).toBe(false);
    block("203.0.113.7/32,2001:db8:1::5/128");
    for (const env of ["production", "development", "test"]) {
      expect(isBlockedIp("203.0.113.7", env), env).toBe(true);
      expect(isBlockedIp("::ffff:203.0.113.7", env), env).toBe(true);
      expect(isBlockedIp("2001:db8:1::5", env), env).toBe(true);
      expect(checkOutboundUrl("https://203.0.113.7/hook", env, { max: 2000 })).toEqual({ ok: false, code: "private" });
    }
    expect(isBlockedIp("203.0.113.8", "production")).toBe(false);
    const resolve: Resolver = async () => [{ address: "203.0.113.7", family: 4 }];
    expect(await resolvesPrivate("jade.example.com", "production", resolve)).toBe("private");
    const send = guardedFetch({ nodeEnv: "production", resolve, transport: async () => new Response("no"), check: () => ({ ok: true }), privateMessage: "private" });
    await expect(send("https://loop.example.com/x")).rejects.toBeInstanceOf(BlockedUrlError);
  });
});

describe("always-blocked IPv6 ranges", () => {
  it("refuses NAT64, local-use NAT64, 6to4 and IPv4-compatible addresses in every mode", () => {
    for (const env of ["production", "development"]) {
      for (const ip of ["64:ff9b::a9fe:a9fe", "64:ff9b::7f00:1", "64:ff9b::808:808", "64:ff9b:1::a00:1", "2002:a9fe:a9fe::1", "2002:0808:0808::", "::a00:1", "::169.254.169.254", "::"])
        expect(isBlockedIp(ip, env), `${ip} ${env}`).toBe(true);
      expect(checkOutboundUrl("https://[64:ff9b::a9fe:a9fe]/x", env, { max: 2000 })).toEqual({ ok: false, code: "private" });
      expect(checkOutboundUrl("https://[2002:a9fe:a9fe::1]/x", env, { max: 2000 })).toEqual({ ok: false, code: "private" });
    }
    // ::1 is still loopback: refused in production, allowed while developing (local receivers).
    expect(isBlockedIp("::1", "production")).toBe(true);
    expect(isBlockedIp("::1", "development")).toBe(false);
    // Ordinary public IPv6 is fine.
    expect(isBlockedIp("2606:4700::1111", "production")).toBe(false);
    expect(isBlockedIp("2001:4860:4860::8888", "production")).toBe(false);
  });
});

describe("request-time DNS honours the abort signal", () => {
  const never: Resolver = () => new Promise(() => {});
  const send = (resolve: Resolver) => guardedFetch({ nodeEnv: "production", resolve, transport: async () => new Response("sent"), check: () => ({ ok: true }), privateMessage: "private" });

  it("a request aborted while DNS hangs rejects at once with the abort reason, and nothing is sent", async () => {
    const ctl = new AbortController();
    const p = send(never)("https://slow-dns.example.com/x", { signal: ctl.signal });
    const reason = new Error("timed out");
    setTimeout(() => ctl.abort(reason), 10);
    await expect(p).rejects.toBe(reason);
  });

  it("an already-aborted signal (init or Request) never waits for DNS", async () => {
    await expect(send(never)("https://slow-dns.example.com/x", { signal: AbortSignal.abort(new Error("gone")) })).rejects.toThrow("gone");
    const req = new Request("https://slow-dns.example.com/x", { signal: AbortSignal.abort(new Error("req gone")) });
    await expect(send(never)(req)).rejects.toThrow("req gone");
  });

  it("a timeout signal ends a hanging lookup", async () => {
    const t0 = Date.now();
    await expect(send(never)("https://slow-dns.example.com/x", { signal: AbortSignal.timeout(30) })).rejects.toMatchObject({ name: "TimeoutError" });
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  it("untilAborted passes results and errors through, and lets go of the listener", async () => {
    const ctl = new AbortController();
    expect(await untilAborted(Promise.resolve(5), ctl.signal)).toBe(5);
    await expect(untilAborted(Promise.reject(new Error("dns failed")), ctl.signal)).rejects.toThrow("dns failed");
    expect(await untilAborted(Promise.resolve("no signal"), undefined)).toBe("no signal");
  });
});

/**
 * infra/lib.sh's ensure_outbound_blocklist, run with a stub `ip` on a scratch .env, under `set -euo pipefail` like
 * server-deploy.sh: a step that fails there stops the whole deploy, so finding nothing must not fail.
 */
describe("the deploy writes the server's own addresses once", () => {
  const LIB = fileURLToPath(new URL("../../../../infra/lib.sh", import.meta.url));
  const IP_OUTPUT = [
    "2: eth0    inet 203.0.113.7/24 brd 203.0.113.255 scope global eth0\\       valid_lft forever preferred_lft forever",
    "2: eth0    inet6 2001:db8:1::5/64 scope global \\       valid_lft forever preferred_lft forever",
    "3: docker0    inet 172.17.0.1/16 brd 172.17.255.255 scope global docker0\\       valid_lft forever preferred_lft forever",
    "5: br-0a1b2c    inet 10.203.57.1/24 brd 10.203.57.255 scope global br-0a1b2c\\       valid_lft forever preferred_lft forever",
  ].join("\n");

  function run(envText: string, ipOutput: string | null = IP_OUTPUT) {
    const dir = mkdtempSync(path.join(tmpdir(), "jade-deploy-"));
    const bin = path.join(dir, "bin");
    execFileSync("mkdir", ["-p", bin]);
    // null: an `ip` that fails (missing iproute2, no permission).
    writeFileSync(path.join(bin, "ip"), ipOutput === null ? "#!/bin/sh\nexit 1\n" : `#!/bin/sh\ncat <<'X'\n${ipOutput}\nX\n`);
    chmodSync(path.join(bin, "ip"), 0o755);
    const envFile = path.join(dir, ".env");
    writeFileSync(envFile, envText);
    const call = () =>
      execFileSync("bash", ["-c", `set -euo pipefail; source "${LIB}"; ENV_FILE="${envFile}"; ensure_outbound_blocklist; echo DEPLOY-GOES-ON`], {
        env: { PATH: `${bin}:${process.env.PATH}`, JADE_DIR: dir },
        encoding: "utf8",
      });
    return { out: call(), again: call, read: () => readFileSync(envFile, "utf8") };
  }

  it("adds the host's global addresses (not Docker's) when the line is missing, and is idempotent", () => {
    const r = run("JADE_HOST=jade.example.com\nNODE_ENV=production\n");
    expect(r.out).toContain("added (2 address(es) of this host)");
    expect(r.read()).toMatch(/\nOUTBOUND_BLOCKED_CIDRS=203\.0\.113\.7\/32,2001:db8:1::5\/128\n$/);
    const before = r.read();
    expect(r.again()).toContain("present; kept as is");
    expect(r.read()).toBe(before);
    // What it wrote is a list the API accepts.
    expect(parseBlockedCidrs(before.match(/^OUTBOUND_BLOCKED_CIDRS=(.*)$/m)![1])).toHaveLength(2);
  });

  it("never changes an existing line, and adds the sslip.io address of a host behind NAT", () => {
    const kept = run("JADE_HOST=x\nOUTBOUND_BLOCKED_CIDRS=198.51.100.9/32\n");
    expect(kept.read()).toBe("JADE_HOST=x\nOUTBOUND_BLOCKED_CIDRS=198.51.100.9/32\n");
    const nat = run("JADE_HOST=jade.198-51-100-20.sslip.io", "2: eth0    inet 10.0.0.5/24 scope global eth0");
    // The file had no final newline: the new line still starts on its own line.
    expect(nat.read()).toMatch(/^JADE_HOST=jade\.198-51-100-20\.sslip\.io\n# .*\nOUTBOUND_BLOCKED_CIDRS=10\.0\.0\.5\/32,198\.51\.100\.20\/32\n$/);
  });

  it("writes nothing when no address is found, and the deploy goes on (the next one tries again)", () => {
    // Nothing at all, only Docker's bridges, `ip` failing, and no JADE_HOST: each under set -euo pipefail.
    for (const [env, ip] of [
      ["JADE_HOST=jade.example.com\n", ""],
      ["JADE_HOST=jade.example.com\n", "3: docker0    inet 172.17.0.1/16 brd 172.17.255.255 scope global docker0"],
      ["JADE_HOST=jade.example.com\n", null],
      ["NODE_ENV=production\n", ""],
    ] as const) {
      const none = run(env, ip);
      expect(none.out).toContain("not written");
      expect(none.out).toContain("DEPLOY-GOES-ON");
      expect(none.read()).toBe(env);
    }
  });

  it("the sslip.io address is used only when it is a real IPv4 address", () => {
    for (const bad of ["256-1-1-1", "010-1-1-1", "1-1-1-999", "00-1-2-3"]) {
      const r = run(`JADE_HOST=jade.${bad}.sslip.io\n`, "");
      expect(r.out, bad).toContain("not written");
    }
    const ok = run("JADE_HOST=jade.0-1-10-255.nip.io\n", "");
    expect(ok.read()).toMatch(/\nOUTBOUND_BLOCKED_CIDRS=0\.1\.10\.255\/32\n$/);
  });

  it("warns when the line is there but empty, and leaves it alone", () => {
    const r = run("JADE_HOST=x\nOUTBOUND_BLOCKED_CIDRS=\n");
    expect(r.out).toContain("WARNING: OUTBOUND_BLOCKED_CIDRS is empty");
    expect(r.out).toContain("DEPLOY-GOES-ON");
    expect(r.read()).toBe("JADE_HOST=x\nOUTBOUND_BLOCKED_CIDRS=\n");
  });
});
