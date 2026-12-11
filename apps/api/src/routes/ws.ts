import { STATUS_CODES, type IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import { allowedOrigins } from "../auth/csrf.js";
import { sessionActor } from "../auth/middleware.js";
import { ACCESS_CHANNEL, COOKIE } from "../auth/sessions.js";
import type { Db, ListenFn } from "../db/client.js";
import type { Env } from "../env.js";
import { parseFeedInclude } from "../ops/changes.js";
import { Hub, type HubConn } from "../realtime/hub.js";

/** Close code for "your session ended": the client stops and signs out instead of reconnecting. */
export const CLOSE_UNAUTHORIZED = 4401;
/**
 * Close code for "this session now works in another workspace, or in none" (Task 26: a switch, or removal from the
 * workspace this socket was reading). The client reloads its state instead of resuming from a cursor that belongs to
 * the old workspace.
 */
export const CLOSE_WORKSPACE_CHANGED = 4409;
const CLOSE_POLICY = 1008;
const CLOSE_INTERNAL = 1011;
const CLOSE_TRY_AGAIN = 1013;
const CLOSE_GOING_AWAY = 1001;
/** A client this far behind on reading is closed; it reconnects and resyncs from its cursor. */
const MAX_BUFFERED_BYTES = 8 * 1024 * 1024;

export interface RealtimeOptions {
  db: Db;
  env: Pick<Env, "WEB_ORIGIN" | "NODE_ENV">;
  listen: ListenFn;
  now?: () => Date;
  /** How often each socket's session is checked again (logout, expiry, removal). */
  recheckMs?: number;
  /** Ping interval; a socket that misses 2 pongs in a row is dropped. */
  heartbeatMs?: number;
  /** A socket must say hello within this long. */
  helloTimeoutMs?: number;
  /** Rows per pushed page. */
  pageSize?: number;
  /** A socket with more than this many bytes not yet sent is closed (1013); it reconnects and resyncs. */
  maxBufferedBytes?: number;
}

interface Conn {
  ws: WebSocket;
  token: string;
  /** The person, and the workspace this socket reads (fixed for its life: a switch closes it). */
  userId: string;
  workspaceId: string;
  hub: HubConn;
  missed: number;
  joined: boolean;
  helloTimer: ReturnType<typeof setTimeout>;
}

function readCookie(header: string | undefined, name: string): string | null {
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i < 0 || part.slice(0, i).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(i + 1).trim()) || null;
    } catch {
      return null;
    }
  }
  return null;
}

function parseMessage(text: string): { type?: unknown; since?: unknown; include?: unknown; workspaceId?: unknown } | null {
  try {
    const v: unknown = JSON.parse(text);
    return v && typeof v === "object" ? v : null;
  } catch {
    return null;
  }
}

