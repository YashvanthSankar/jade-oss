import { generateText, tool } from "ai";
import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { streamChat } from "../ai/chat.js";
import { loadHistory } from "../ai/chat.js";
import { forUser } from "../ai/confirmations.js";
import { BASE_URL_MAX, checkBaseUrl, hostOf } from "../ai/baseUrl.js";
import { logLine, testErrorText } from "../ai/providerErrors.js";
import { type AiModelConfig, AiProvider, makeProviderModel, takesBaseUrl } from "../ai/providers.js";
import { pendingConfirmationKeys } from "../ai/tools.js";
import { configOf, loadAiConfig, loadAiRow, openKey, saveAiKey } from "../ai/settings.js";
import { requireActor } from "../auth/middleware.js";
import type { AppDeps, AppEnv } from "../auth/types.js";
import { aiSettings, chatMessages } from "../db/schema.js";
import { OpsError, forbidden, notFound } from "../ops/errors.js";
import { parseBody } from "./http.js";

export const CHAT_REQUESTS_PER_MINUTE = 20;
export const CHAT_TEXT_MAX = 8000;

export const MODEL_MAX = 200;

export const Config = z.object({
  provider: AiProvider,
  model: z
    .string()
    .trim()
    .min(1)
    .max(MODEL_MAX)
    .regex(/^[A-Za-z0-9][A-Za-z0-9._:/@+-]*$/),
  apiKey: z
    .string()
    .trim()
    .min(8)
    .max(1000)
    .regex(/^\S+$/)
    .optional(),
  /** Custom only (required there); checked by checkBaseUrl in the handler, which knows NODE_ENV. */
  baseUrl: z.string().max(BASE_URL_MAX + 50).nullish(),
});
export type Config = z.infer<typeof Config>;
/** POST /v1/ai/test: empty (test what is saved) or a config to try without saving. */
export const TestBody = z.union([Config, z.object({}).strict()]);

export const ChatBody = z.object({
  message: z.object({
    id: z.string().max(100).optional(),
    role: z.literal("user"),
    parts: z
      .array(z.object({ type: z.literal("text"), text: z.string() }))
      .min(1)
      .max(20),
  }),
});

export const ConfirmBody = z.object({ confirmKey: z.string().regex(/^[0-9a-f]{16,64}$/) });

type Actor = AppEnv["Variables"]["actor"];
const person = (a: Actor) => {
  if (a.type !== "user") throw forbidden();
  return a;
};
const owner = (a: Actor) => {
  const u = person(a);
  if (u.role !== "owner") throw forbidden("only the owner manages the AI key");
  return u;
};

/** A tiny generation, with one tool offered so a model that can't call tools fails here and not in the chat. */
export const TEST_PROMPT = "This is a connection test. Reply with the single word OK.";
export const TEST_MAX_TOKENS = 16;
export const TEST_TIMEOUT_MS = 20_000;
const pingTool = tool({ description: "Connection test. Never needed; just reply OK.", inputSchema: z.object({}) });

/**
 * AI settings: GET (anyone in the workspace; only the owner gets keyHint and the full base URL, members
 * the host only), PUT, DELETE /key and POST /test (owner). The key itself is never returned, and is stored
 * only encrypted (AES-256-GCM, AAD = workspace id).
 */
