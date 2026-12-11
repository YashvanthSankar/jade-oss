import { Hono } from "hono";
import type { AppEnv } from "../auth/types.js";
import type { DevSender } from "../email/sender.js";

/**
 * GET /v1/dev/outbox?to=<address>: the dev sender's messages, newest last (Task 26), so the e2e run can read a
 * sign-in code or an invite link. Mounted only when NODE_ENV is not production, the dev sender is in use and
 * JADE_DEV_OUTBOX is on (scripts/dev.sh never turns it on by itself).
 */
export function devOutboxRoutes(sender: DevSender) {
  const app = new Hono<AppEnv>();
  app.get("/outbox", (c) => {
    const to = c.req.query("to")?.trim().toLowerCase();
    return c.json({ messages: sender.outbox.filter((m) => !to || m.to === to) });
  });
  return app;
}
