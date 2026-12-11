import { randomUUID } from "node:crypto";
import { and, desc, eq, gt, isNull, lt, sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { emailCodes } from "../db/schema.js";
import { newCode, sameHash, secretHash } from "./secrets.js";

/** Sign-in codes by email (Task 26). */
export const CODE_TTL_MS = 10 * 60_000;
/** Wrong tries a code survives; the 5th wrong try (or any try after) finds it dead. */
export const CODE_MAX_TRIES = 5;
/** A new code for the same address from the same network at most this often (routes/auth.ts, in memory). */
export const CODE_RESEND_MS = 60_000;
/** And at most this many per address and network per hour. */
export const CODES_PER_HOUR = 5;
/** Codes per address per day, whoever asks: a circuit breaker (each code still has only 5 tries). */
export const CODES_PER_DAY = 50;
/** Wrong code checks per address and browser per day: then that browser's checks are refused until it passes. */
export const FAILED_CHECKS_PER_DAY = 30;
/** Wrong code checks per address per day across every browser: total guessing on an address stops here. */
export const FAILED_CHECKS_PER_EMAIL_PER_DAY = 100;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/**
 * Which browser asked (Task 26 fix 2): HMAC(pepper, the random value in its code cookie). "The newest code" and the
 * failed-check lock are per address and browser, so a stranger asking for codes for your address can't replace or
 * burn the code you were sent, and your own network changing between asking and typing doesn't matter.
 */
export const requesterHash = (pepper: string, browser: string) => secretHash(pepper, "client", browser);

const codeHash = (pepper: string, id: string, code: string) => secretHash(pepper, "email-code", `${id}:${code}`);

/**
 * Makes a new code for an address and browser, unless the address has had 50 today (whoever asked), counted in the
 * database under the address's lock so parallel requests can't slip past. The per-network limits (one a minute, five
 * an hour) are checked before this, in routes/auth.ts. Only the HMAC is stored. Returns the code or how long to wait.
 */
export async function issueCode(
  db: Db,
  email: string,
  requester: string,
  pepper: string,
  now: Date,
): Promise<{ ok: true; id: string; code: string } | { ok: false; retryAfter: number }> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`email-code:${email}`}))`);
    const today = await tx
      .select({ createdAt: emailCodes.createdAt })
      .from(emailCodes)
      .where(and(eq(emailCodes.email, email), gt(emailCodes.createdAt, new Date(now.getTime() - DAY))))
      .orderBy(desc(emailCodes.createdAt))
      .limit(CODES_PER_DAY);
    if (today.length >= CODES_PER_DAY) {
      return { ok: false as const, retryAfter: Math.max(1, Math.ceil((today[CODES_PER_DAY - 1]!.createdAt.getTime() + DAY - now.getTime()) / 1000)) };
    }
    const id = randomUUID();
    const code = newCode();
    await tx
      .insert(emailCodes)
      .values({ id, email, codeHash: codeHash(pepper, id, code), clientHash: requester, createdAt: now, expiresAt: new Date(now.getTime() + CODE_TTL_MS) });
    return { ok: true as const, id, code };
  });
}

/** The email didn't go out: forget the code, so it doesn't count against the address. */
export async function dropCode(db: Db, id: string): Promise<void> {
  await db.delete(emailCodes).where(eq(emailCodes.id, id));
}

export type CodeCheck = { ok: true } | { ok: false; reason: "invalid"; triesLeft: number } | { ok: false; reason: "expired" } | { ok: false; reason: "locked" };

/**
 * Checks a code against the newest one this browser was sent for the address (a code another browser asked for is
 * never the target). After 30 wrong checks for the address from this browser in a day, or 100 from all browsers
 * together, checks are refused until the oldest of them is a day old. A try is reserved first with one atomic UPDATE (only
 * while the code is unused, unexpired and under 5 tries), so parallel guesses can never exceed the cap; then the
 * HMACs are compared in constant time; a right code is consumed (also atomically: used once, even under a race).
 */
export async function checkCode(db: Db, email: string, requester: string, code: string, pepper: string, now: Date): Promise<CodeCheck> {
  const since = new Date(now.getTime() - DAY);
  const wrong = sql<number>`coalesce(sum(${emailCodes.attempts} - case when ${emailCodes.consumedAt} is null then 0 else 1 end), 0)::int`;
  const [failed] = await db
    .select({ mine: sql<number>`coalesce(sum(case when ${emailCodes.clientHash} = ${requester} then ${emailCodes.attempts} - case when ${emailCodes.consumedAt} is null then 0 else 1 end else 0 end), 0)::int`, all: wrong })
    .from(emailCodes)
    .where(and(eq(emailCodes.email, email), gt(emailCodes.createdAt, since)));
  // 30 a day from this browser, and 100 a day for the address from every browser together (guessing stops there).
  if (Number(failed?.mine ?? 0) >= FAILED_CHECKS_PER_DAY || Number(failed?.all ?? 0) >= FAILED_CHECKS_PER_EMAIL_PER_DAY) return { ok: false, reason: "locked" };
  const [latest] = await db
    .select({ id: emailCodes.id })
    .from(emailCodes)
    .where(and(eq(emailCodes.email, email), eq(emailCodes.clientHash, requester)))
    .orderBy(desc(emailCodes.createdAt))
    .limit(1);
  if (!latest) return { ok: false, reason: "expired" };
  const [tried] = await db
    .update(emailCodes)
    .set({ attempts: sql`${emailCodes.attempts} + 1` })
    .where(and(eq(emailCodes.id, latest.id), isNull(emailCodes.consumedAt), lt(emailCodes.attempts, CODE_MAX_TRIES), gt(emailCodes.expiresAt, now)))
    .returning({ codeHash: emailCodes.codeHash, attempts: emailCodes.attempts });
  if (!tried) return { ok: false, reason: "expired" };
  if (!sameHash(codeHash(pepper, latest.id, code), tried.codeHash)) {
    const triesLeft = CODE_MAX_TRIES - tried.attempts;
    return triesLeft > 0 ? { ok: false, reason: "invalid", triesLeft } : { ok: false, reason: "expired" };
  }
  const [used] = await db
    .update(emailCodes)
    .set({ consumedAt: now })
    .where(and(eq(emailCodes.id, latest.id), isNull(emailCodes.consumedAt)))
    .returning({ id: emailCodes.id });
  return used ? { ok: true } : { ok: false, reason: "expired" };
}

/** Codes are kept a day (the hourly limit counts them), then the worker deletes them. */
export async function purgeEmailCodes(db: Db, now: Date): Promise<number> {
  const gone = await db.delete(emailCodes).where(lt(emailCodes.createdAt, new Date(now.getTime() - 24 * HOUR))).returning({ id: emailCodes.id });
  return gone.length;
}