function refuse(socket: Duplex, status: number): void {
  if (socket.destroyed) return;
  socket.end(`HTTP/1.1 ${status} ${STATUS_CODES[status] ?? ""}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

/**
 * GET /ws: live change push for signed-in people (Ruling 25). It lives outside /v1 and outside Hono: it
 * attaches to the Node server's `upgrade` event, so every check runs before a socket exists and a refusal
 * is a plain HTTP status. Auth is the session cookie only (agents use REST and MCP), and the Origin must
 * be our web app, which blocks cross-site WebSocket hijacking.
 *
 * Protocol: the client sends {type:'hello', since}; the server sends {type:'changes', changes,
 * lastActivityId, hasMore} pages (the /v1/changes shape), first the catch-up (at least one page, even if
 * empty), then live. {type:'ping'} gets {type:'pong'}. Close 4401 = signed out; anything else = reconnect.
 */
export function createRealtime(o: RealtimeOptions) {
  const now = o.now ?? (() => new Date());
  const recheckMs = o.recheckMs ?? 60_000;
  const heartbeatMs = o.heartbeatMs ?? 25_000;
  const helloTimeoutMs = o.helloTimeoutMs ?? 10_000;
  const origins = allowedOrigins(o.env);
  const hub = new Hub({ db: o.db, listen: o.listen, pageSize: o.pageSize });
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4096, clientTracking: false });
  const conns = new Set<Conn>();
  const timers: ReturnType<typeof setInterval>[] = [];
  let closing = false;
  let rechecking = false;

  const maxBuffered = o.maxBufferedBytes ?? MAX_BUFFERED_BYTES;

  /** False when the socket isn't open or is too far behind (then it is closed with 1013). */
  function sendJson(ws: WebSocket, msg: unknown): boolean {
    if (ws.readyState !== ws.OPEN) return false;
    if (ws.bufferedAmount > maxBuffered) {
      ws.close(CLOSE_TRY_AGAIN, "too far behind");
      return false;
    }
    ws.send(JSON.stringify(msg));
    return true;
  }

  function onConnection(ws: WebSocket, token: string, actor: HubConn["actor"]): void {
    const c: Conn = {
      ws,
      token,
      userId: actor.userId,
      workspaceId: actor.workspaceId,
      missed: 0,
      joined: false,
      helloTimer: setTimeout(() => ws.close(CLOSE_POLICY, "hello timeout"), helloTimeoutMs),
      hub: {
        actor,
        send: (msg) => sendJson(ws, msg),
        fail: (err) => {
          const code = (err as { code?: unknown }).code;
          console.error(`realtime feed failed name=${(err as Error).name} code=${typeof code === "string" ? code : "-"}`);
          ws.close(CLOSE_INTERNAL, "feed error");
        },
      },
    };
    conns.add(c);
    ws.on("pong", () => {
      c.missed = 0;
    });
    ws.on("message", (data, isBinary) => {
      const msg = isBinary ? null : parseMessage(String(data));
      if (!msg) return ws.close(CLOSE_POLICY, "bad message");
      if (msg.type === "ping") return void sendJson(ws, { type: "pong" });
      if (msg.type !== "hello" || c.joined) return; // unknown types and repeat hellos are ignored
      const since = msg.since;
      if (typeof since !== "number" || !Number.isSafeInteger(since) || since < 0) return ws.close(CLOSE_POLICY, "bad hello");
      // The page shows another workspace than the session works in now (switched in another tab): reload, don't resume.
      if (typeof msg.workspaceId === "string" && msg.workspaceId !== c.workspaceId) return ws.close(CLOSE_WORKSPACE_CHANGED, "workspace changed");
      clearTimeout(c.helloTimer);
      c.joined = true;
      c.hub.include = parseFeedInclude(msg.include);
      hub.join(c.hub, since);
    });
    ws.on("error", () => {});
    ws.on("close", () => {
      clearTimeout(c.helloTimer);
      conns.delete(c);
      hub.leave(c.hub);
    });
  }

  function heartbeat(): void {
    for (const c of conns) {
      if (c.missed >= 2) {
        c.ws.terminate();
        continue;
      }
      c.missed++;
      c.ws.ping();
    }
  }

  /**
   * Logout or expiry closes the socket with 4401; removal from its workspace or a switch to another one closes it with
   * 4409 (the client reloads); a role change applies to the next page at once.
   */
  async function recheckConns(list: Conn[]): Promise<void> {
    for (const c of list) {
      if (c.ws.readyState !== c.ws.OPEN) continue;
      const found = await sessionActor(o.db, c.token, now()).catch(() => undefined);
      if (found === undefined) continue; // the database blinked; try next time
      if (!found) c.ws.close(CLOSE_UNAUTHORIZED, "unauthorized");
      else if (!found.actor || found.actor.workspaceId !== c.workspaceId) c.ws.close(CLOSE_WORKSPACE_CHANGED, "workspace changed");
      else c.hub.actor = found.actor;
    }
  }

  async function recheck(): Promise<void> {
    if (rechecking) return;
    rechecking = true;
    try {
      await recheckConns([...conns]);
    } finally {
      rechecking = false;
    }
  }

  /** A NOTIFY on jade_access names a person whose access just changed: re-check their sockets now. */
  function onAccess(userId: string): void {
    const mine = [...conns].filter((c) => c.userId === userId);
    if (mine.length) void recheckConns(mine).catch(() => {});
  }
  let unlistenAccess: (() => Promise<void>) | null = null;

  async function authorize(req: IncomingMessage): Promise<{ status: number } | { token: string; actor: HubConn["actor"] }> {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    if (path !== "/ws" || req.method !== "GET") return { status: 404 };
    if (closing) return { status: 503 };
    const origin = req.headers.origin;
    if (!origin || !origins.has(origin)) return { status: 403 };
    if (req.headers.authorization) return { status: 401 }; // people only; agents use REST and MCP
    const token = readCookie(req.headers.cookie, COOKIE);
    if (!token) return { status: 401 };
    const found = await sessionActor(o.db, token, now());
    if (!found) return { status: 401 };
    // Signed in but in no workspace (Task 26): nothing to read.
    return found.actor ? { token, actor: found.actor } : { status: 403 };
  }

  return {
    hub,

    /** Starts the LISTEN and the heartbeat and re-check timers. */
    async start(): Promise<void> {
      await hub.start();
      unlistenAccess = await o.listen(ACCESS_CHANNEL, onAccess);
      timers.push(setInterval(heartbeat, heartbeatMs), setInterval(() => void recheck(), recheckMs));
      for (const t of timers) t.unref();
    },

    /** For the Node server's `upgrade` event. */
    handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
      const onError = () => socket.destroy();
      socket.on("error", onError);
      authorize(req).then(
        (r) => {
          if ("status" in r) return refuse(socket, r.status);
          if (socket.destroyed || closing) return refuse(socket, 503);
          wss.handleUpgrade(req, socket, head, (ws) => {
            socket.off("error", onError);
            onConnection(ws, r.token, r.actor);
          });
        },
        (err) => {
          const code = (err as { code?: unknown }).code;
          console.error(`ws upgrade failed name=${(err as Error).name} code=${typeof code === "string" ? code : "-"}`);
          refuse(socket, 503);
        },
      );
    },

    /** Closes every socket (1001, so clients reconnect to the next process) and stops listening. */
    async close(): Promise<void> {
      closing = true;
      for (const t of timers.splice(0)) clearInterval(t);
      for (const c of conns) {
        clearTimeout(c.helloTimer);
        c.ws.close(CLOSE_GOING_AWAY, "server restarting");
      }
      await hub.stop();
      await unlistenAccess?.().catch(() => {});
      unlistenAccess = null;
      // Sockets that don't finish the closing handshake quickly are cut.
      const left = [...conns];
      if (left.length) setTimeout(() => left.forEach((c) => c.ws.terminate()), 1000).unref();
      wss.close();
    },
  };
}

export type Realtime = ReturnType<typeof createRealtime>;
