import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Io } from "../src/io.js";

export interface Call {
  method: string;
  url: string;
  path: string;
  body: unknown;
  auth: string | null;
}
type Handler = (c: Call) => { status?: number; body?: unknown; headers?: Record<string, string> } | undefined;

/**
 * A fake world for the CLI: a temp HOME, captured output, a scripted fetch (routes "METHOD /path" → handler, matched
 * in order), no real processes, and a clock that moves when the CLI sleeps.
 */
export function fakeIo(routes: [string | RegExp, Handler][], over: Partial<Io> = {}) {
  const home = mkdtempSync(join(tmpdir(), "jadectl-test-"));
  const out: string[] = [];
  const err: string[] = [];
  const calls: Call[] = [];
  const runs: { cmd: string; args: string[] }[] = [];
  const opened: string[] = [];
  let t = Date.parse("2026-12-10T10:00:00Z");
  const fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const u = new URL(url);
    const headers = new Headers(init?.headers);
    const c: Call = { method: init?.method ?? "GET", url, path: u.pathname + u.search, body: init?.body ? JSON.parse(String(init.body)) : undefined, auth: headers.get("authorization") };
    calls.push(c);
    for (const [m, h] of routes) {
      const key = `${c.method} ${u.pathname}`;
      if (typeof m === "string" ? m === key : m.test(key)) {
        const r = h(c);
        if (!r) continue;
        return new Response(r.body === undefined ? null : JSON.stringify(r.body), { status: r.status ?? 200, headers: { "content-type": "application/json", ...r.headers } });
      }
    }
    return new Response(JSON.stringify({ error: "not_found" }), { status: 404 });
  }) as typeof globalThis.fetch;
  const io: Io = {
    env: { XDG_CONFIG_HOME: join(home, ".config") },
    home,
    cwd: home,
    platform: "darwin",
    hostname: () => "sams-mbp.local",
    fetch,
    out: (s) => void out.push(s),
    err: (s) => void err.push(s),
    isTTY: false,
    ask: async () => "n",
    sleep: async (ms) => {
      t += ms;
    },
    now: () => t,
    which: () => false,
    run: async (cmd, args) => {
      runs.push({ cmd, args });
      return { code: 1, stdout: "", stderr: "" };
    },
    openUrl: async (u) => {
      opened.push(u);
      return true;
    },
    ...over,
  };
  return { io, home, calls, runs, opened, stdout: () => out.join(""), stderr: () => err.join("") };
}
