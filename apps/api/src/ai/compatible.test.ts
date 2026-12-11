import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { aiSettings, tasks } from "../db/schema.js";
import { type Api, type Who, makeApi } from "../routes/routes.test-util.js";
import type { Resolver } from "./baseUrl.js";
import { makeProviderModel } from "./providers.js";

/**
 * Task 14b (Ruling 38): OpenRouter and Custom (OpenAI-compatible) providers. Everything runs through the
 * real model factory with a fake transport and a fake resolver: no network, no real key.
 */

const OR_KEY = "sk-or-v1-TOPSECRETOPENROUTER-0123456789-ABCD";
const CUSTOM_KEY = "sk-custom-HIDDENVALUE-9876543210-EFGH";
const ANT_KEY = "sk-ant-api03-STOREDANTHROPIC-000000-WXYZ";

type Sent = { url: string; headers: Record<string, string>; body: Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
const net: { sent: Sent[]; replies: (() => Response)[]; dns: Record<string, string[]>; resolved: string[] } = { sent: [], replies: [], dns: {}, resolved: [] };

const transport = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const headers = Object.fromEntries(new Headers(init?.headers).entries());
  net.sent.push({ url, headers, body: init?.body ? JSON.parse(String(init.body)) : {} });
  const next = net.replies.shift();
  if (!next) throw new Error("no scripted reply");
  return next();
};
const resolve: Resolver = async (host) => {
  net.resolved.push(host);
  const list = net.dns[host];
  if (!list) throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: "ENOTFOUND" });
  return list.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
};

const completion = (content: string) => () =>
  new Response(JSON.stringify({ id: "c1", object: "chat.completion", created: 1, model: "m", choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }], usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 } }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
const sse = (chunks: unknown[]) => () =>
  new Response(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n", { status: 200, headers: { "content-type": "text/event-stream" } });
const chunk = (delta: Record<string, unknown>, finish: string | null = null, usage?: unknown) => ({ id: "s1", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta, finish_reason: finish }], ...(usage ? { usage } : {}) });
const usage = { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 };
const toolCallReply = (name: string, args: unknown) =>
  sse([chunk({ role: "assistant", tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name, arguments: JSON.stringify(args) } }] }), chunk({}, "tool_calls", usage)]);
const textReply = (text: string) => sse([chunk({ role: "assistant", content: text }), chunk({}, "stop", usage)]);
const errorReply = (status: number, body: string) => () => new Response(body, { status, headers: { "content-type": "application/json" } });

const apis: Api[] = [];
async function app(nodeEnv: "production" | "test" = "production") {
  net.sent = [];
  net.replies = [];
  net.resolved = [];
  net.dns = { "api.together.xyz": ["104.18.2.2"], "evil.example.com": ["10.0.0.9"] };
  const api = await makeApi({ nodeEnv, aiModel: makeProviderModel({ nodeEnv, fetch: transport, resolve }) });
  apis.push(api);
  return api;
}
let api: Api;
beforeEach(async () => {
  api = await app();
});
afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
  for (const a of apis) await a.h.close().catch(() => {});
});

const put = (api: Api, body: Record<string, unknown>, who: Who = "owner") => api.call(who, "PUT", "/v1/ai", body);
const openrouter = { provider: "openrouter", model: "anthropic/claude-sonnet-5-5", apiKey: OR_KEY };
const custom = { provider: "custom", model: "meta-llama/Llama-3.3-70B-Instruct-Turbo", apiKey: CUSTOM_KEY, baseUrl: "https://api.together.xyz/v1" };

async function chat(api: Api, who: Who, text: string) {
  const r = await api.req("/v1/chat", { method: "POST", body: { message: { role: "user", parts: [{ type: "text", text }] } }, cookie: api.cookies[who] || undefined });
  const raw = await r.text();
  const events = raw
    .split("\n")
    .filter((l) => l.startsWith("data: ") && l !== "data: [DONE]")
    .map((l) => JSON.parse(l.slice(6)) as Record<string, any>); // eslint-disable-line @typescript-eslint/no-explicit-any
  return { status: r.status, raw, events };
}

