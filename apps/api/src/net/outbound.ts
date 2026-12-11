import { lookup as dnsLookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { Agent, fetch as undiciFetch } from "undici";

/**
 * The one guard for requests Jade makes to URLs someone typed (Ruling 38, reused by webhooks in
 * Ruling 43): a Custom AI provider's base URL and a webhook's URL. A URL is checked twice: as text when it
 * is saved (scheme, host name, literal IPs), and again on every request, after resolving DNS, so a name
 * that later points at an internal address (DNS rebinding) is refused. The socket itself connects only to
 * addresses that passed the check (guardedLookup), so nothing can slip in between check and connect.
 * Redirects are never followed.
 */

/** The fetch signature (the AI SDK's FetchFunction). */
export type FetchFunction = typeof globalThis.fetch;

/** A refused destination. Its message is plain and safe to show (it never carries the URL or a secret). */
export class BlockedUrlError extends Error {
  override name = "BlockedUrlError";
}

/** Our own compose services, and cloud metadata names: never a destination. */
const SERVICE_NAMES = new Set(["api", "web", "postgres", "caddy", "worker", "metadata"]);

const always = new BlockList();
always.addSubnet("0.0.0.0", 8, "ipv4"); // "this network"
always.addSubnet("169.254.0.0", 16, "ipv4"); // link-local, cloud metadata
always.addSubnet("224.0.0.0", 4, "ipv4"); // multicast
always.addSubnet("240.0.0.0", 4, "ipv4"); // reserved, broadcast
always.addSubnet("::", 96, "ipv6"); // unspecified and IPv4-compatible (::a.b.c.d); ::1 is decided below
always.addSubnet("64:ff9b::", 96, "ipv6"); // NAT64: reaches any IPv4 address, private ones included
always.addSubnet("64:ff9b:1::", 48, "ipv6"); // local-use NAT64
always.addSubnet("2002::", 16, "ipv6"); // 6to4: wraps an IPv4 address
always.addSubnet("fe80::", 10, "ipv6"); // link-local
always.addSubnet("ff00::", 8, "ipv6"); // multicast

/** ::1 sits inside ::/96 but is loopback: refused in production only, like 127.0.0.0/8. */
const loopback6 = new BlockList();
loopback6.addAddress("::1", "ipv6");

const productionOnly = new BlockList();
productionOnly.addSubnet("10.0.0.0", 8, "ipv4");
productionOnly.addSubnet("172.16.0.0", 12, "ipv4");
productionOnly.addSubnet("192.168.0.0", 16, "ipv4");
productionOnly.addSubnet("127.0.0.0", 8, "ipv4");
productionOnly.addSubnet("100.64.0.0", 10, "ipv4"); // carrier-grade NAT (also Alibaba's metadata address)
productionOnly.addAddress("::1", "ipv6");
productionOnly.addSubnet("fc00::", 7, "ipv6"); // unique local

/** One entry of OUTBOUND_BLOCKED_CIDRS. */
export interface BlockedCidr {
  address: string;
  prefix: number;
  type: "ipv4" | "ipv6";
}

/**
 * Parses OUTBOUND_BLOCKED_CIDRS: comma-separated addresses or CIDRs ("203.0.113.7", "203.0.113.0/24",
 * "2001:db8::1/128"). Empty means none. Null when any entry is invalid, so a typo stops the process at start
 * instead of quietly blocking nothing.
 */
export function parseBlockedCidrs(raw: string | undefined): BlockedCidr[] | null {
  const text = (raw ?? "").trim();
  if (!text) return [];
  const out: BlockedCidr[] = [];
  for (const part of text.split(",")) {
    const m = /^([^/\s]+)(?:\/(\d{1,3}))?$/.exec(part.trim());
    if (!m) return null;
    const address = m[1]!.replace(/^\[|\]$/g, "");
    const v = isIP(address);
    if (v === 0) return null;
    const max = v === 4 ? 32 : 128;
    const prefix = m[2] === undefined ? max : Number(m[2]);
    if (prefix > max) return null;
    out.push({ address, prefix, type: v === 4 ? "ipv4" : "ipv6" });
  }
  return out;
}

/**
 * Addresses blocked in every mode on top of the built-ins: OUTBOUND_BLOCKED_CIDRS, set once when the api or the
 * worker starts (the deploy writes the server's own public address there, so a URL can't loop back to it).
 */
let extra = new BlockList();
let extraList: BlockedCidr[] = [];

/** Replaces the extra blocklist. Returns the previous one (tests put it back). */
export function setExtraBlocked(list: BlockedCidr[]): BlockedCidr[] {
  const prev = extraList;
  const next = new BlockList();
  for (const c of list) next.addSubnet(c.address, c.prefix, c.type);
  extra = next;
  extraList = list;
  return prev;
}

/** "::ffff:10.0.0.1" and "::ffff:a00:1" are IPv4 underneath; check them as IPv4. */
function unmapped(ip: string): string {
  const m = /^::ffff:(?:0:)?(.+)$/i.exec(ip);
  if (!m) return ip;
  const rest = m[1]!;
  if (isIP(rest) === 4) return rest;
  const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(rest);
  if (!hex) return ip;
  const hi = parseInt(hex[1]!, 16);
  const lo = parseInt(hex[2]!, 16);
  return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
}

/** True when Jade must not connect to this address. Anything that isn't an IP is blocked. */
export function isBlockedIp(raw: string, nodeEnv: string): boolean {
  const ip = unmapped(raw.replace(/^\[|\]$/g, "").replace(/%.*$/, ""));
  const v = isIP(ip);
  if (v === 0) return true;
  const type = v === 4 ? "ipv4" : "ipv6";
  if (extra.check(ip, type)) return true;
  if (type === "ipv6" && loopback6.check(ip, type)) return nodeEnv === "production";
  if (always.check(ip, type)) return true;
  return nodeEnv === "production" && productionOnly.check(ip, type);
}

/** Why a URL was refused, as a code: each caller words it for its own field. */
export type OutboundRefusal = "empty" | "invalid" | "scheme" | "credentials" | "query" | "https" | "private";
export type OutboundCheck = { ok: true; url: URL } | { ok: false; code: OutboundRefusal };

const isLoopbackName = (host: string) => host === "localhost" || host.endsWith(".localhost");

/**
 * The text checks for an outbound URL (no DNS). https only; http just for localhost / 127.0.0.1 outside
 * production. No credentials or #fragment; a ?query only with `allowQuery`. Literal private addresses, our
 * own service names and (in production) loopback or single-label names are refused. Returns the parsed URL
 * with a lower-case host.
 */
export function checkOutboundUrl(raw: string, nodeEnv: string, opts: { max: number; allowQuery?: boolean }): OutboundCheck {
  const text = raw.trim();
  if (!text || text.length > opts.max) return { ok: false, code: "empty" };
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, code: "invalid" };
  }
  const prod = nodeEnv === "production";
  if (url.protocol !== "https:" && url.protocol !== "http:") return { ok: false, code: "scheme" };
  if (url.username || url.password) return { ok: false, code: "credentials" };
  if (url.hash || (url.search && !opts.allowQuery)) return { ok: false, code: "query" };
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  const bare = host.replace(/^\[|\]$/g, "");
  if (url.protocol === "http:" && (prod || (host !== "localhost" && host !== "127.0.0.1"))) return { ok: false, code: "https" };
  if (isIP(bare)) {
    if (isBlockedIp(bare, nodeEnv)) return { ok: false, code: "private" };
  } else {
    if (SERVICE_NAMES.has(host) || host.endsWith(".internal")) return { ok: false, code: "private" };
    if (prod && (isLoopbackName(host) || host.endsWith(".local") || !host.includes("."))) return { ok: false, code: "private" };
  }
  url.hostname = host;
  return { ok: true, url };
}

