import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChangesPage } from "./api";
import { defaultWsUrl, pollingTransport, wsTransport, type WsOptions } from "./sync";

const page = (lastActivityId: number, hasMore = false): ChangesPage => ({ changes: [], lastActivityId, hasMore });

describe("pollingTransport", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function harness(pages: Array<ChangesPage | Error>) {
    const calls: number[] = [];
    let cursor = 0;
    const fetchPage = vi.fn(async (since: number) => {
      calls.push(since);
      const next = pages.shift() ?? page(cursor);
      if (next instanceof Error) throw next;
      return next;
    });
    const errors: unknown[] = [];
    const t = pollingTransport({ intervalMs: 2000, maxBackoffMs: 30_000, fetchPage });
    t.start({
      since: () => cursor,
      onPage: async (p) => {
        cursor = p.lastActivityId;
      },
      onError: (e) => errors.push(e),
    });
    return { t, calls, errors, fetchPage };
  }

  it("polls every 2 s and asks from the cursor", async () => {
    const h = harness([page(5), page(9)]);
    await vi.advanceTimersByTimeAsync(1999);
    expect(h.calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.calls).toEqual([0]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.calls).toEqual([0, 5]);
    h.t.stop();
  });

  it("follows hasMore at once", async () => {
    const h = harness([page(3, true), page(6, true), page(8)]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.calls).toEqual([0, 3, 6]);
    h.t.stop();
  });

  it("backs off after errors and recovers", async () => {
    const h = harness([new Error("down"), new Error("down"), page(4)]);
    await vi.advanceTimersByTimeAsync(2000); // fail 1 → wait 4 s
    expect(h.errors).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(3999);
    expect(h.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1); // fail 2 → wait 8 s
    expect(h.errors).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(7999);
    expect(h.calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1); // ok → back to 2 s
    expect(h.calls).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.calls).toEqual([0, 0, 0, 4]);
    h.t.stop();
  });

  it("stops asking while paused and fetches at once on wake", async () => {
    const h = harness([]);
    h.t.pause();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.calls).toEqual([]);
    h.t.wake();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.calls).toEqual([0]);
    h.t.stop();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.calls).toEqual([0]);
  });
});

/* ---------- WebSocket transport ---------- */

class FakeWS {
  static instances: FakeWS[] = [];
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = 0;
  sent: Array<Record<string, unknown>> = [];
  closedWith: number | null = null;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  constructor(readonly url: string) {
    FakeWS.instances.push(this);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close(code = 1000) {
    if (this.readyState === 3) return;
    this.closedWith = code;
    this.readyState = 3;
    this.onclose?.({ code });
  }
  /* server side */
  open() {
    this.readyState = 1;
    this.onopen?.({});
  }
  push(msg: unknown) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
  drop(code = 1006) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

describe("wsTransport", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeWS.instances = [];
  });
  afterEach(() => vi.useRealTimers());

  const last = () => FakeWS.instances.at(-1)!;
  const changes = (lastActivityId: number, n = 1) => ({
    type: "changes",
    changes: Array.from({ length: n }, (_, i) => ({ activityId: lastActivityId - n + 1 + i })),
    lastActivityId,
    hasMore: false,
  });

  function harness(over: Partial<WsOptions> = {}) {
    let cursor = 7;
    const pages: ChangesPage[] = [];
    const errors: unknown[] = [];
    const fallback = { start: vi.fn(), stop: vi.fn(), wake: vi.fn(), pause: vi.fn() };
    const t = wsTransport({
      url: "ws://api.test/ws",
      WebSocketImpl: FakeWS as unknown as WsOptions["WebSocketImpl"],
      fallback: () => fallback,
      random: () => 1, // no jitter: the full backoff
      ...over,
    });
    t.start({
      since: () => cursor,
      onPage: async (p) => {
        await new Promise((r) => setTimeout(r, 10)); // slow apply: pages must still go one at a time
        pages.push(p);
        cursor = p.lastActivityId;
      },
      onError: (e) => errors.push(e),
    });
    return { t, pages, errors, fallback, cursor: () => cursor };
  }