function captureLogs() {
  const lines: string[] = [];
  const grab = (...args: unknown[]) => {
    lines.push(args.map((a) => (a instanceof Error ? `${a.name} ${a.message} ${a.stack} ${JSON.stringify(a)}` : typeof a === "string" ? a : JSON.stringify(a))).join(" "));
  };
  for (const m of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, m).mockImplementation(grab);
  return lines;
}

/* ---------- settings ---------- */

describe("OpenRouter and Custom settings", () => {
  it("OpenRouter saves with a free-text model and no base URL; Custom needs one; others forbid it", async () => {
    const r = await put(api, openrouter);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ provider: "openrouter", model: "anthropic/claude-sonnet-5-5", hasKey: true, keyHint: "ABCD", baseUrl: null });
    expect((await put(api, { ...openrouter, baseUrl: "https://openrouter.ai/api/v1" })).status).toBe(400);
    expect((await put(api, { provider: "anthropic", model: "claude-sonnet-5-5", apiKey: ANT_KEY, baseUrl: "https://api.together.xyz/v1" })).status).toBe(400);
    const noUrl = await put(api, { ...custom, baseUrl: undefined });
    expect(noUrl.status).toBe(400);
    expect(noUrl.body.issues).toContain("baseUrl");
    const c = await put(api, custom);
    expect(c.status).toBe(200);
    expect(c.body).toEqual({ provider: "custom", model: custom.model, hasKey: true, keyHint: "EFGH", baseUrl: "https://api.together.xyz/v1" });
    const [row] = await api.h.db.select().from(aiSettings).where(eq(aiSettings.workspaceId, api.workspaceId));
    expect(row!.baseUrl).toBe("https://api.together.xyz/v1");
    // Switching back to a named provider clears the stored base URL.
    await put(api, { provider: "anthropic", model: "claude-sonnet-5-5", apiKey: ANT_KEY });
    const [row2] = await api.h.db.select().from(aiSettings).where(eq(aiSettings.workspaceId, api.workspaceId));
    expect(row2!.baseUrl).toBeNull();
  });

  it("rejects unsafe base URLs in production with a plain reason", async () => {
    for (const baseUrl of ["http://api.together.xyz/v1", "http://localhost:11434/v1", "https://169.254.169.254/v1", "https://10.0.0.5/v1", "https://postgres/v1", "https://api:3001/v1", "https://localhost/v1", "ftp://x.example.com"]) {
      const r = await put(api, { ...custom, baseUrl });
      expect(r.status, baseUrl).toBe(400);
      expect(r.body.issues).toEqual(["baseUrl"]);
      expect(typeof r.body.message).toBe("string");
    }
    expect(await api.h.db.select().from(aiSettings)).toHaveLength(0);
  });

  it("allows http://localhost outside production (a local model in development)", async () => {
    const api = await app("test"); // its own app: development rules
    expect((await put(api, { ...custom, baseUrl: "http://localhost:11434/v1" })).status).toBe(200);
    expect((await put(api, { ...custom, baseUrl: "https://169.254.169.254/v1" })).status).toBe(400);
  }, 30_000);

  it("GET: the owner sees the full base URL; members and viewers see only the host; nobody sees the key", async () => {
    await put(api, { ...custom, baseUrl: "https://litellm.example.com:8443/team/v1" });
    const owner = await api.get("owner", "/v1/ai");
    expect(owner.body).toEqual({ provider: "custom", model: custom.model, hasKey: true, keyHint: "EFGH", baseUrl: "https://litellm.example.com:8443/team/v1" });
    for (const who of ["member", "viewer"] as const) {
      const r = await api.get(who, "/v1/ai");
      expect(r.body).toEqual({ provider: "custom", model: custom.model, hasKey: true, baseUrl: "litellm.example.com:8443" });
      expect(JSON.stringify(r.body)).not.toContain(CUSTOM_KEY);
    }
    expect(JSON.stringify(owner.body)).not.toContain(CUSTOM_KEY);
    expect((await api.get("member", "/v1/ai")).headers.get("cache-control")).toBe("no-store");
  });

  it("a model-only change keeps the key; a new base URL needs the key again (so a stolen session can't redirect it)", async () => {
    await put(api, custom);
    const m = await put(api, { provider: "custom", model: "Qwen/Qwen2.5-72B-Instruct", baseUrl: custom.baseUrl });
    expect(m.status).toBe(200);
    expect(m.body).toMatchObject({ model: "Qwen/Qwen2.5-72B-Instruct", keyHint: "EFGH", baseUrl: custom.baseUrl });
    const moved = await put(api, { provider: "custom", model: "x", baseUrl: "https://attacker.example.net/v1" });
    expect(moved.status).toBe(400);
    expect(moved.body.issues).toContain("apiKey");
    expect((await api.get("owner", "/v1/ai")).body.baseUrl).toBe(custom.baseUrl);
    await put(api, openrouter);
    expect((await put(api, { provider: "openrouter", model: "openai/gpt-5" })).body).toMatchObject({ provider: "openrouter", model: "openai/gpt-5", keyHint: "ABCD" });
  });

  it("takes long router model ids", async () => {
    const model = `accounts/fireworks/models/${"a".repeat(150)}`;
    expect((await put(api, { ...openrouter, model })).status).toBe(200);
    expect((await put(api, { ...openrouter, model: "a".repeat(201) })).status).toBe(400);
  });
});

