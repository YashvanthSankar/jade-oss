import { ApiError, bootstrap, changesSince, type ChangesPage, FEED_INCLUDE, setShownWorkspace } from "./api";
import { store as defaultStore, type JadeStore } from "./store";

/**
 * How change pages reach the client: a WebSocket that pushes /v1/changes pages from the cursor
 * (wsTransport), falling back to polling /v1/changes (pollingTransport) when the socket can't connect.
 */
export interface Transport {
  /** Begin delivering pages after `since()`. `onPage` must finish before the next page is asked for. */
  start(handlers: TransportHandlers): void;
  stop(): void;
  /** Fetch now (tab became visible, window focused, or a push arrived). */
  wake(): void;
  /** Stop asking while the tab is hidden. */
  pause(): void;
}

export interface TransportHandlers {
  since(): number;
  /** The workspace the page shows (Task 26): the socket's hello names it, and the server closes 4409 if the session moved on. */
  workspaceId?(): string | null;
  onPage(page: ChangesPage): Promise<void>;
  onError(err: unknown): void;
}

export interface PollingOptions {
  intervalMs?: number;
  maxBackoffMs?: number;
  fetchPage?: (since: number, signal: AbortSignal) => Promise<ChangesPage>;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
}

/** Polls every 2 s; follows `hasMore` at once; doubles the wait after each error up to 30 s. */
export function pollingTransport(opts: PollingOptions = {}): Transport {
  const interval = opts.intervalMs ?? 2000;
  const maxBackoff = opts.maxBackoffMs ?? 30_000;
  const fetchPage = opts.fetchPage ?? ((since, signal) => changesSince(since, 200, signal));
  const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = opts.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));

  let h: TransportHandlers | null = null;
  let timer: unknown = null;
  let running = false;
  let paused = false;
  let inFlight: AbortController | null = null;
  let failures = 0;

  const schedule = (ms: number) => {
    if (timer !== null) clearTimer(timer);
    timer = running && !paused ? setTimer(tick, ms) : null;
  };

  async function tick() {
    timer = null;
    if (!running || paused || !h || inFlight) return;
    const ctl = new AbortController();
    inFlight = ctl;
    try {
      let page: ChangesPage;
      do {
        page = await fetchPage(h.since(), ctl.signal);
        if (ctl.signal.aborted) return;
        await h.onPage(page);
      } while (page.hasMore && running && !paused);
      failures = 0;
      schedule(interval);
    } catch (err) {
      if (ctl.signal.aborted) return;
      failures++;
      h.onError(err);
      schedule(Math.min(maxBackoff, interval * 2 ** failures));
    } finally {
      if (inFlight === ctl) inFlight = null;
    }
  }

  return {
    start(handlers) {
      h = handlers;
      running = true;
      paused = false;
      schedule(interval);
    },
    stop() {
      running = false;
      inFlight?.abort();
      inFlight = null;
      schedule(0);
    },
    wake() {
      if (!running) return;
      paused = false;
      failures = 0;
      if (!inFlight) schedule(0);
    },
    pause() {
      paused = true;
      schedule(0);
    },
  };
}

export interface WsOptions {
  /** Where the socket connects; defaults to defaultWsUrl(). */
  url?: string;
  /** The WebSocket constructor (tests pass a fake). */
  WebSocketImpl?: new (url: string) => WebSocketLike;
  /** The transport used after `maxFailures` connects fail in a row. */
  fallback?: () => Transport;
  maxFailures?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  /** 0..1; the wait is backoff × (0.5 + 0.5 × random()). */
  random?: () => number;
  /** On wake, an open socket must answer a ping within this long or it is replaced. */
  pingTimeoutMs?: number;
  /** In fallback, the socket is tried again on a timer about this often (jittered), and on a wake this long after the last try. */
  reprobeMs?: number;
  now?: () => number;
}

/** The part of the browser WebSocket the transport uses. */
export interface WebSocketLike {
  readonly readyState: number;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code: number }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

