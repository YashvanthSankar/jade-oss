/**
 * Request access (Ruling 48): what the public landing page may send to POST /v1/waitlist.
 * Plain TypeScript with no dependencies, so the landing page can check the form without loading zod.
 */

export const WAITLIST_EMAIL_MAX = 254;
export const WAITLIST_NOTE_MAX = 500;

export type WaitlistInput = { email: string; note: string | null };
export type WaitlistCheck = { ok: true; value: WaitlistInput } | { ok: false; field: "email" | "note" | "body" };

// One @, something on each side, a dot and a 2+ letter ending in the domain; no spaces, brackets or quotes.
const EMAIL = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:".]{2,}$/;
/** Control characters (other than tab and line breaks for notes), checked by code point. */
const hasControl = (s: string, allowBreaks: boolean) => {
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (allowBreaks && (c === 9 || c === 10 || c === 13)) continue;
    if (c < 32 || c === 127) return true;
  }
  return false;
};

/** Validates and normalises a request-access body: the email lower-cased and trimmed; an empty note becomes null. */
export function checkWaitlist(input: unknown): WaitlistCheck {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return { ok: false, field: "body" };
  const body = input as Record<string, unknown>;
  for (const k of Object.keys(body)) if (k !== "email" && k !== "note") return { ok: false, field: "body" };
  if (typeof body.email !== "string") return { ok: false, field: "email" };
  const email = body.email.trim().toLowerCase();
  if (email.length > WAITLIST_EMAIL_MAX || hasControl(email, false) || !EMAIL.test(email) || email.includes("..")) return { ok: false, field: "email" };
  let note: string | null = null;
  if (body.note !== undefined && body.note !== null) {
    if (typeof body.note !== "string") return { ok: false, field: "note" };
    const n = body.note.trim();
    if (n.length > WAITLIST_NOTE_MAX || hasControl(n, true)) return { ok: false, field: "note" };
    note = n || null;
  }
  return { ok: true, value: { email, note } };
}
