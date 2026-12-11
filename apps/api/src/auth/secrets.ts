import { createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

/**
 * HMAC(pepper, purpose + value), hex: how Jade stores sign-in codes and invite tokens (Task 26), the same pepper
 * pattern as agent keys. The purpose keeps one kind of secret from ever matching another.
 */
export function secretHash(pepper: string, purpose: "email-code" | "invite" | "client" | "connect", value: string): string {
  return createHmac("sha256", pepper).update(`${purpose}\u0000${value}`).digest("hex");
}

/** Constant-time comparison of two hex hashes of the same length (false for anything malformed). */
export function sameHash(a: string, b: string): boolean {
  if (!/^[0-9a-f]{64}$/.test(a) || !/^[0-9a-f]{64}$/.test(b)) return false;
  return timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}

/** A six-digit code, uniformly random, leading zeros kept. */
export const newCode = () => String(randomInt(0, 1_000_000)).padStart(6, "0");

/** 256 random bits, url-safe: invite tokens and OAuth state, nonce and PKCE verifiers. */
export const newToken = () => randomBytes(32).toString("base64url");
