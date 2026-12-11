/**
 * Out-of-band confirmation for Ask Jade (Ruling 29). A gated tool call (any delete, a big or forced
 * undo, a bulk change) answers needsConfirmation with a confirmationKey; the person presses Confirm in the
 * panel, which POSTs that key to /v1/chat/confirm. Only such a recorded agreement unlocks the repeated
 * call: typed "yes" or anything the model writes does not. An agreement belongs to one user, expires
 * CONFIRM_TTL_MS after it is recorded, and is used once.
 *
 * Kept in memory, like the rate limiters: the API is one process in Stage 1, and an agreement lost to a
 * restart only means pressing Confirm again.
 */

export const CONFIRM_TTL_MS = 10 * 60_000;
/** Hard cap on stored agreements; expired ones are swept first, then the oldest go. */
const MAX_ENTRIES = 10_000;

export interface ConfirmationStore {
  /** Records `user`'s agreement to `key` (replacing an earlier one); returns when it expires. */
  record(user: string, key: string): Date;
  /** Uses the agreement if it exists, is unused and has not expired. Synchronous: no two callers both win. */
  consume(user: string, key: string): boolean;
  /** Gives a used agreement back (the call it unlocked changed nothing). Does nothing once expired. */
  release(user: string, key: string): void;
  /** Number of agreements held (tests and monitoring). */
  size(): number;
}

/** The consume/release pair bound to one user, as the AI tools see it. */
export interface UserConfirmations {
  consume(key: string): boolean;
  release(key: string): void;
}

export function createConfirmationStore(opts: { ttlMs?: number; now?: () => Date } = {}): ConfirmationStore {
  const ttl = opts.ttlMs ?? CONFIRM_TTL_MS;
  const now = opts.now ?? (() => new Date());
  const entries = new Map<string, { expiresAt: number; used: boolean }>();
  const id = (user: string, key: string) => `${user}\u0000${key}`;

  const sweep = (t: number) => {
    for (const [k, e] of entries) if (e.expiresAt <= t) entries.delete(k);
    // Map iteration is insertion order, so this drops the oldest first.
    for (const k of entries.keys()) {
      if (entries.size < MAX_ENTRIES) break;
      entries.delete(k);
    }
  };

  return {
    record(user, key) {
      const t = now().getTime();
      sweep(t);
      const k = id(user, key);
      entries.delete(k);
      entries.set(k, { expiresAt: t + ttl, used: false });
      return new Date(t + ttl);
    },
    consume(user, key) {
      const e = entries.get(id(user, key));
      if (!e || e.used || e.expiresAt <= now().getTime()) return false;
      e.used = true;
      return true;
    },
    release(user, key) {
      const e = entries.get(id(user, key));
      if (e && e.used && e.expiresAt > now().getTime()) e.used = false;
    },
    size: () => entries.size,
  };
}

export function forUser(store: ConfirmationStore, user: string): UserConfirmations {
  return { consume: (key) => store.consume(user, key), release: (key) => store.release(user, key) };
}
