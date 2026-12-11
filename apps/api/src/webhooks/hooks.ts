import { decryptSecret, encryptSecret } from "../ai/crypto.js";
import type { webhooks } from "../db/schema.js";
import { checkOutboundUrl, type OutboundRefusal } from "../net/outbound.js";
import { LEGACY_HEADER_PREFIXES } from "./signing.js";

/**
 * A webhook's stored parts (Ruling 43): its URL rules (the same outbound guard as a Custom AI provider, with
 * webhook wording), the custom header rules, and the sealed signing secret and header value
 * (AES-256-GCM under the master key, AAD = workspace id, so a row copied to another workspace won't open).
 */

export type HookRow = typeof webhooks.$inferSelect;

export const URL_MAX = 2000;
export const MAX_HOOKS_PER_WORKSPACE = 20;
export const PRIVATE_URL = "That URL points to a private or internal address, which Jade won't call.";

const REASON: Record<OutboundRefusal, string> = {
  empty: "Enter the URL Jade should send events to, for example https://example.com/hooks/jade.",
  invalid: "That isn't a valid URL. It should look like https://example.com/hooks/jade.",
  scheme: "The URL must start with https://.",
  credentials: "Leave passwords out of the URL; use the custom header for a token.",
  query: "The URL can't have a # part.",
  https: "Use https://. Plain http:// works only for localhost while developing.",
  private: PRIVATE_URL,
};

export type UrlCheck = { ok: true; url: string } | { ok: false; reason: string };

/** The text checks for a webhook URL (no DNS). A ?query is allowed (some receivers put a token there). */
export function checkWebhookUrl(raw: string, nodeEnv: string): UrlCheck {
  const r = checkOutboundUrl(raw, nodeEnv, { max: URL_MAX, allowQuery: true });
  if (!r.ok) return { ok: false, reason: r.code === "https" && nodeEnv === "production" ? "The URL must use https://." : REASON[r.code] };
  return { ok: true, url: r.url.href };
}

/** Headers Jade sets itself (or that only the transport may set): a custom header can't replace them. */
const RESERVED = new Set([
  "content-type",
  "content-length",
  "content-encoding",
  "transfer-encoding",
  "connection",
  "keep-alive",
  "host",
  "user-agent",
  "upgrade",
  "te",
  "trailer",
  "expect",
  "proxy-authorization",
  "cookie",
]);
export const HEADER_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;
export const HEADER_VALUE_MAX = 1000;

/** Null when fine; otherwise a plain reason. Names are HTTP tokens; Jade-*, the legacy prefix and transport headers are ours. */
export function headerProblem(name: string, value: string): string | null {
  if (!HEADER_NAME_RE.test(name)) return "Use letters, digits and dashes for the header name, for example Authorization.";
  const lower = name.toLowerCase();
  if (RESERVED.has(lower) || lower.startsWith("jade-") || LEGACY_HEADER_PREFIXES.some((p) => lower.startsWith(p))) return `Jade sets ${name} itself. Pick another header name.`;
  if (!value || value.length > HEADER_VALUE_MAX || /[^\t\x20-\x7e]/.test(value)) return "The header value must be plain text on one line.";
  return null;
}

export const sealSecret = (master: Buffer, workspaceId: string, secret: string) => {
  const s = encryptSecret(master, workspaceId, secret);
  return { secretCiphertext: s.ciphertext, secretIv: s.iv, secretTag: s.tag };
};

export const sealHeader = (master: Buffer, workspaceId: string, header: { name: string; value: string } | null) => {
  const h = header ? encryptSecret(master, workspaceId, header.value) : null;
  return { headerName: header?.name ?? null, headerCiphertext: h?.ciphertext ?? null, headerIv: h?.iv ?? null, headerTag: h?.tag ?? null };
};

/** The secret and the custom header in the clear, or null if they can't be opened (the master key changed). */
export function openSecrets(master: Buffer, row: HookRow): { secret: string; header: { name: string; value: string } | null } | null {
  try {
    const secret = decryptSecret(master, row.workspaceId, { ciphertext: row.secretCiphertext, iv: row.secretIv, tag: row.secretTag });
    let header: { name: string; value: string } | null = null;
    if (row.headerName && row.headerCiphertext && row.headerIv && row.headerTag) {
      header = { name: row.headerName, value: decryptSecret(master, row.workspaceId, { ciphertext: row.headerCiphertext, iv: row.headerIv, tag: row.headerTag }) };
    }
    return { secret, header };
  } catch {
    return null;
  }
}