const OPEN = 1;
/** Close code the API uses when the session has ended. */
export const CLOSE_UNAUTHORIZED = 4401;
/** Close code the API uses when the session now works in another workspace, or in none (Task 26). */
export const CLOSE_WORKSPACE_CHANGED = 4409;

/**
 * The socket URL. NEXT_PUBLIC_WS_URL wins (scripts/dev.sh sets it to the API's port); otherwise the dev
 * API on :3001, and in production /ws on the page's own origin (Caddy sends it to the API).
 */
export function defaultWsUrl(
  o: { envUrl?: string; location?: Pick<Location, "protocol" | "host" | "hostname">; dev?: boolean } = {},
): string {
  const envUrl = o.envUrl ?? process.env.NEXT_PUBLIC_WS_URL;
  if (envUrl) return envUrl;
  const loc = o.location ?? window.location;
  if (o.dev ?? process.env.NODE_ENV === "development") return `ws://${loc.hostname}:3001/ws`;
  return `${loc.protocol === "https:" ? "wss" : "ws"}://${loc.host}/ws`;
}

/**
 * Live pages over a WebSocket. On open it says hello with the cursor, and the server answers with the
 * catch-up pages, then pushes new ones; pages are applied strictly one at a time. A socket counts as
 * connected only once its first page arrives. A dropped socket reconnects with jittered backoff and
 * resumes from the cursor, so nothing is missed. After `maxFailures` connects fail in a row it falls back
 * to polling, and re-probes the socket about every `reprobeMs` (and on wake); polling stops once a socket
 * delivers its first page.
 * Close code 4401 means signed out. While paused (tab hidden) an open socket stays open, but a dropped
 * one waits for wake to reconnect.
 */
