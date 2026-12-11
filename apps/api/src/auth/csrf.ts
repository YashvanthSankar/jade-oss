import { getCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import type { Env } from "../env.js";
import { COOKIE } from "./sessions.js";

const UNSAFE = new Set(["POST", "PATCH", "PUT", "DELETE"]);

/** The origins our own web app runs on: WEB_ORIGIN, plus the dev server outside production. */
export function allowedOrigins(env: Pick<Env, "WEB_ORIGIN" | "NODE_ENV">): Set<string> {
  const allowed = new Set([env.WEB_ORIGIN.replace(/\/$/, "")]);
  if (env.NODE_ENV !== "production") allowed.add("http://localhost:3000");
  return allowed;
}

/**
 * Unsafe requests must come from our own web origin. Only a request that carries
 * an Authorization: Bearer header and no session cookie (agent keys) skips this.
 */
export function csrf(env: Pick<Env, "WEB_ORIGIN" | "NODE_ENV">) {
  const allowed = allowedOrigins(env);
  return createMiddleware(async (c, next) => {
    if (UNSAFE.has(c.req.method)) {
      const bearer = /^Bearer\s/i.test(c.req.header("authorization") ?? "");
      if (!(bearer && !getCookie(c, COOKIE))) {
        const origin = c.req.header("origin");
        if (!origin || !allowed.has(origin)) return c.json({ error: "forbidden_origin" }, 403);
      }
    }
    await next();
  });
}
