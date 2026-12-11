import { describe, expect, it, vi } from "vitest";
import { closeServer, shutdownApi, type ClosableServer } from "./lifecycle.js";

/** A server whose close finishes only when the test says so. */
function fakeServer() {
  let finish: (() => void) | undefined;
  const server: ClosableServer & { finish(): void; cut: number } = {
    cut: 0,
    close(cb) {
      finish = () => cb?.();
    },
    closeAllConnections() {
      this.cut++;
      finish?.();
    },
    finish: () => finish?.(),
  };
  return server;
}

describe("API shutdown", () => {
  it("closes the database only after the HTTP server has closed", async () => {
    const order: string[] = [];
    const server = fakeServer();
    const db = { close: vi.fn(async () => void order.push("db")) };
    const realtime = { close: vi.fn(async () => void order.push("realtime")) };
    const done = shutdownApi({ realtime, server, db, graceMs: 60_000 });
    await new Promise((r) => setTimeout(r, 20));
    expect(order).toEqual(["realtime"]);
    expect(db.close).not.toHaveBeenCalled();
    order.push("server");
    server.finish();
    await done;
    expect(order).toEqual(["realtime", "server", "db"]);
  });

  it("cuts lingering connections after the grace period instead of hanging", async () => {
    vi.useFakeTimers();
    try {
      const server = fakeServer();
      let resolved = false;
      const p = closeServer(server, 5_000).then(() => (resolved = true));
      await vi.advanceTimersByTimeAsync(4_999);
      expect(resolved).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await p;
      expect(server.cut).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("still closes the database when the realtime hub fails to close", async () => {
    const server = fakeServer();
    const db = { close: vi.fn(async () => {}) };
    const done = shutdownApi({ realtime: { close: () => Promise.reject(new Error("x")) }, server, db });
    await new Promise((r) => setTimeout(r, 10));
    server.finish();
    await done;
    expect(db.close).toHaveBeenCalledOnce();
  });
});