export function wsTransport(opts: WsOptions = {}): Transport {
  const maxFailures = opts.maxFailures ?? 3;
  const base = opts.baseBackoffMs ?? 1000;
  const maxBackoff = opts.maxBackoffMs ?? 30_000;
  const random = opts.random ?? Math.random;
  const pingTimeout = opts.pingTimeoutMs ?? 5000;
  const reprobeMs = opts.reprobeMs ?? 60_000;
  const now = opts.now ?? Date.now;
  const makeFallback = opts.fallback ?? (() => pollingTransport());

  let h: TransportHandlers | null = null;
  let running = false;
  let paused = false;
  let sock: WebSocketLike | null = null;
  /** The current socket delivered its first page (so the connect counts as a success). */
  let live = false;
  let failures = 0;
  let lastAttempt = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let pingTimer: ReturnType<typeof setTimeout> | null = null;
  let probeTimer: ReturnType<typeof setTimeout> | null = null;
  let fallback: Transport | null = null;
  /** Pages queue here; a socket's pages are dropped once that socket is replaced. */
  let queue: Promise<void> = Promise.resolve();
  let generation = 0;
  /** Pages that failed to apply in a row; each one restarts the socket a little later. */
  let applyFailures = 0;

  const clear = () => {
    if (reconnectTimer) clearTimeout(reconnectTimer);
    if (pingTimer) clearTimeout(pingTimer);
    reconnectTimer = pingTimer = null;
  };

  /** Forget the current socket without hearing its close event. */
  const detach = (code: number) => {
    const s = sock;
    sock = null;
    generation++;
    if (pingTimer) clearTimeout(pingTimer);
    pingTimer = null;
    if (!s) return;
    s.onopen = s.onmessage = s.onclose = s.onerror = null;
    try {
      s.close(code);
    } catch {
      // already closed
    }
  };

  /** Runs `job` after every earlier page; the shared queue itself never rejects, so one bad page can't block the rest. */
  const serial = (job: () => Promise<void>): Promise<void> => {
    const p = queue.then(job);
    queue = p.catch(() => {});
    return p;
  };

  const enqueue = (gen: number, page: ChangesPage) => {
    void serial(async () => {
      if (gen !== generation || !h) return;
      try {
        await h.onPage(page);
        applyFailures = 0;
      } catch (err) {
        if (gen !== generation) return;
        h.onError(err);
        // The cursor didn't move past the failed page: start over on a fresh socket from it.
        detach(4000);
        schedule(base * 2 ** applyFailures++);
      }
    });
  };

  function connect(): void {
    if (!running || !h) return;
    clear();
    const Impl = opts.WebSocketImpl ?? (WebSocket as unknown as new (url: string) => WebSocketLike);
    lastAttempt = now();
    live = false;
    const gen = ++generation;
    let s: WebSocketLike;
    try {
      s = new Impl(opts.url ?? defaultWsUrl());
    } catch {
      onClosed(1006);
      return;
    }
    sock = s;
    s.onopen = () => {
      if (gen !== generation || !h) return;
      const workspaceId = h.workspaceId?.() ?? undefined;
      s.send(JSON.stringify({ type: "hello", since: h.since(), include: FEED_INCLUDE, ...(workspaceId ? { workspaceId } : {}) }));
    };
    s.onmessage = (ev) => {
      if (gen !== generation) return;
      let msg: { type?: unknown } & Partial<ChangesPage>;
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      if (msg.type === "pong") {
        if (pingTimer) clearTimeout(pingTimer);
        pingTimer = null;
      } else if (msg.type === "changes" && Array.isArray(msg.changes) && typeof msg.lastActivityId === "number") {
        if (!live) {
          live = true;
          failures = 0;
          endFallback();
        }
        enqueue(gen, { changes: msg.changes, lastActivityId: msg.lastActivityId, hasMore: msg.hasMore === true });
      }
    };
    s.onerror = () => {};
    s.onclose = (ev) => {
      if (gen !== generation) return;
      sock = null;
      generation++;
      onClosed(ev.code);
    };
  }

  function onClosed(code: number): void {
    if (pingTimer) clearTimeout(pingTimer);
    pingTimer = null;
    if (!running || !h) return;
    if (code === CLOSE_UNAUTHORIZED || code === CLOSE_WORKSPACE_CHANGED) {
      running = false;
      clear();
      h.onError(code === CLOSE_UNAUTHORIZED ? new ApiError(401, "unauthorized") : new ApiError(409, "workspace_changed"));
      return;
    }
    if (fallback) {
      armProbe(); // a probe from fallback failed; keep polling and try again later
      return;
    }
    if (!live) failures++;
    h.onError(new ApiError(0, "network"));
    if (failures >= maxFailures) {
      startFallback();
      return;
    }
    schedule(failures === 0 ? base : base * 2 ** failures);
  }

  function schedule(ms: number): void {
    if (reconnectTimer) clearTimeout(reconnectTimer);
    reconnectTimer = null;
    if (!running || paused) return;
    const wait = Math.min(maxBackoff, ms) * (0.5 + 0.5 * random());
    reconnectTimer = setTimeout(connect, wait);
  }

  function startFallback(): void {
    if (!h) return;
    const handlers = h;
    fallback = makeFallback();
    fallback.start({
      since: () => handlers.since(),
      // Serialized with any socket pages, so the store sees one page at a time. A rejection reaches
      // polling, which reports it and asks again from the unchanged cursor.
      onPage: (page) => serial(() => handlers.onPage(page)),
      onError: (err) => handlers.onError(err),
    });
    if (paused) fallback.pause();
    armProbe();
  }

  function endFallback(): void {
    if (probeTimer) clearTimeout(probeTimer);
    probeTimer = null;
    fallback?.stop();
    fallback = null;
  }

  /** While polling, try the socket again in about `reprobeMs`, so an API restart doesn't leave us polling. */
  function armProbe(): void {
    if (probeTimer) clearTimeout(probeTimer);
    probeTimer = null;
    if (!running || !fallback) return;
    probeTimer = setTimeout(
      () => {
        probeTimer = null;
        if (!running || !fallback) return;
        if (paused) return; // wake re-probes
        if (sock) armProbe();
        else connect();
      },
      reprobeMs * (0.5 + 0.5 * random()),
    );
  }

  return {
    start(handlers) {
      h = handlers;
      running = true;
      paused = false;
      failures = 0;
      connect();
    },
    stop() {
      running = false;
      clear();
      detach(1000);
      endFallback();
    },
    wake() {
      if (!running) return;
      paused = false;
      if (fallback) {
        fallback.wake();
        if (sock) return;
        if (now() - lastAttempt >= reprobeMs) connect();
        else if (!probeTimer) armProbe(); // the timer lapsed while paused
        return;
      }
      if (!sock) {
        connect();
        return;
      }
      // After sleep the socket may be dead without knowing it: ask, and replace it if it doesn't answer.
      if (sock.readyState === OPEN && !pingTimer) {
        sock.send(JSON.stringify({ type: "ping" }));
        pingTimer = setTimeout(() => {
          pingTimer = null;
          detach(4000);
          connect();
        }, pingTimeout);
      }
    },
    pause() {
      paused = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = null;
      fallback?.pause();
    },
  };
}

