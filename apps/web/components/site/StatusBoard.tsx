"use client";

import { useCallback, useEffect, useState } from "react";

type Health = { state: "checking" } | { state: "up"; version: string; build: string | null; ms: number; at: Date } | { state: "down"; why: string; at: Date };

/** How often the page checks again while it is open. */
const EVERY_MS = 30_000;

/**
 * /status (Task 28): asks this server's own /api/healthz from the visitor's browser, now and every 30 seconds while
 * the page is open, and says what came back: up or down, the database, the version and build, and how long it took.
 * No third-party service and no stored history: what you see is this check, from where you are.
 */
export function StatusBoard() {
  const [h, setH] = useState<Health>({ state: "checking" });
  const check = useCallback(async () => {
    const t0 = performance.now();
    try {
      const res = await fetch("/api/healthz", { cache: "no-store", signal: AbortSignal.timeout(10_000) });
      const body = (await res.json().catch(() => null)) as { db?: string; version?: string; build?: string } | null;
      const ms = Math.round(performance.now() - t0);
      if (res.ok && body?.db === "ok") setH({ state: "up", version: body.version ?? "unknown", build: body.build ?? null, ms, at: new Date() });
      else setH({ state: "down", why: body?.db === "down" ? "The API answered, but its database didn't." : `The API answered ${res.status}.`, at: new Date() });
    } catch {
      setH({ state: "down", why: "The API didn't answer within 10 seconds.", at: new Date() });
    }
  }, []);
  useEffect(() => {
    void check();
    const id = setInterval(() => void check(), EVERY_MS);
    return () => clearInterval(id);
  }, [check]);

  const time = (d: Date) => d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const headline = h.state === "checking" ? "Checking…" : h.state === "up" ? "Jade is up" : "Jade's API is down";
  return (
    <>
      <section className="stat" aria-labelledby="status-now" aria-live="polite" data-state={h.state}>
        <div className="stat__now" id="status-now">
          <span className={`stat__light${h.state === "up" ? " up" : h.state === "down" ? " down" : ""}`} aria-hidden="true" />
          {headline}
        </div>
        <dl>
          <div className="stat__row">
            <dt>Web app</dt>
            <dd className="good">Up</dd>
          </div>
          <div className="stat__row">
            <dt>API</dt>
            <dd className={h.state === "up" ? "good" : h.state === "down" ? "bad" : ""} data-testid="status-api">
              {h.state === "checking" ? "Checking…" : h.state === "up" ? `Up · ${h.ms} ms` : "Down"}
            </dd>
          </div>
          <div className="stat__row">
            <dt>Database</dt>
            <dd className={h.state === "up" ? "good" : h.state === "down" ? "bad" : ""}>{h.state === "checking" ? "Checking…" : h.state === "up" ? "Up" : "Unknown"}</dd>
          </div>
          <div className="stat__row">
            <dt>Version</dt>
            <dd data-testid="status-version">
              {h.state === "up" ? (
                <>
                  {h.version}
                  {h.build && (
                    <>
                      {" · build "}
                      <code>{h.build}</code>
                    </>
                  )}
                </>
              ) : (
                "—"
              )}
            </dd>
          </div>
        </dl>
      </section>
      <div className="stat__again">
        <button type="button" className="btn lg" onClick={() => void check()}>
          Check again
        </button>
        <span>{h.state === "down" ? `${h.why} Checked at ${time(h.at)}.` : h.state === "up" ? `Checked at ${time(h.at)}. Checks again every 30 seconds.` : ""}</span>
      </div>
    </>
  );
}
