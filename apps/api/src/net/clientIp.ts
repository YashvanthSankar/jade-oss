import type { Context } from "hono";
import { getConnInfo } from "@hono/node-server/conninfo";

/** Parses an IPv4 or IPv6 literal into a 128-bit bigint (IPv4 becomes IPv4-mapped ::ffff:a.b.c.d). */
export function parseIp(input: string): bigint | null {
  let s = input.trim();
  const zone = s.indexOf("%");
  if (zone >= 0) s = s.slice(0, zone);
  const v4 = (t: string): bigint | null => {
    const p = t.split(".");
    if (p.length !== 4) return null;
    let n = 0n;
    for (const part of p) {
      if (!/^\d{1,3}$/.test(part) || Number(part) > 255) return null;
      n = (n << 8n) | BigInt(part);
    }
    return n;
  };
  if (!s.includes(":")) {
    const n = v4(s);
    return n === null ? null : (0xffffn << 32n) | n;
  }
  // IPv6, possibly with an embedded dotted IPv4 tail
  let tail: bigint[] = [];
  const lastColon = s.lastIndexOf(":");
  const last = s.slice(lastColon + 1);
  if (last.includes(".")) {
    const n = v4(last);
    if (n === null) return null;
    tail = [n >> 16n, n & 0xffffn];
    s = s.slice(0, lastColon + 1) + "0:0";
  }
  const dbl = s.split("::");
  if (dbl.length > 2) return null;
  const groups = (t: string) => (t === "" ? [] : t.split(":"));
  const head = groups(dbl[0]!);
  const rest = dbl.length === 2 ? groups(dbl[1]!) : [];
  const fill = 8 - head.length - rest.length;
  if (dbl.length === 2 ? fill < 1 : fill !== 0) return null;
  const all = dbl.length === 2 ? [...head, ...Array<string>(fill).fill("0"), ...rest] : head;
  if (all.length !== 8) return null;
  let n = 0n;
  for (const g of all) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return null;
    n = (n << 16n) | BigInt(parseInt(g, 16));
  }
  if (tail.length) n = (n & ~0xffffffffn) | (tail[0]! << 16n) | tail[1]!;
  return n;
}

export interface Cidr {
  base: bigint;
  mask: bigint;
}

/** "10.0.0.0/8", "::1/128" or a bare address (host route). Returns null when invalid. */
export function parseCidr(input: string): Cidr | null {
  const [addr, len, extra] = input.trim().split("/");
  if (!addr || extra !== undefined) return null;
  const ip = parseIp(addr);
  if (ip === null) return null;
  const v6 = addr.includes(":");
  const max = v6 ? 128 : 32;
  const bits = len === undefined ? max : /^\d+$/.test(len) ? Number(len) : -1;
  if (bits < 0 || bits > max) return null;
  const prefix = v6 ? bits : bits + 96; // IPv4 lives in the low 32 bits of the mapped form
  const mask = prefix === 0 ? 0n : ((1n << BigInt(prefix)) - 1n) << BigInt(128 - prefix);
  return { base: ip & mask, mask };
}

export function ipInCidrs(ip: string, cidrs: string): boolean {
  const n = parseIp(ip);
  if (n === null) return false;
  return cidrs
    .split(",")
    .map(parseCidr)
    .some((c) => c !== null && (n & c.mask) === c.base);
}

/**
 * The client address for rate limiting. The socket peer comes from Node's
 * connection info (`getConnInfo`, i.e. `c.env.incoming.socket.remoteAddress`;
 * tests pass that binding as the third argument of `app.request`). Only when the
 * peer is inside TRUSTED_PROXY_CIDRS do we read X-Forwarded-For, and then from the
 * right: each proxy appends the address it saw, so the rightmost entry that is not
 * itself a trusted proxy is the client. Entries to its left were written by the
 * client and can be forged. An unparsable hop stops the walk (the peer is used);
 * if every hop is a trusted proxy, the leftmost one is the best we know.
 */
export function clientIp(c: Context, trustedCidrs: string): string {
  let peer = "unknown";
  try {
    peer = getConnInfo(c).remote.address ?? "unknown";
  } catch {
    // no socket info available
  }
  if (peer === "unknown" || !ipInCidrs(peer, trustedCidrs)) return peer;
  const hops = (c.req.header("x-forwarded-for") ?? "")
    .split(",")
    .map((h) => h.trim())
    .filter(Boolean);
  for (let i = hops.length - 1; i >= 0; i--) {
    const hop = hops[i]!;
    if (parseIp(hop) === null) return peer;
    if (!ipInCidrs(hop, trustedCidrs)) return hop;
  }
  return hops[0] ?? peer;
}

/**
 * The key a per-address rate limit counts under (Task 26 fix): an IPv4 address as is, an IPv6 address by its /64
 * (one customer usually holds a whole /64, so counting single addresses would let them rotate past the limit).
 * Anything unparsable is used as given.
 */
export function rateKey(ip: string): string {
  const n = parseIp(ip);
  if (n === null) return ip;
  if (n >> 32n === 0xffffn) return ip.replace(/^::ffff:/i, ""); // IPv4 (or IPv4-mapped)
  const top = n >> 64n;
  const groups = [48n, 32n, 16n, 0n].map((s) => ((top >> s) & 0xffffn).toString(16));
  return `${groups.join(":")}::/64`;
}

/** clientIp grouped for rate limits (rateKey). */
export const clientKey = (c: Context, trustedCidrs: string): string => rateKey(clientIp(c, trustedCidrs));