export type SyncStatus = "booting" | "live" | "offline" | "signed_out";

export interface SyncHandle {
  stop(): void;
}

export interface SyncOptions {
  store?: JadeStore;
  transport?: Transport;
  onStatus?: (s: SyncStatus) => void;
  /** Called when the session is gone (401 from bootstrap or the feed). */
  onSignedOut?: () => void;
  /** The session moved to another workspace (409 workspace_changed, or the socket closed 4409): reload (Task 26). */
  onWorkspaceChanged?: () => void;
  /** Signed in, but in no workspace (403 no_workspace from bootstrap or the feed). */
  onNoWorkspace?: () => void;
}

/**
 * Loads the workspace (bootstrap), then follows the changes feed from its cursor: pushed over the
 * WebSocket, or polled when the socket can't connect. Pauses while the tab is hidden and catches up the
 * moment it is visible or focused again.
 */
export function startSync(opts: SyncOptions = {}): SyncHandle {
  const store = opts.store ?? defaultStore;
  const transport = opts.transport ?? (typeof WebSocket === "undefined" ? pollingTransport() : wsTransport());
  let stopped = false;

  const signedOut = (err: unknown) => err instanceof ApiError && err.status === 401;
  const status = (s: SyncStatus) => opts.onStatus?.(s);

  const onVisibility = () => {
    if (document.visibilityState === "hidden") transport.pause();
    else transport.wake();
  };
  const onFocus = () => transport.wake();
  const onOnline = () => transport.wake();

  function stop() {
    if (stopped) return;
    stopped = true;
    transport.stop();
    setShownWorkspace(null);
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("online", onOnline);
    }
  }

  function fail(err: unknown) {
    if (signedOut(err)) {
      status("signed_out");
      stop();
      opts.onSignedOut?.();
    } else if (err instanceof ApiError && err.status === 409 && err.code === "workspace_changed") {
      stop();
      opts.onWorkspaceChanged?.();
    } else if (err instanceof ApiError && err.status === 403 && err.code === "no_workspace") {
      stop();
      opts.onNoWorkspace?.();
    } else {
      status("offline");
    }
  }

  (async () => {
    status("booting");
    let retry = 1000;
    for (;;) {
      if (stopped) return;
      try {
        const b = await bootstrap();
        if (stopped) return;
        store.getState().load(b);
        setShownWorkspace(b.workspace.id);
        break;
      } catch (err) {
        fail(err);
        if (stopped) return;
        await new Promise((r) => setTimeout(r, retry));
        retry = Math.min(retry * 2, 30_000);
      }
    }
    if (stopped) return;
    status("live");
    transport.start({
      since: () => store.getState().lastActivityId,
      workspaceId: () => store.getState().workspace?.id ?? null,
      async onPage(page) {
        await store.getState().applyChanges(page.changes, page.lastActivityId);
        status("live");
      },
      onError: fail,
    });
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", onFocus);
    window.addEventListener("online", onOnline);
    if (document.visibilityState === "hidden") transport.pause();
  })();

  return { stop };
}
