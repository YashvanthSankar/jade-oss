import { once } from "node:events";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { serve } from "@hono/node-server";
import WebSocket from "ws";
import type { ListenFn } from "../db/client.js";
import type { Api, Who } from "../routes/routes.test-util.js";
import { createRealtime, type RealtimeOptions } from "../routes/ws.js";

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Msg = any;

/** A ws test client that records every message and how the socket closed. */
export class Client {
  readonly msgs: Msg[] = [];
  readonly closed: Promise<{ code: number; reason: string }>;
  private waiters: (() => void)[] = [];
  constructor(readonly ws: WebSocket) {
    ws.on("message", (data) => {
      this.msgs.push(JSON.parse(String(data)));
      for (const w of this.waiters.splice(0)) w();
    });
    this.closed = new Promise((resolve) => ws.on("close", (code, reason) => resolve({ code, reason: String(reason) })));
  }
  hello(since: number) {
    this.ws.send(JSON.stringify({ type: "hello", since }));
  }
  send(v: unknown) {
    this.ws.send(typeof v === "string" ? v : JSON.stringify(v));
  }
  /** Every change row received so far, in arrival order. */
  changes(): Msg[] {
    return this.msgs.filter((m) => m.type === "changes").flatMap((m) => m.changes);
  }
  /** Resolves once `pred()` is true, or rejects after `ms`. */
  async until(pred: () => boolean, ms = 1000, what = "condition"): Promise<void> {
    const end = Date.now() + ms;
    while (!pred()) {
      const left = end - Date.now();
      if (left <= 0) throw new Error(`timed out waiting for ${what} (${this.msgs.length} msgs: ${JSON.stringify(this.msgs).slice(0, 400)})`);
      await new Promise<void>((r) => {
        const t = setTimeout(r, left);
        this.waiters.push(() => {
          clearTimeout(t);
          r();
        });
      });
    }
  }
  /** Waits until at least `n` change rows have arrived. */
  waitChanges(n: number, ms = 1000) {
    return this.until(() => this.changes().length >= n, ms, `${n} changes`);
  }
  /** Waits for the n-th `changes` message (1-based). */
  waitMessages(n: number, ms = 1000) {
    return this.until(() => this.msgs.filter((m) => m.type === "changes").length >= n, ms, `${n} messages`);
  }
  close() {
    this.ws.close();
    return this.closed;
  }
}

export interface WsHarness {
  url: string;
  rt: ReturnType<typeof createRealtime>;
  /** Opens a socket as `who` (cookie + the app's Origin unless overridden). Rejects with the HTTP status on refusal. */
  open(who: Who, opts?: { origin?: string | null; headers?: Record<string, string>; autoPong?: boolean }): Promise<Client>;
  /** Opens, says hello from `since` (default: the user's current cursor) and waits for the first page. */
  connect(who: Who, since?: number): Promise<Client>;
  /** The HTTP status a refused upgrade got. */
  refusal(who: Who, opts?: { origin?: string | null; headers?: Record<string, string>; path?: string }): Promise<number>;
  close(): Promise<void>;
}

export async function startWs(api: Api, opts: Partial<Omit<RealtimeOptions, "db" | "env">> & { listen?: ListenFn } = {}): Promise<WsHarness> {
  const rt = createRealtime({ db: api.h.db, env: api.env, listen: opts.listen ?? api.h.listen, now: () => api.clock.t, ...opts });
  await rt.start();
  const server = serve({ fetch: api.app.fetch, port: 0, hostname: "127.0.0.1" }) as Server;
  if (!server.listening) await once(server, "listening");
  server.on("upgrade", rt.handleUpgrade);
  const port = (server.address() as AddressInfo).port;
  const base = `ws://127.0.0.1:${port}`;
  const url = `${base}/ws`;
  const clients: Client[] = [];

  const headersFor = (who: Who, o: { origin?: string | null; headers?: Record<string, string> } = {}) => {
    const h: Record<string, string> = { ...o.headers };
    if (o.origin !== null) h.origin = o.origin ?? api.env.WEB_ORIGIN;
    if (api.cookies[who]) h.cookie = api.cookies[who]!;
    return h;
  };

  const open: WsHarness["open"] = (who, o = {}) =>
    new Promise((resolve, reject) => {
      const ws = new WebSocket(url, { headers: headersFor(who, o), autoPong: o.autoPong ?? true });
      ws.once("open", () => {
        const c = new Client(ws);
        clients.push(c);
        resolve(c);
      });
      ws.once("unexpected-response", (_req, res) => {
        reject(Object.assign(new Error(`refused ${res.statusCode}`), { status: res.statusCode }));
        ws.terminate();
      });
      ws.once("error", (e) => reject(e));
    });

  return {
    url,
    rt,
    open,
    async connect(who, since) {
      const c = await open(who);
      const cursor = since ?? (await api.get(who, "/v1/bootstrap")).body.lastActivityId;
      c.hello(cursor);
      await c.waitMessages(1);
      return c;
    },
    refusal(who, o = {}) {
      return new Promise((resolve, reject) => {
        const ws = new WebSocket(`${base}${o.path ?? "/ws"}`, { headers: headersFor(who, o) });
        ws.once("open", () => {
          ws.terminate();
          reject(new Error("upgrade was accepted"));
        });
        ws.once("unexpected-response", (_req, res) => {
          resolve(res.statusCode ?? 0);
          ws.terminate();
        });
        ws.once("error", () => {});
      });
    },
    async close() {
      for (const c of clients) c.ws.terminate();
      await rt.close();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}
