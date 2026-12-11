/** What shutdown needs from the HTTP server: Node's http.Server fits. */
export interface ClosableServer {
  close(cb?: (err?: Error) => void): unknown;
  closeAllConnections?: () => void;
}

/**
 * Stops accepting connections and resolves once the server has fully closed. Node's `close` waits for
 * open requests (a chat reply still streaming, a long poll); after `graceMs` the rest are cut so a stop
 * never hangs past Docker's grace period.
 */
export function closeServer(server: ClosableServer, graceMs: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => server.closeAllConnections?.(), graceMs);
    server.close(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

export interface ShutdownParts {
  realtime: { close(): Promise<void> };
  server: ClosableServer;
  db: { close(): Promise<void> };
  /** How long open requests get to finish (default 10 s; compose gives the container 20 s). */
  graceMs?: number;
}

/**
 * The API's orderly stop: sockets first (the hub's LISTEN connection and every WebSocket), then the HTTP
 * server, and only once it has closed (no request can still be using a connection) the database pool.
 */
export async function shutdownApi({ realtime, server, db, graceMs = 10_000 }: ShutdownParts): Promise<void> {
  await realtime.close().catch(() => {});
  await closeServer(server, graceMs);
  await db.close().catch(() => {});
}
