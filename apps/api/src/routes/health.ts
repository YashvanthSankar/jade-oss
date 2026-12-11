import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { Hono } from "hono";
import type { AppDeps, AppEnv } from "../auth/types.js";

const version = (JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { version: string }).version;

/**
 * The deployed build (Task 28, for the public /status page): JADE_BUILD, which infra sets to the image tag (the git sha
 * the server was built from). Only the sha is shown: a deploy's `-dirty` mark (uncommitted changes) is the operator's
 * business, not the public's, and anything that isn't sha-like is ignored, so a mistake in the env never leaks through.
 */
export function buildTag(env: Record<string, string | undefined> = process.env): string | null {
  const m = /^([0-9a-f]{7,40})(-dirty)?$/.exec((env.JADE_BUILD ?? "").trim());
  return m ? m[1]! : null;
}

/** Outside /v1: no auth, no CSRF, no data. */
export function healthRoutes({ db }: AppDeps) {
  const app = new Hono<AppEnv>();
  const build = buildTag();
  app.get("/healthz", async (c) => {
    // Never cached: the status page polls it.
    c.header("Cache-Control", "no-store");
    try {
      await db.execute(sql`select 1`);
      return c.json(build ? { db: "ok", version, build } : { db: "ok", version });
    } catch {
      return c.json({ db: "down" }, 503);
    }
  });
  return app;
}
