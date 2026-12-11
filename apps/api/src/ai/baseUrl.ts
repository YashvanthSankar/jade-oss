import {
  BlockedUrlError,
  checkOutboundUrl,
  type FetchFunction,
  guardedFetch as guardedOutboundFetch,
  guardedLookup as guardedOutboundLookup,
  hostOf,
  isBlockedIp,
  type OutboundRefusal,
  type Resolver,
  systemResolver,
} from "../net/outbound.js";

/**
 * Where Ask Jade may send the workspace's AI key (Ruling 38). OpenRouter is a fixed origin. A Custom
 * provider's base URL is typed by the owner, so the server checks it twice: as text when it is saved or
 * tested (scheme, host name, literal IPs), and again on every request, after resolving DNS, so a name
 * that later points at an internal address (DNS rebinding) is refused. The socket itself connects only
 * to addresses that passed the check (guardedLookup), so nothing can slip in between check and connect.
 * The guard itself lives in net/outbound.ts (shared with webhooks); this file words it for a base URL.
 */

export { BlockedUrlError, hostOf, isBlockedIp, systemResolver };
export type { FetchFunction, Resolver };

export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
export const BASE_URL_MAX = 500;

export const PRIVATE_ADDRESS = "That base URL points to a private or internal address, which Jade won't call.";

export type BaseUrlCheck = { ok: true; url: string } | { ok: false; reason: string };

const REASON: Record<OutboundRefusal, string> = {
  empty: "Enter the provider's base URL, for example https://api.together.xyz/v1.",
  invalid: "That isn't a valid URL. It should look like https://api.together.xyz/v1.",
  scheme: "The base URL must start with https://.",
  credentials: "Leave the key out of the URL; paste it in the API key field.",
  query: "The base URL can't have a ? query or a # part.",
  https: "Use https://. Plain http:// works only for localhost while developing.",
  private: PRIVATE_ADDRESS,
};

/**
 * The text checks for a base URL (no DNS). https only; http just for localhost / 127.0.0.1 outside
 * production. Returns the normalised URL (lower-case host, no trailing slash). Reasons never echo the URL.
 */
export function checkBaseUrl(raw: string, nodeEnv: string): BaseUrlCheck {
  const r = checkOutboundUrl(raw, nodeEnv, { max: BASE_URL_MAX });
  if (!r.ok) return { ok: false, reason: r.code === "https" && nodeEnv === "production" ? "The base URL must use https://." : REASON[r.code] };
  const normal = `${r.url.origin}${r.url.pathname}`.replace(/\/+$/, "");
  return { ok: true, url: normal };
}

/* ---------- request time ---------- */

/** A net/tls `lookup` that refuses blocked answers and pins the socket to checked ones (see net/outbound.ts). */
export const guardedLookup = (nodeEnv: string, resolve: Resolver) => guardedOutboundLookup(nodeEnv, resolve, PRIVATE_ADDRESS);

export interface GuardOptions {
  nodeEnv: string;
  /** DNS for the request-time check (and the pinned socket, when no transport is given). Tests inject one. */
  resolve?: Resolver;
  /** What actually sends the request once it passed. Default: undici with the guarded, pinned lookup. */
  transport?: FetchFunction;
}

/**
 * The fetch a Custom provider uses. Every request: the URL passes checkBaseUrl, its host resolves to
 * public addresses only (all of them), redirects are refused, and the socket connects through
 * guardedLookup (which checks again).
 */
export function guardedFetch({ nodeEnv, resolve, transport }: GuardOptions): FetchFunction {
  return guardedOutboundFetch({
    nodeEnv,
    resolve,
    transport,
    privateMessage: PRIVATE_ADDRESS,
    check: (url) => {
      const c = checkBaseUrl(url.origin, nodeEnv);
      return c.ok ? { ok: true } : { ok: false, message: c.reason === PRIVATE_ADDRESS ? PRIVATE_ADDRESS : "That base URL isn't allowed." };
    },
  });
}