/** The host part (no path, no query). Null for anything unparsable. */
export function hostOf(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}

/* ---------- request time ---------- */

export type Resolver = (host: string) => Promise<{ address: string; family: number }[]>;

/** The system resolver (respects /etc/hosts and the container's DNS), every address. */
export const systemResolver: Resolver = (host) => dnsLookup(host, { all: true, verbatim: true });

/**
 * Resolves a host name and says whether any answer is a blocked address (the save-time DNS check).
 * "unresolved" when the name doesn't resolve (yet): the request-time check decides then.
 */
export async function resolvesPrivate(host: string, nodeEnv: string, resolve: Resolver = systemResolver): Promise<"private" | "public" | "unresolved"> {
  const bare = host.replace(/^\[|\]$/g, "");
  if (isIP(bare)) return isBlockedIp(bare, nodeEnv) ? "private" : "public";
  try {
    const answers = await resolve(bare);
    if (!answers.length) return "unresolved";
    return answers.some((a) => isBlockedIp(a.address, nodeEnv)) ? "private" : "public";
  } catch {
    return "unresolved";
  }
}

type LookupCallback = (err: Error | null, address?: string | { address: string; family: number }[], family?: number) => void;

/**
 * A net/tls `lookup` that resolves, refuses if ANY answer is blocked, and hands the socket only the
 * checked addresses. This is the connect-time half of the rebinding defence.
 */
