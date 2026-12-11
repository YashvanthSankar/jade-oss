import type { UserActor } from "../auth/middleware.js";
import type { Db, ListenFn } from "../db/client.js";
import { changesPage, type ChangesPage, type FeedInclude } from "../ops/changes.js";

/** The NOTIFY channel the ops engine writes '<workspaceId>:<lastActivityId>' to. */
export const CHANNEL = "jade";

export type ChangesMessage = { type: "changes" } & ChangesPage;

/** One subscriber, as the hub sees it. The socket layer owns the transport. */
export interface HubConn {
  /** Who is reading. The session re-check replaces it, so role changes apply to the next page. */
  actor: UserActor;
  /** Returns false when the socket can't take it (closed, or too far behind); the hub then drops this conn. */
  send(msg: ChangesMessage): boolean;
  /** The feed could not be read (e.g. the database is down). The socket should close so the client resyncs. */
  fail(err: unknown): void;
  /** Memory entries and notes, if the client asked for them in its hello (clients from before Task 24 don't). */
  include?: FeedInclude;
}

interface State {
  /** The workspace at join time; leave() uses it, whatever `actor` has become since. */
  workspaceId: string;
  /** The last activity id this connection has been sent (the /v1/changes cursor). */
  cursor: number;
  pumping: boolean;
  /** A notification arrived while pumping: read again before stopping. */
  dirty: boolean;
  /** The first page after hello is sent even when empty, so the client knows it is live. */
  ack: boolean;
  gone: boolean;
}

const NOTIFY = /^(.+):(\d+)$/;

/**
 * Fans the change feed out to WebSocket clients. One LISTEN (through `listen`) for the whole process;
 * each NOTIFY names a workspace, and every connected client of that workspace reads the feed from its own
 * cursor with the same builder as /v1/changes. Each client has a serialized pump, so its rows go out
 * strictly in id order with no duplicates. When the LISTEN connection comes back after a drop
 * (notifications in between are lost), every client is caught up from its cursor.
 */
export class Hub {
  private readonly byWorkspace = new Map<string, Map<HubConn, State>>();
  private readonly states = new Map<HubConn, State>();
  private unlisten: (() => Promise<void>) | null = null;
  private readonly pageSize: number;

  constructor(private readonly opts: { db: Db; listen: ListenFn; pageSize?: number }) {
    this.pageSize = opts.pageSize ?? 200;
  }

  async start(): Promise<void> {
    this.unlisten = await this.opts.listen(CHANNEL, (p) => this.onNotify(p), () => this.catchUpAll());
  }

  async stop(): Promise<void> {
    for (const conns of this.byWorkspace.values()) for (const s of conns.values()) s.gone = true;
    this.byWorkspace.clear();
    this.states.clear();
    const u = this.unlisten;
    this.unlisten = null;
    await u?.().catch(() => {});
  }

  /** Subscribes `conn` from `since`; it gets the catch-up pages, then live ones. */
  join(conn: HubConn, since: number): void {
    if (this.states.has(conn)) return;
    const ws = conn.actor.workspaceId;
    let conns = this.byWorkspace.get(ws);
    if (!conns) this.byWorkspace.set(ws, (conns = new Map()));
    const s: State = { workspaceId: ws, cursor: since, pumping: false, dirty: false, ack: true, gone: false };
    conns.set(conn, s);
    this.states.set(conn, s);
    this.pump(conn, s);
  }

  leave(conn: HubConn): void {
    const s = this.states.get(conn);
    if (!s) return;
    s.gone = true;
    this.states.delete(conn);
    const conns = this.byWorkspace.get(s.workspaceId);
    conns?.delete(conn);
    if (conns && !conns.size) this.byWorkspace.delete(s.workspaceId);
  }

  /** How many subscribed connections there are. */
  get size(): number {
    return this.states.size;
  }

  private onNotify(payload: string): void {
    const m = NOTIFY.exec(payload);
    if (!m) return;
    const conns = this.byWorkspace.get(m[1]!);
    if (!conns) return;
    const id = Number(m[2]);
    for (const [conn, s] of conns) if (id > s.cursor) this.pump(conn, s);
  }

  private catchUpAll(): void {
    for (const conns of this.byWorkspace.values()) for (const [conn, s] of conns) this.pump(conn, s);
  }

  /** Reads and sends every page after the cursor; a call while one is running makes it read again. */
  private pump(conn: HubConn, s: State): void {
    if (s.gone) return;
    if (s.pumping) {
      s.dirty = true;
      return;
    }
    s.pumping = true;
    void (async () => {
      try {
        do {
          s.dirty = false;
          let page: ChangesPage;
          do {
            page = await changesPage(this.opts.db, conn.actor, s.cursor, this.pageSize, conn.include ?? {});
            if (s.gone) return;
            if (page.changes.length || s.ack) {
              s.ack = false;
              if (!conn.send({ type: "changes", ...page })) {
                this.leave(conn); // closed or too far behind: read nothing more for it
                return;
              }
            }
            s.cursor = page.lastActivityId;
          } while (page.hasMore);
        } while (s.dirty && !s.gone);
      } catch (err) {
        if (!s.gone) conn.fail(err);
      } finally {
        s.pumping = false;
      }
    })();
  }
}