  it("says hello with the cursor on open and applies pushed pages in order, one at a time", async () => {
    const h = harness();
    expect(FakeWS.instances).toHaveLength(1);
    expect(last().url).toBe("ws://api.test/ws");
    last().open();
    expect(last().sent).toEqual([{ type: "hello", since: 7, include: ["memory", "notes", "runs"] }]);
    last().push(changes(7, 0));
    last().push(changes(9, 2));
    last().push(changes(10));
    await vi.advanceTimersByTimeAsync(15);
    expect(h.pages.map((p) => p.lastActivityId)).toEqual([7]);
    await vi.advanceTimersByTimeAsync(30);
    expect(h.pages.map((p) => p.lastActivityId)).toEqual([7, 9, 10]);
    expect(h.pages[1]).toEqual({ changes: [{ activityId: 8 }, { activityId: 9 }], lastActivityId: 9, hasMore: false });
    h.t.stop();
  });

  it("reconnects after a drop with backoff and resumes from the new cursor", async () => {
    const h = harness();
    last().open();
    last().push(changes(12));
    await vi.advanceTimersByTimeAsync(20);
    last().drop();
    expect(h.errors).toHaveLength(1); // offline until the next page
    expect(FakeWS.instances).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(999);
    expect(FakeWS.instances).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(FakeWS.instances).toHaveLength(2);
    last().open();
    expect(last().sent).toEqual([{ type: "hello", since: 12, include: ["memory", "notes", "runs"] }]);
    h.t.stop();
  });

  it("backs off with jitter between failed connects", async () => {
    const h = harness({ random: () => 0 }); // jitter floor: half the backoff
    last().drop(); // failure 1 → 2 s × 0.5
    await vi.advanceTimersByTimeAsync(999);
    expect(FakeWS.instances).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(FakeWS.instances).toHaveLength(2);
    last().drop(); // failure 2 → 4 s × 0.5
    await vi.advanceTimersByTimeAsync(1999);
    expect(FakeWS.instances).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(FakeWS.instances).toHaveLength(3);
    h.t.stop();
  });

  it("falls back to polling after 3 failed connects, and leaves the socket alone until the re-probe", async () => {
    const h = harness();
    for (let i = 0; i < 3; i++) {
      last().drop();
      await vi.advanceTimersByTimeAsync(10_000);
    }
    expect(FakeWS.instances).toHaveLength(3);
    expect(h.fallback.start).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(49_999); // fallback began at 20 s; the re-probe is due at 80 s
    expect(FakeWS.instances).toHaveLength(3);
    // The fallback's pages go through the same handlers.
    const handlers = h.fallback.start.mock.calls[0]![0] as { since(): number; onPage(p: ChangesPage): Promise<void> };
    expect(handlers.since()).toBe(7);
    const applied = handlers.onPage(page(20));
    await vi.advanceTimersByTimeAsync(10);
    await applied;
    expect(h.cursor()).toBe(20);
    h.t.stop();
    expect(h.fallback.stop).toHaveBeenCalled();
  });