export function aiRoutes(deps: AppDeps) {
  const { db, env } = deps;
  const makeModel = deps.aiModel ?? makeProviderModel({ nodeEnv: env.NODE_ENV });
  const app = new Hono<AppEnv>();
  app.use("*", requireActor(deps, { userOnly: true }));

  const view = async (workspaceId: string, isOwner: boolean) => {
    const row = await loadAiRow(db, workspaceId);
    if (!row) return { provider: null, model: null, hasKey: false, baseUrl: null };
    const key = openKey(env, row);
    const base = { provider: row.provider, model: row.model, hasKey: key !== null, baseUrl: isOwner ? row.baseUrl : hostOf(row.baseUrl) };
    return isOwner && key !== null ? { ...base, keyHint: key.slice(-4) } : base;
  };

  /**
   * Provider + base URL rules: Custom needs a base URL that passes checkBaseUrl; the others take none.
   * Returns the normalised base URL (or null), or a 400 response.
   */
  const baseUrlFor = (body: Config): { ok: true; baseUrl: string | null } | { ok: false; message: string } => {
    if (!takesBaseUrl(body.provider)) {
      return body.baseUrl ? { ok: false, message: "Only the Custom provider takes a base URL." } : { ok: true, baseUrl: null };
    }
    if (!body.baseUrl) return { ok: false, message: "Enter the provider's base URL." };
    const check = checkBaseUrl(body.baseUrl, env.NODE_ENV);
    return check.ok ? { ok: true, baseUrl: check.url } : { ok: false, message: check.reason };
  };
  const badBaseUrl = (message: string) => ({ error: "validation", issues: ["baseUrl"], message });
  const needKey = () => new OpsError("validation", "apiKey required", [{ path: ["apiKey"] }]);
  /** A stored key may be reused only for the same provider AND the same base URL: never sent somewhere new. */
  const sameTarget = (row: { provider: string; baseUrl: string | null } | null, provider: string, baseUrl: string | null) =>
    !!row && row.provider === provider && (row.baseUrl ?? null) === baseUrl;

  app.get("/", async (c) => {
    const a = person(c.var.actor);
    c.header("Cache-Control", "no-store");
    return c.json(await view(a.workspaceId, a.role === "owner"));
  });

  app.put("/", async (c) => {
    const a = owner(c.var.actor);
    const body = await parseBody(c, Config);
    const url = baseUrlFor(body);
    if (!url.ok) return c.json(badBaseUrl(url.message), 400);
    if (body.apiKey) {
      await saveAiKey(db, env, { workspaceId: a.workspaceId, userId: a.userId, provider: body.provider, model: body.model, apiKey: body.apiKey, baseUrl: url.baseUrl });
    } else {
      // Model-only change: needs a stored key for the same provider and base URL.
      if (!sameTarget(await loadAiRow(db, a.workspaceId), body.provider, url.baseUrl)) throw needKey();
      await db
        .update(aiSettings)
        .set({ model: body.model, updatedBy: a.userId, updatedAt: new Date() })
        .where(eq(aiSettings.workspaceId, a.workspaceId));
    }
    c.header("Cache-Control", "no-store");
    return c.json(await view(a.workspaceId, true));
  });

  app.delete("/key", async (c) => {
    const a = owner(c.var.actor);
    await db.delete(aiSettings).where(eq(aiSettings.workspaceId, a.workspaceId));
    return c.body(null, 204);
  });

  /**
   * Test connection: one tiny generation with the saved config, or with a submitted one (not saved).
   * Answers {ok: true, model} or {ok: false, error} in plain words; never the key or the provider's body.
   */
  app.post("/test", async (c) => {
    const a = owner(c.var.actor);
    // Shares the chat budget: each test is a real (tiny) provider call on the workspace's key.
    const wait = deps.chatLimiter.take(`chat:${a.userId}`);
    if (wait > 0) {
      c.header("Retry-After", String(wait));
      return c.json({ error: "rate_limited" }, 429);
    }
    const body = await parseBody(c, TestBody, { optional: true });
    const row = await loadAiRow(db, a.workspaceId);
    const submitted = "provider" in body ? (body as Config) : null;
    let cfg: AiModelConfig | null;
    if (submitted) {
      const url = baseUrlFor(submitted);
      if (!url.ok) return c.json(badBaseUrl(url.message), 400);
      let apiKey = submitted.apiKey ?? null;
      if (!apiKey) {
        if (!sameTarget(row, submitted.provider, url.baseUrl)) throw needKey();
        apiKey = openKey(env, row!);
        if (apiKey === null) throw needKey();
      }
      cfg = { provider: submitted.provider, model: submitted.model, apiKey, ...(url.baseUrl ? { baseUrl: url.baseUrl } : {}) };
    } else {
      cfg = row ? configOf(env, row) : null;
      if (!cfg) return c.json({ error: "no_ai_key" }, 409);
    }
    c.header("Cache-Control", "no-store");
    try {
      await generateText({
        model: makeModel(cfg),
        prompt: TEST_PROMPT,
        tools: { ping: pingTool },
        maxOutputTokens: TEST_MAX_TOKENS,
        maxRetries: 0,
        timeout: { totalMs: TEST_TIMEOUT_MS },
      });
      return c.json({ ok: true, model: cfg.model });
    } catch (err) {
      console.error(logLine("ai test failed", cfg, err));
      return c.json({ ok: false, error: testErrorText(cfg, err) });
    }
  });
  return app;
}

/** POST /v1/chat (streams AI SDK UI messages), GET and DELETE /v1/chat/history. People only. */
export function chatRoutes(deps: AppDeps) {
  const { db, env } = deps;
  const makeModel = deps.aiModel ?? makeProviderModel({ nodeEnv: env.NODE_ENV });
  const now = deps.now ?? (() => new Date());
  const app = new Hono<AppEnv>();
  app.use("*", requireActor(deps, { userOnly: true }));

  app.post("/", async (c) => {
    const u = person(c.var.actor);
    const wait = deps.chatLimiter.take(`chat:${u.userId}`);
    if (wait > 0) {
      c.header("Retry-After", String(wait));
      return c.json({ error: "rate_limited" }, 429);
    }
    const body = await parseBody(c, ChatBody);
    const text = body.message.parts.map((p) => p.text).join("\n").trim();
    if (!text || text.length > CHAT_TEXT_MAX) throw new OpsError("validation", "invalid message", [{ path: ["message", "parts"] }]);
    const cfg = await loadAiConfig(db, env, u.workspaceId);
    if (!cfg) return c.json({ error: "no_ai_key" }, 409);
    return streamChat({
      db,
      actor: { type: "ai", userId: u.userId, workspaceId: u.workspaceId, role: u.role },
      cfg,
      makeModel,
      text,
      now: now(),
      confirmations: forUser(deps.confirmations, u.userId),
    });
  });

  /**
   * Confirm on a needsConfirmation card (Ruling 29): records this user's agreement to that exact call for
   * 10 minutes, used once. The key must be an unused needsConfirmation in this user's own chat history.
   */
  app.post("/confirm", async (c) => {
    const u = person(c.var.actor);
    // Shares the chat budget: a Confirm is always followed by a chat turn anyway.
    const wait = deps.chatLimiter.take(`chat:${u.userId}`);
    if (wait > 0) {
      c.header("Retry-After", String(wait));
      return c.json({ error: "rate_limited" }, 429);
    }
    const { confirmKey } = await parseBody(c, ConfirmBody);
    if (!pendingConfirmationKeys(await loadHistory(db, u)).has(confirmKey)) throw notFound("confirmation");
    const expiresAt = deps.confirmations.record(u.userId, confirmKey);
    c.header("Cache-Control", "no-store");
    return c.json({ ok: true, expiresAt: expiresAt.toISOString() });
  });

  app.get("/history", async (c) => {
    const u = person(c.var.actor);
    c.header("Cache-Control", "no-store");
    return c.json({ messages: await loadHistory(db, u) });
  });

  app.delete("/history", async (c) => {
    const u = person(c.var.actor);
    await db.delete(chatMessages).where(and(eq(chatMessages.workspaceId, u.workspaceId), eq(chatMessages.userId, u.userId)));
    return c.body(null, 204);
  });
  return app;
}