/* ---------- POST /v1/ai/test ---------- */

describe("POST /v1/ai/test", () => {
  it("owner only; with nothing stored or submitted it says so", async () => {
    expect((await api.post("member", "/v1/ai/test")).status).toBe(403);
    expect((await api.post("viewer", "/v1/ai/test")).status).toBe(403);
    expect((await api.post("anon", "/v1/ai/test")).status).toBe(401);
    const r = await api.post("owner", "/v1/ai/test");
    expect(r.status).toBe(409);
    expect(r.body).toEqual({ error: "no_ai_key" });
  });

  it("tests the stored OpenRouter config with one tiny generation", async () => {
    await put(api, openrouter);
    net.replies.push(completion("OK"));
    const r = await api.post("owner", "/v1/ai/test");
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ ok: true, model: "anthropic/claude-sonnet-5-5" });
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(net.sent).toHaveLength(1);
    const [req] = net.sent;
    expect(req!.url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(req!.headers.authorization).toBe(`Bearer ${OR_KEY}`);
    expect(req!.body.model).toBe("anthropic/claude-sonnet-5-5");
    expect(req!.body.max_tokens).toBeLessThanOrEqual(32);
    // It also offers a tool, so a model without tool support fails here rather than in the chat.
    expect(req!.body.tools?.[0]?.type).toBe("function");
    expect(net.resolved).toEqual([]); // OpenRouter is a fixed, trusted origin
  });

  it("tests a submitted, unsaved Custom config without saving it", async () => {
    net.replies.push(completion("OK"));
    const r = await api.post("owner", "/v1/ai/test", custom);
    expect(r.body).toEqual({ ok: true, model: custom.model });
    expect(net.sent[0]!.url).toBe("https://api.together.xyz/v1/chat/completions");
    expect(net.sent[0]!.headers.authorization).toBe(`Bearer ${CUSTOM_KEY}`);
    expect(net.resolved).toEqual(["api.together.xyz"]);
    expect(await api.h.db.select().from(aiSettings)).toHaveLength(0);
  });

  it("an unsaved change without a key reuses the stored key only for the same provider and base URL", async () => {
    await put(api, custom);
    net.replies.push(completion("OK"));
    const same = await api.post("owner", "/v1/ai/test", { provider: "custom", model: "other/model", baseUrl: custom.baseUrl });
    expect(same.body).toEqual({ ok: true, model: "other/model" });
    expect(net.sent[0]!.headers.authorization).toBe(`Bearer ${CUSTOM_KEY}`);
    const moved = await api.post("owner", "/v1/ai/test", { provider: "custom", model: "m", baseUrl: "https://attacker.example.net/v1" });
    expect(moved.status).toBe(400);
    expect(moved.body.issues).toContain("apiKey");
    expect((await api.post("owner", "/v1/ai/test", { provider: "openrouter", model: "m" })).status).toBe(400);
    expect(net.sent).toHaveLength(1);
  });

  it("a rejected key comes back as a clean message: no key, no provider body, in the response or the logs", async () => {
    const lines = captureLogs();
    await put(api, openrouter);
    net.replies.push(errorReply(401, JSON.stringify({ error: { message: `No auth credentials found for ${OR_KEY}`, code: 401, metadata: { raw: "PROVIDER-INTERNAL-DETAIL" } } })));
    const r = await api.post("owner", "/v1/ai/test");
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ ok: false, error: "Your OpenRouter key was rejected. Check the key and try again." });
    const all = [JSON.stringify(r.body), ...lines].join("\n");
    expect(all).not.toContain(OR_KEY);
    expect(all).not.toContain("TOPSECRET");
    expect(all).not.toContain("PROVIDER-INTERNAL-DETAIL");
    expect(all).not.toContain("No auth credentials");
    expect(lines.some((l) => /ai test failed provider=openrouter/.test(l))).toBe(true);
  });

  it("maps other failures to plain words", async () => {
    const cases: [() => Response, RegExp][] = [
      [errorReply(404, '{"error":{"message":"No endpoints found that support tool use"}}'), /couldn't use the model "anthropic\/claude-sonnet-5-5".*supports tool calls/],
      [errorReply(400, '{"error":{"message":"tools not supported"}}'), /couldn't use the model .*supports tool calls/],
      [errorReply(429, "{}"), /rate limiting/],
      [errorReply(502, "<html>bad gateway</html>"), /unavailable/],
    ];
    for (const [reply, text] of cases) {
      net.replies.push(reply);
      const r = await api.post("owner", "/v1/ai/test", openrouter);
      expect(r.body.ok).toBe(false);
      expect(r.body.error).toMatch(text);
      expect(r.body.error).not.toMatch(/bad gateway|endpoints found|not supported/);
    }
  });

  it("a Custom host that resolves to a private address is refused before any request; an unknown host can't be reached", async () => {
    const lines = captureLogs();
    // Saved while public, then the DNS answer changes (rebinding): the request-time check refuses it.
    await put(api, custom);
    net.dns["api.together.xyz"] = ["169.254.169.254"];
    const r = await api.post("owner", "/v1/ai/test");
    expect(r.body).toEqual({ ok: false, error: "That base URL points to a private or internal address, which Jade won't call." });
    const evil = await api.post("owner", "/v1/ai/test", { ...custom, baseUrl: "https://evil.example.com/v1" });
    expect(evil.body.ok).toBe(false);
    expect(evil.body.error).toMatch(/private or internal/);
    const gone = await api.post("owner", "/v1/ai/test", { ...custom, baseUrl: "https://nowhere.example.org/v1" });
    expect(gone.body).toEqual({ ok: false, error: "Jade couldn't reach nowhere.example.org. Check the base URL." });
    expect(net.sent).toHaveLength(0);
    expect([JSON.stringify([r.body, evil.body, gone.body]), ...lines].join("\n")).not.toContain(CUSTOM_KEY);
  });

  it("validates a submitted config like PUT", async () => {
    expect((await api.post("owner", "/v1/ai/test", { ...custom, baseUrl: "https://10.0.0.1/v1" })).body.issues).toEqual(["baseUrl"]);
    expect((await api.post("owner", "/v1/ai/test", { ...openrouter, baseUrl: "https://x.example.com/v1" })).status).toBe(400);
    expect((await api.post("owner", "/v1/ai/test", { provider: "mistral", model: "m", apiKey: OR_KEY })).status).toBe(400);
    expect(net.sent).toHaveLength(0);
  });

  it("shares the per-user chat limit (20 a minute)", async () => {
    await put(api, openrouter);
    for (let i = 0; i < 20; i++) {
      net.replies.push(completion("OK"));
      expect((await api.post("owner", "/v1/ai/test")).status).toBe(200);
    }
    const r = await api.post("owner", "/v1/ai/test");
    expect(r.status).toBe(429);
    expect(Number(r.headers.get("retry-after"))).toBeGreaterThan(0);
  });
});