  it("a successful open resets the failure count", async () => {
    const h = harness();
    last().drop();
    await vi.advanceTimersByTimeAsync(10_000);
    last().drop();
    await vi.advanceTimersByTimeAsync(10_000);
    last().open();
    last().push(changes(7, 0)); // live: the first page arrived
    last().drop();
    await vi.advanceTimersByTimeAsync(10_000);
    last().drop();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.fallback.start).not.toHaveBeenCalled();
    h.t.stop();
  });

  it("a socket that opens and closes before its first page counts as a failed connect", async () => {
    const h = harness({ random: () => 0 });
    last().open();
    last().drop(); // failure 1 → 1 s
    await vi.advanceTimersByTimeAsync(999);
    expect(FakeWS.instances).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    last().open();
    last().drop(); // failure 2 → 2 s, not the 0.5 s of a drop after going live
    await vi.advanceTimersByTimeAsync(1999);
    expect(FakeWS.instances).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    last().open();
    last().drop(); // failure 3 → polling
    expect(h.fallback.start).toHaveBeenCalledTimes(1);
    h.t.stop();
  });

  it("4401 means signed out: reports a 401 and does not reconnect", async () => {
    const h = harness();
    last().open();
    last().drop(4401);
    expect(h.errors).toHaveLength(1);
    expect(h.errors[0]).toMatchObject({ status: 401 });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(FakeWS.instances).toHaveLength(1);
    expect(h.fallback.start).not.toHaveBeenCalled();
  });

  it("4409 means the session's workspace changed (Task 26): reports workspace_changed and does not reconnect", async () => {
    const h = harness();
    last().open();
    last().drop(4409);
    expect(h.errors).toHaveLength(1);
    expect(h.errors[0]).toMatchObject({ status: 409, code: "workspace_changed" });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(FakeWS.instances).toHaveLength(1);
    expect(h.fallback.start).not.toHaveBeenCalled();
  });

  it("does not reconnect while paused, and reconnects at once on wake", async () => {
    const h = harness();
    last().open();
    h.t.pause();
    last().drop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeWS.instances).toHaveLength(1);
    h.t.wake();
    expect(FakeWS.instances).toHaveLength(2);
    h.t.stop();
  });

  it("on wake, an open socket that doesn't answer a ping within 5 s is replaced", async () => {
    const h = harness();
    last().open();
    h.t.wake();
    expect(last().sent.at(-1)).toEqual({ type: "ping" });
    last().push({ type: "pong" });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(FakeWS.instances).toHaveLength(1);
    h.t.wake();
    await vi.advanceTimersByTimeAsync(5000);
    expect(FakeWS.instances[0]!.closedWith).not.toBeNull();
    expect(FakeWS.instances).toHaveLength(2);
    h.t.stop();
  });

  it("in fallback, a wake a minute later tries the socket again and drops polling once it opens", async () => {
    const h = harness();
    for (let i = 0; i < 3; i++) {
      last().drop();
      await vi.advanceTimersByTimeAsync(10_000);
    }
    expect(h.fallback.start).toHaveBeenCalledTimes(1);
    h.t.wake(); // too soon
    expect(FakeWS.instances).toHaveLength(3);
    expect(h.fallback.wake).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(45_000); // 60 s after the last socket attempt (14 s), before the timer (80 s)
    h.t.wake();
    expect(FakeWS.instances).toHaveLength(4);
    last().open();
    expect(last().sent).toEqual([{ type: "hello", since: 7, include: ["memory", "notes", "runs"] }]);
    expect(h.fallback.stop).not.toHaveBeenCalled(); // not until the first page proves the socket works
    last().push(changes(7, 0));
    expect(h.fallback.stop).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(FakeWS.instances).toHaveLength(4);
    h.t.stop();
  });

  it("in fallback, a timer re-probes the socket about every 60 s (jittered) without any wake", async () => {
    const h = harness({ random: () => 0 }); // jitter floor: half the interval
    for (let i = 0; i < 3; i++) {
      last().drop();
      await vi.advanceTimersByTimeAsync(i === 2 ? 0 : 10_000);
    }
    expect(h.fallback.start).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(FakeWS.instances).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(FakeWS.instances).toHaveLength(4);
    last().drop(); // the API is still down: keep polling, try again later
    expect(h.fallback.stop).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(29_999);
    expect(FakeWS.instances).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(1);
    expect(FakeWS.instances).toHaveLength(5);
    last().open();
    last().push(changes(7, 0));
    expect(h.fallback.stop).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(FakeWS.instances).toHaveLength(5);
    h.t.stop();
  });

  it("a re-probe timer that lapsed while paused is re-armed on an early wake", async () => {
    const h = harness({ random: () => 0 });
    for (let i = 0; i < 3; i++) {
      last().drop();
      await vi.advanceTimersByTimeAsync(i === 2 ? 0 : 10_000);
    }
    expect(h.fallback.start).toHaveBeenCalledTimes(1); // at 20 s; last socket try at 12 s
    h.t.pause();
    await vi.advanceTimersByTimeAsync(31_000); // the 30 s probe lapses while hidden
    h.t.wake(); // 39 s since the last try: too soon to probe now, so the timer comes back
    expect(FakeWS.instances).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(FakeWS.instances).toHaveLength(4);
    h.t.stop();
  });

  it("no re-probe while paused; it resumes on wake", async () => {
    const h = harness();
    for (let i = 0; i < 3; i++) {
      last().drop();
      await vi.advanceTimersByTimeAsync(10_000);
    }
    h.t.pause();
    await vi.advanceTimersByTimeAsync(300_000);
    expect(FakeWS.instances).toHaveLength(3);
    h.t.wake();
    expect(FakeWS.instances).toHaveLength(4);
    h.t.stop();
  });

  it("stop closes the socket and never reconnects", async () => {
    const h = harness();
    last().open();
    h.t.stop();
    expect(FakeWS.instances[0]!.closedWith).toBe(1000);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(FakeWS.instances).toHaveLength(1);
    expect(h.errors).toHaveLength(0);
  });

  it("a page that fails to apply reports the error and resyncs on a fresh socket", async () => {
    let fail = true;
    const errors: unknown[] = [];
    const applied: number[] = [];
    let cursor = 3;
    const t = wsTransport({ url: "ws://x/ws", WebSocketImpl: FakeWS as unknown as WsOptions["WebSocketImpl"], fallback: () => ({ start() {}, stop() {}, wake() {}, pause() {} }), random: () => 1 });
    t.start({
      since: () => cursor,
      onPage: async (p) => {
        if (fail) throw new Error("resync fetch failed");
        applied.push(p.lastActivityId);
        cursor = p.lastActivityId;
      },
      onError: (e) => errors.push(e),
    });
    last().open();
    last().push(changes(5));
    last().push(changes(6)); // must not apply after 5 failed
    await vi.advanceTimersByTimeAsync(0);
    expect(errors).toHaveLength(1);
    expect(applied).toEqual([]);
    fail = false;
    await vi.advanceTimersByTimeAsync(1000);
    expect(FakeWS.instances).toHaveLength(2);
    last().open();
    expect(last().sent).toEqual([{ type: "hello", since: 3, include: ["memory", "notes", "runs"] }]);
    // The server resends from the unchanged cursor; this time it applies, and later pages follow.
    last().push(changes(5));
    last().push(changes(6));
    await vi.advanceTimersByTimeAsync(0);
    expect(applied).toEqual([5, 6]);
    expect(errors).toHaveLength(1);
    t.stop();
  });

  it("a page that fails in polling fallback is retried from the unchanged cursor, and sync carries on", async () => {
    let fail = true;
    const errors: unknown[] = [];
    const applied: number[] = [];
    const asked: number[] = [];
    let cursor = 3;
    const t = wsTransport({
      url: "ws://x/ws",
      WebSocketImpl: FakeWS as unknown as WsOptions["WebSocketImpl"],
      random: () => 1,
      fallback: () =>
        pollingTransport({
          intervalMs: 2000,
          fetchPage: async (since) => {
            asked.push(since);
            return page(since + 1);
          },
        }),
    });
    t.start({
      since: () => cursor,
      onPage: async (p) => {
        if (fail) {
          fail = false;
          throw new Error("resync fetch failed");
        }
        applied.push(p.lastActivityId);
        cursor = p.lastActivityId;
      },
      onError: (e) => errors.push(e),
    });
    for (let i = 0; i < 3; i++) {
      last().drop();
      await vi.advanceTimersByTimeAsync(i === 2 ? 0 : 10_000);
    }
    errors.length = 0;
    await vi.advanceTimersByTimeAsync(2000); // first poll: the page fails
    expect(asked).toEqual([3]);
    expect(errors).toHaveLength(1);
    expect(applied).toEqual([]);
    await vi.advanceTimersByTimeAsync(4000); // polling's backoff: asks again from the same cursor
    expect(asked).toEqual([3, 3]);
    expect(applied).toEqual([4]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(applied).toEqual([4, 5]);
    // The socket comes back (timer re-probe at 60 s) and its pages still apply.
    await vi.advanceTimersByTimeAsync(60_000);
    last().open();
    expect(last().sent).toEqual([{ type: "hello", since: cursor, include: ["memory", "notes", "runs"] }]);
    last().push(changes(cursor + 1));
    last().push(changes(cursor + 2));
    await vi.advanceTimersByTimeAsync(0);
    expect(applied.slice(-2)).toEqual([applied.at(-3)! + 1, applied.at(-3)! + 2]);
    t.stop();
  });
});

describe("defaultWsUrl", () => {
  it("uses NEXT_PUBLIC_WS_URL when set", () => {
    expect(defaultWsUrl({ envUrl: "ws://localhost:3101/ws", location: { protocol: "http:", host: "localhost:3100", hostname: "localhost" }, dev: true })).toBe("ws://localhost:3101/ws");
  });
  it("in development, the API on :3001", () => {
    expect(defaultWsUrl({ location: { protocol: "http:", host: "localhost:3000", hostname: "localhost" }, dev: true })).toBe("ws://localhost:3001/ws");
  });
  it("in production, /ws on the page's own origin", () => {
    expect(defaultWsUrl({ location: { protocol: "https:", host: "jade.example.com", hostname: "jade.example.com" }, dev: false })).toBe("wss://jade.example.com/ws");
  });
});