export function guardedLookup(nodeEnv: string, resolve: Resolver, message: string) {
  return (hostname: string, options: { all?: boolean; family?: number | string }, callback: LookupCallback) => {
    resolve(hostname).then(
      (answers) => {
        if (answers.some((a) => isBlockedIp(a.address, nodeEnv))) return callback(new BlockedUrlError(message));
        const fam = options.family === 4 || options.family === "IPv4" ? 4 : options.family === 6 || options.family === "IPv6" ? 6 : 0;
        const list = answers.filter((a) => !fam || a.family === fam).map((a) => ({ address: a.address, family: a.family }));
        if (!list.length) return callback(Object.assign(new Error(`no usable address for ${hostname}`), { code: "ENOTFOUND" }));
        if (options.all) return callback(null, list, undefined);
        return callback(null, list[0]!.address, list[0]!.family);
      },
      (err: unknown) => callback(err instanceof Error ? err : new Error("lookup failed")),
    );
  };
}

const sharedAgents = new Map<string, Agent>();
function agentFor(nodeEnv: string, resolve: Resolver | undefined, message: string): Agent {
  const make = () => new Agent({ connect: { lookup: guardedLookup(nodeEnv, resolve ?? systemResolver, message) as never } });
  if (resolve) return make();
  const id = `${nodeEnv}\u0000${message}`;
  let a = sharedAgents.get(id);
  if (!a) sharedAgents.set(id, (a = make()));
  return a;
}

export interface GuardOptions {
  nodeEnv: string;
  /** DNS for the request-time check (and the pinned socket, when no transport is given). Tests inject one. */
  resolve?: Resolver;
  /** What actually sends the request once it passed. Default: undici with the guarded, pinned lookup. */
  transport?: FetchFunction;
  /** The text checks each request URL must pass again. */
  check: (url: URL) => { ok: true } | { ok: false; message: string };
  /** What a refused private address says. */
  privateMessage: string;
  /**
   * Redirects are never followed. "error" (default) fails the request on a 3xx; "manual" hands the 3xx
   * response back unfollowed (webhooks log its status code).
   */
  redirect?: "error" | "manual";
}

/**
 * `work`, unless `signal` aborts first: then it rejects with the signal's reason at once (a slow DNS answer
 * must not outlive a cancelled request or its timeout).
 */
export function untilAborted<T>(work: Promise<T>, signal: AbortSignal | null | undefined): Promise<T> {
  if (!signal) return work;
  if (signal.aborted) {
    work.catch(() => {});
    return Promise.reject(signal.reason ?? new DOMException("The operation was aborted.", "AbortError"));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      work.catch(() => {});
      reject(signal.reason ?? new DOMException("The operation was aborted.", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (e: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}

const urlOf = (input: Parameters<FetchFunction>[0]) => (typeof input === "string" ? input : input instanceof URL ? input.href : input.url);

/**
 * A fetch for user-typed destinations. Every request: the URL passes `check`, its host resolves to public
 * addresses only (all of them), redirects are not followed, and the socket connects through guardedLookup
 * (which checks again).
 */
export function guardedFetch({ nodeEnv, resolve, transport, check, privateMessage, redirect = "error" }: GuardOptions): FetchFunction {
  const dns = resolve ?? systemResolver;
  let send = transport;
  return async (input, init) => {
    const url = new URL(urlOf(input));
    const ok = check(url);
    if (!ok.ok) throw new BlockedUrlError(ok.message);
    const host = url.hostname.replace(/^\[|\]$/g, "");
    if (!isIP(host)) {
      const answers = await untilAborted(dns(host), init?.signal ?? (input instanceof Request ? input.signal : undefined));
      if (!answers.length) throw Object.assign(new Error(`no address for ${host}`), { code: "ENOTFOUND" });
      if (answers.some((a) => isBlockedIp(a.address, nodeEnv))) throw new BlockedUrlError(privateMessage);
    }
    if (!send) {
      const dispatcher = agentFor(nodeEnv, resolve, privateMessage);
      send = ((i: Parameters<FetchFunction>[0], o?: RequestInit) => undiciFetch(urlOf(i), { ...(o as object), dispatcher } as never)) as unknown as FetchFunction;
    }
    return send(input, { ...init, redirect });
  };
}