/* ---------- the chat path ---------- */

describe("chat through the OpenAI-compatible path", () => {
  it("OpenRouter: tools pass through, the tool runs, and no Anthropic cache markers are sent", async () => {
    await put(api, openrouter);
    await api.project("UNS");
    net.replies.push(toolCallReply("create_task", { projectKey: "UNS", title: "Ship the router" }), textReply("Added UNS-1."));
    const r = await chat(api, "owner", "add ship the router to UNS");
    expect(r.status).toBe(200);
    const receipt = r.events.find((e) => e.type === "tool-output-available")?.output;
    expect(receipt?.groupId).toMatch(/^[0-9a-f-]{36}$/);
    const [row] = await api.h.db.select().from(tasks).where(eq(tasks.workspaceId, api.workspaceId));
    expect(row!.title).toBe("Ship the router");
    expect(r.events.some((e) => e.type === "text-delta" && e.delta === "Added UNS-1.")).toBe(true);

    expect(net.sent).toHaveLength(2);
    const first = net.sent[0]!;
    expect(first.url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(first.headers.authorization).toBe(`Bearer ${OR_KEY}`);
    expect(first.body.model).toBe("anthropic/claude-sonnet-5-5");
    expect(first.body.stream).toBe(true);
    expect(first.body.max_tokens).toBe(2048);
    const names = (first.body.tools as { type: string; function: { name: string } }[]).map((t) => t.function.name);
    expect(names).toContain("create_task");
    expect(names).toContain("search_tasks");
    expect(JSON.stringify(first.body)).not.toMatch(/cache_control|cacheControl|ephemeral/);
    expect(first.body.messages[0].role).toBe("system");
    // The second step carries the tool result back.
    expect(net.sent[1]!.body.messages.some((m: { role: string }) => m.role === "tool")).toBe(true);
  });

  it("Custom: requests go to the owner's base URL after the DNS check; a rebinding answer stops the chat with a clean error", async () => {
    const lines = captureLogs();
    await put(api, custom);
    await api.project("UNS");
    net.replies.push(toolCallReply("create_task", { projectKey: "UNS", title: "Self-hosted" }), textReply("Done."));
    const r = await chat(api, "owner", "add self-hosted to UNS");
    expect(r.status).toBe(200);
    expect(net.sent.map((s) => s.url)).toEqual(["https://api.together.xyz/v1/chat/completions", "https://api.together.xyz/v1/chat/completions"]);
    expect(net.sent[0]!.body.tools.length).toBeGreaterThan(3);
    expect(net.resolved).toEqual(["api.together.xyz", "api.together.xyz"]);
    expect((await api.h.db.select().from(tasks).where(eq(tasks.workspaceId, api.workspaceId)))[0]!.title).toBe("Self-hosted");

    net.dns["api.together.xyz"] = ["10.1.1.1"];
    const blocked = await chat(api, "owner", "hello");
    const err = blocked.events.find((e) => e.type === "error");
    expect(err?.errorText).toBe("That base URL points to a private or internal address, which Jade won't call. The owner can change it in Settings.");
    expect(net.sent).toHaveLength(2);
    expect([blocked.raw, ...lines].join("\n")).not.toContain(CUSTOM_KEY);
  });

  it("the factory builds an OpenAI-compatible model for OpenRouter and Custom; Custom without a base URL refuses", () => {
    const factory = makeProviderModel({ nodeEnv: "production", fetch: transport, resolve });
    expect(factory({ provider: "anthropic", model: "claude-sonnet-5-5", apiKey: ANT_KEY })).toMatchObject({ provider: expect.stringMatching(/anthropic/) });
    expect(factory({ provider: "openrouter", model: "x/y", apiKey: OR_KEY })).toMatchObject({ provider: expect.stringMatching(/openrouter/), modelId: "x/y" });
    expect(factory({ provider: "custom", model: "m", apiKey: CUSTOM_KEY, baseUrl: "https://api.together.xyz/v1" })).toMatchObject({ provider: expect.stringMatching(/custom/), modelId: "m" });
    expect(() => factory({ provider: "custom", model: "m", apiKey: CUSTOM_KEY })).toThrow(/base URL/);
  });
});

describe("the dev/e2e scripted model (JADE_AI_MOCK)", () => {
  it("passes Test connection, and a key containing \"reject\" fails it as a provider's 401 would", async () => {
    const { devMockModel } = await import("./devMock.js");
    const dev = await makeApi({ nodeEnv: "test", aiModel: devMockModel() });
    apis.push(dev);
    expect((await dev.post("owner", "/v1/ai/test", { ...openrouter, apiKey: "sk-or-e2e-fine-0000" })).body).toEqual({ ok: true, model: openrouter.model });
    expect((await dev.post("owner", "/v1/ai/test", { ...openrouter, apiKey: "sk-or-e2e-reject-0000" })).body).toEqual({ ok: false, error: "Your OpenRouter key was rejected. Check the key and try again." });
  }, 30_000);
});
