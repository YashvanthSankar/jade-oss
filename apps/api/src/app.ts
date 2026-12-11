import { Hono } from "hono";
import { getCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import { COOKIE } from "./auth/sessions.js";
import { bodyLimit } from "hono/body-limit";
import { AGENT_REQUESTS_PER_MINUTE } from "./auth/middleware.js";
import { createRateLimiter } from "./net/rateLimit.js";
import { createConfirmationStore } from "./ai/confirmations.js";
import { createLoopDetector } from "./ops/runActions.js";
import { agentRoutes, agentSelfRoutes } from "./routes/agents.js";
import { CHAT_REQUESTS_PER_MINUTE, aiRoutes, chatRoutes } from "./routes/ai.js";
import { csrf } from "./auth/csrf.js";
import type { AppDeps, AppEnv, AppInput } from "./auth/types.js";
import { OpsError } from "./ops/errors.js";
import { activityRoutes } from "./routes/activity.js";
import { authRoutes } from "./routes/auth.js";
import { bootstrapRoutes } from "./routes/bootstrap.js";
import { healthRoutes } from "./routes/health.js";
import { opsErrorResponse } from "./routes/http.js";
import { memoryRoutes, projectMemoryRoutes } from "./routes/memory.js";
import { projectRoutes } from "./routes/projects.js";
import { runRoutes, workspaceRoutes } from "./routes/runs.js";
import { taskRoutes } from "./routes/tasks.js";
import { mcpRoutes } from "./mcp/server.js";
import { setupRoutes } from "./routes/setup.js";
import { waitlistRoutes } from "./routes/waitlist.js";
import { webhookRoutes } from "./routes/webhooks.js";
import { WORKSPACES_PER_IP_PER_DAY } from "./auth/accounts.js";
import { type DevSender, emailSenderFor } from "./email/sender.js";
import { devOutboxRoutes } from "./routes/devOutbox.js";
import { inviteRoutes } from "./routes/invites.js";
import { workspacesRoutes } from "./routes/workspaces.js";
import { billingFor } from "./billing/index.js";
import { planContext } from "./billing/gate.js";
import { adminRoutes } from "./routes/admin.js";
import { billingRoutes, billingWebhook } from "./routes/billing.js";
import { connectDeviceRoutes, connectRoutes } from "./routes/connect.js";
import { notebookRoutes } from "./routes/notebook.js";

export type { AppDeps, AppInput } from "./auth/types.js";

const noAgents = createMiddleware(async (c, next) => {
  if (/^Bearer\s/i.test(c.req.header("authorization") ?? "") && !getCookie(c, COOKIE)) return c.json({ error: "forbidden" }, 403);
  await next();
});

/** Builds the API. Later tasks mount more routes under /v1. */
export function createApp(base: AppInput) {
  const deps: AppDeps = {
    ...base,
    agentLimiter: createRateLimiter({ max: AGENT_REQUESTS_PER_MINUTE, windowMs: 60_000, now: base.now }),
    chatLimiter: createRateLimiter({ max: CHAT_REQUESTS_PER_MINUTE, windowMs: 60_000, now: base.now }),
    confirmations: createConfirmationStore({ now: base.now }),
    loops: createLoopDetector({ now: base.now }),
    signupLimiter: createRateLimiter({ max: WORKSPACES_PER_IP_PER_DAY, windowMs: 24 * 3_600_000, now: base.now }),
    email: base.email !== undefined ? base.email : emailSenderFor(base.env, base.outbound),
    billing: base.billing ?? billingFor(base.env),
  };
  const app = new Hono<AppEnv>();
  const v1 = new Hono<AppEnv>();
  // Billing (Task 27): every request runs knowing whether Free's limits apply here (hosted, with Razorpay set up), so
  // the one gate in billing/gate.ts can answer from anywhere: the engine, MCP, Ask Jade's tools.
  const plan = { enforce: deps.billing.config.configured };
  app.use("*", (_c, next) => planContext.run(plan, () => next()));
  const limit = bodyLimit({ maxSize: 16 * 1024, onError: (c) => c.json({ error: "payload_too_large" }, 413) });
  v1.use("/auth/*", limit);
  v1.use("/setup", limit);
  v1.use("/ai", limit);
  v1.use("/ai/*", limit);
  v1.use("/webhooks", limit);
  v1.use("/webhooks/*", limit);
  v1.use("/waitlist", limit);
  v1.use("/waitlist/*", limit);
  for (const p of ["/workspaces", "/workspaces/*", "/invites/*", "/billing", "/billing/*", "/admin/*", "/connect/*"]) v1.use(p, limit);
  const chatLimit = bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ error: "payload_too_large" }, 413) });
  v1.use("/chat", chatLimit);
  v1.use("/chat/*", chatLimit);
  const dataLimit = bodyLimit({ maxSize: 1024 * 1024, onError: (c) => c.json({ error: "payload_too_large" }, 413) });
  for (const p of ["/agents/*", "/projects/*", "/tasks/*", "/memory/*", "/runs/*", "/workspace/*", "/ops", "/undo/*", "/pages/*", "/blocks/*", "/decisions/*", "/comments/*", "/brief", "/events"]) v1.use(p, dataLimit);
  v1.use("*", csrf(deps.env));
  // Sign-in and setup are for people; a Bearer key (with no cookie) is refused outright.
  v1.use("/setup", noAgents);
  v1.use("/auth/*", noAgents);
  v1.use("/invites/*", noAgents);
  v1.route("/setup", setupRoutes(deps));
  v1.route("/auth", authRoutes(deps));
  v1.route("/workspaces", workspacesRoutes(deps));
  v1.route("/invites", inviteRoutes(deps));
  v1.use("/billing/*", noAgents);
  v1.use("/admin/*", noAgents);
  v1.route("/billing", billingRoutes(deps));
  // /connect (Task 35): approving or denying a `jadectl connect` request is for people (cookie and Origin check).
  v1.use("/connect/*", noAgents);
  v1.route("/connect", connectRoutes(deps));
  v1.route("/admin", adminRoutes(deps));
  // Dev and e2e only (never production): read the dev email outbox.
  if (deps.env.NODE_ENV !== "production" && deps.env.JADE_DEV_OUTBOX && deps.email?.kind === "dev") v1.route("/dev", devOutboxRoutes(deps.email as DevSender));
  v1.route("/agents/me", agentSelfRoutes(deps));
  v1.route("/agents", agentRoutes(deps));
  v1.route("/ai", aiRoutes(deps));
  v1.route("/chat", chatRoutes(deps));
  v1.route("/webhooks", webhookRoutes(deps));
  v1.route("/waitlist", waitlistRoutes(deps));
  v1.route("/bootstrap", bootstrapRoutes(deps));
  v1.route("/projects", projectMemoryRoutes(deps));
  v1.route("/projects", projectRoutes(deps));
  v1.route("/memory", memoryRoutes(deps));
  v1.route("/runs", runRoutes(deps));
  v1.route("/workspace", workspaceRoutes(deps));
  v1.route("/tasks", taskRoutes(deps));
  // The Notebook (N1, N2): pages, blocks, decisions, comments, the session brief and agent events.
  const nb = notebookRoutes(deps);
  v1.route("/pages", nb.pages);
  v1.route("/blocks", nb.blocks);
  v1.route("/decisions", nb.decisions);
  v1.route("/comments", nb.comments);
  v1.route("/brief", nb.brief);
  v1.route("/events", nb.events);
  v1.route("/", activityRoutes(deps));
  app.route("/", healthRoutes(deps));
  // Razorpay's webhook (Task 27) comes first and answers itself: no CSRF Origin check, no session, no rate limit, and
  // the raw body untouched for its signature. Everything else under /v1 goes through the v1 app.
  app.post("/v1/billing/webhook", bodyLimit({ maxSize: 512 * 1024, onError: (c) => c.json({ error: "payload_too_large" }, 413) }), billingWebhook(deps));
  // `jadectl connect` (Task 35): the CLI's start and poll come first and answer themselves, with no Origin check (a
  // command-line client has none) and no session; they act for nobody until a signed-in person approves on /connect.
  app.route("/v1/connect", connectDeviceRoutes(deps));
  app.route("/v1", v1);
  app.use("/mcp", bodyLimit({ maxSize: 1024 * 1024, onError: (c) => c.json({ error: "payload_too_large" }, 413) }));
  app.route("/mcp", mcpRoutes(deps));
  // Never print the error message or its params: DB errors can carry password and token hashes.
  app.onError((err, c) => {
    if (err instanceof OpsError) return opsErrorResponse(c, err, deps.env.WEB_ORIGIN);
    const code = (err as { code?: unknown }).code;
    console.error(`unhandled error name=${err.name} code=${typeof code === "string" ? code : "-"} path=${c.req.path}`);
    return c.json({ error: "internal_error" }, 500);
  });
  return app;
}
