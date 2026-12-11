export interface RateLimiter {
  /** Seconds to wait if `key` is over its limit, else 0. Does not count. */
  retryAfter(key: string): number;
  /** Counts one event (e.g. a failed attempt) against `key`. */
  record(key: string): void;
  /** Atomic check-and-count: reserves a slot and returns 0, or returns the wait in seconds without counting. */
  take(key: string): number;
  /** Gives back the most recent slot of `key` (e.g. after a success). */
  release(key: string): void;
  /** Number of keys currently held in memory (for tests and monitoring). */
  size(): number;
}

/** In-memory sliding window: at most `max` recorded events per `windowMs` per key. */
export function createRateLimiter(opts: { max: number; windowMs: number; now?: () => Date }): RateLimiter {
  const now = opts.now ?? (() => new Date());
  const hits = new Map<string, number[]>();
  let lastSweep = now().getTime();
  /** Drops keys whose events have all left the window, at most once per window, so memory stays bounded. */
  const sweep = () => {
    const t = now().getTime();
    if (t - lastSweep < opts.windowMs) return;
    lastSweep = t;
    for (const [k, arr] of hits) if (arr[arr.length - 1]! <= t - opts.windowMs) hits.delete(k);
  };
  const live = (key: string): number[] => {
    const t = now().getTime();
    const arr = (hits.get(key) ?? []).filter((x) => x > t - opts.windowMs);
    if (arr.length) hits.set(key, arr);
    else hits.delete(key);
    return arr;
  };
  return {
    retryAfter(key) {
      const arr = live(key);
      if (arr.length < opts.max) return 0;
      const oldest = arr[arr.length - opts.max]!;
      return Math.max(1, Math.ceil((oldest + opts.windowMs - now().getTime()) / 1000));
    },
    take(key) {
      const wait = this.retryAfter(key);
      if (wait === 0) this.record(key);
      return wait;
    },
    release(key) {
      const arr = live(key);
      arr.pop();
      if (arr.length) hits.set(key, arr);
      else hits.delete(key);
    },
    size: () => hits.size,
    record(key) {
      sweep();
      const arr = live(key);
      arr.push(now().getTime());
      hits.set(key, arr);
    },
  };
}
