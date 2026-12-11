import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Webhook signatures (Ruling 43), Stripe-style: `Jade-Signature: t=<unix seconds>,v1=<hex>` where v1 is
 * HMAC-SHA256 over `${t}.${body}` keyed with the hook's secret (the whole `whsec_…` string, as UTF-8). The
 * timestamp is signed too, so a receiver that checks it (5 minutes) can refuse replays.
 */

export const SIGNATURE_HEADER = "Jade-Signature";
/**
 * Header prefixes under earlier names (Ruling 51). Every delivery also carries its signature, event and delivery id
 * under these, with the same values, during a grace period, so receivers written for an old name keep verifying.
 * scripts/rebrand.mjs adds one on a rename; remove them in a later release.
 */
export const LEGACY_HEADER_PREFIXES = ["steward-"]; // rebrand:legacy=header
export const SECRET_PREFIX = "whsec_";
/** How old a signed timestamp may be before verifySignature refuses it. */
export const TOLERANCE_SECONDS = 300;

/** A new signing secret: whsec_ + 32 random bytes as base64url. */
export const newSecret = () => `${SECRET_PREFIX}${randomBytes(32).toString("base64url")}`;

export const signatureOf = (secret: string, t: number, body: string) => createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");

/** The header value for `body` signed at unix time `t`. */
export const signatureHeader = (secret: string, t: number, body: string) => `t=${t},v1=${signatureOf(secret, t, body)}`;

/**
 * What a receiver does (infra/README.md has the same steps as a snippet): parse t and every v1, refuse a
 * timestamp outside the tolerance, and compare in constant time against the HMAC of the RAW body.
 */
export function verifySignature(secret: string, header: string | null | undefined, body: string, opts: { now?: number; toleranceSeconds?: number } = {}): boolean {
  if (!header) return false;
  let t: number | null = null;
  const sigs: string[] = [];
  for (const part of header.split(",")) {
    const [k, v] = part.trim().split("=", 2);
    if (k === "t" && v && /^\d+$/.test(v)) t = Number(v);
    if (k === "v1" && v) sigs.push(v);
  }
  if (t === null || !sigs.length) return false;
  const now = Math.floor((opts.now ?? Date.now()) / 1000);
  if (Math.abs(now - t) > (opts.toleranceSeconds ?? TOLERANCE_SECONDS)) return false;
  const want = Buffer.from(signatureOf(secret, t, body), "hex");
  return sigs.some((s) => /^[0-9a-f]{64}$/.test(s) && timingSafeEqual(Buffer.from(s, "hex"), want));
}
