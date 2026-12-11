import { expect, request, test, type APIRequestContext, type Page } from "@playwright/test";

// Production smoke test (`npm run smoke`, config playwright.smoke.config.ts). Runs against SMOKE_URL with the
// owner's SMOKE_EMAIL / SMOKE_PASSWORD from the environment, never from this file. One story, in order:
// sign in (or first-run setup, only with SMOKE_ALLOW_SETUP=1), quick-add, tick + Undo, an agent key whose write
// arrives live over /ws, revoke, one chat message if an AI key is set, then everything it made goes to the Trash.
// It touches only what it creates (titles start with "Smoke check", plus one project it archives at the end);
// it leaves the chat history alone.
test.describe.configure({ mode: "serial" });

const EMAIL = process.env.SMOKE_EMAIL ?? "";
const PASSWORD = process.env.SMOKE_PASSWORD ?? "";
const NAME = process.env.SMOKE_NAME ?? "Owner";
const ALLOW_SETUP = process.env.SMOKE_ALLOW_SETUP === "1";
const SETUP_TOKEN = process.env.SMOKE_SETUP_TOKEN ?? ""; // the one-time code the first deploy printed
// A token the quick-add parser can't read as a date, priority or label.
const RUN = `q${Date.now().toString(36)}`;
const TITLE = `Smoke check ${RUN}`;
const AGENT_TITLE = `Smoke check ${RUN} from an agent`;
const KEY_NAME = `Smoke test ${RUN}`;
// Agent keys can't be given the Inbox, so the run makes its own project and archives it at the end.
const PROJECT_KEY = `S${Array.from({ length: 4 }, () => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[Math.floor(Math.random() * 32)]).join("")}`;
let projectId: string | undefined;

let page: Page;
let origin: string;
let api: APIRequestContext; // the signed-in browser context's request (cookie + Origin for CSRF)
const made: string[] = []; // task ids to put in the Trash at the end
let agentKey: { keyId?: string; revoked: boolean } = { revoked: true };

const headers = () => ({ origin });
const row = (title: string) => page.getByTestId("task-row").filter({ hasText: title });
const toast = () => page.getByTestId("toast");
const ask = () => page.getByTestId("ask-sheet");

async function json<T>(p: ReturnType<APIRequestContext["get"]>): Promise<T> {
  const r = await p;
  expect(r.ok(), `${r.url()} → ${r.status()}`).toBeTruthy();
  return (await r.json()) as T;
}

test.beforeAll(async ({ browser, baseURL }) => {
  if (!EMAIL || !PASSWORD) throw new Error("Set SMOKE_EMAIL and SMOKE_PASSWORD (the owner's sign-in) in the environment.");
  origin = baseURL!;
  const ctx = await browser.newContext();
  page = await ctx.newPage();
  api = ctx.request;
});

test.afterAll(async () => {
  // Clean up even when a step failed: revoke the key, move every task this run made to the Trash.
  if (api) {
    if (agentKey.keyId && !agentKey.revoked) await api.delete(`/api/v1/agents/${agentKey.keyId}`, { headers: headers() }).catch(() => {});
    for (const id of made) await api.delete(`/api/v1/tasks/${id}`, { headers: headers() }).catch(() => {});
    if (projectId) await api.post(`/api/v1/projects/${projectId}/archive`, { headers: headers() }).catch(() => {});
  }
  await page?.context().close();
});

test("the site answers over HTTPS with the security headers and a healthy API", async () => {
  const r = await api.get("/api/healthz");
  expect(r.status()).toBe(200);
  expect(await r.json()).toMatchObject({ db: "ok" });
  const home = await api.get("/login");
  expect(home.status()).toBeLessThan(400);
  // Caddy's headers (absent when the smoke test is pointed at a local dev stack over http).
  test.skip(!origin.startsWith("https:"), "not behind Caddy (http)");
  expect(home.headers()["strict-transport-security"]).toContain("max-age=");
  expect(home.headers()["x-content-type-options"]).toBe("nosniff");
  expect(home.headers()["content-security-policy"]).toContain("frame-ancestors 'none'");
  expect(home.headers()["server"]).toBeUndefined();
});

test("sign in (or first-run setup when allowed)", async () => {
  const { needed, tokenRequired } = await json<{ needed: boolean; tokenRequired?: boolean }>(api.get("/api/v1/setup"));
  if (needed) {
    if (!ALLOW_SETUP) {
      throw new Error(
        "This server has no owner yet. Set it up in a browser first, or rerun with SMOKE_ALLOW_SETUP=1 (plus SMOKE_SETUP_TOKEN) to create the owner from SMOKE_NAME / SMOKE_EMAIL / SMOKE_PASSWORD.",
      );
    }
    if (tokenRequired && !SETUP_TOKEN) throw new Error("This server needs the one-time setup code: set SMOKE_SETUP_TOKEN to the code the first deploy printed.");
    await page.goto(SETUP_TOKEN ? `/setup?token=${encodeURIComponent(SETUP_TOKEN)}` : "/setup");
    await expect(page.getByRole("heading", { name: "Set up Jade" })).toBeVisible();
    await page.waitForLoadState("networkidle"); // hydrated, so the form submits through the app
    if (SETUP_TOKEN) {
      await expect(page.getByLabel("Setup code")).toHaveValue(SETUP_TOKEN); // prefilled from ?token=
      expect(page.url()).not.toContain("token="); // and dropped from the address bar
    }
    await page.getByLabel("Your name").fill(NAME);
    await page.getByLabel("Email").fill(EMAIL);
    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Create workspace" }).click();
  } else {
    await page.goto("/login");
    await page.waitForLoadState("networkidle"); // hydrated, so the form submits through the app
    await page.getByLabel("Email").fill(EMAIL);
    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Sign in" }).click();
  }
  await expect(page).toHaveURL(/\/now$/);
  await expect(page.getByRole("heading", { name: "Now", level: 1 })).toBeVisible();
});

test("quick-add a task; tick it; Undo brings it back", async () => {
  // The live feed should come over the WebSocket through Caddy (/ws), not the polling fallback.
  const socket = page.waitForEvent("websocket", { predicate: (ws) => new URL(ws.url()).pathname === "/ws", timeout: 20_000 });
  await page.goto("/tasks");
  const ws = await socket;
  if (origin.startsWith("https:")) expect(ws.url()).toBe(`${origin.replace(/^https/, "wss")}/ws`);

  const input = page.getByLabel("Add a task");
  await input.fill(TITLE);
  await expect(page.locator('#quick-add-chips [data-chip="project"]')).toHaveText("Inbox");
  const created = page.waitForResponse((r) => r.url().endsWith("/api/v1/ops") && r.request().method() === "POST");
  await input.press("Enter");
  expect((await created).ok()).toBeTruthy();
  await expect(toast()).toContainText(/Added INB-\d+ to Inbox/);
  const { tasks } = await json<{ tasks: { id: string; ref: string; title: string; status: string }[] }>(api.get("/api/v1/tasks"));
  const task = tasks.find((t) => t.title === TITLE);
  expect(task, "the quick-added task is on the server").toBeTruthy();
  made.push(task!.id);

  await page.goto("/tasks?view=nodate");
  await expect(row(TITLE)).toBeVisible();
  await row(TITLE).getByRole("button", { name: `Complete ${task!.ref}` }).click();
  await expect(toast()).toContainText(`Completed ${task!.ref}`);
  await expect.poll(async () => (await json<{ task: { status: string } }>(api.get(`/api/v1/tasks/${task!.ref}`))).task.status).toBe("done");
  await toast().getByRole("button", { name: "Undo" }).click();
  await expect(toast()).toContainText("Undone");
  await expect(page.getByRole("button", { name: `Complete ${task!.ref}` })).toBeVisible();
  await expect.poll(async () => (await json<{ task: { status: string } }>(api.get(`/api/v1/tasks/${task!.ref}`))).task.status).toBe("todo");
});

test("an agent key's write shows up live; revoking it ends the key", async () => {
  const r = await api.post("/api/v1/projects", { data: { key: PROJECT_KEY, name: `Smoke check ${RUN}`, color: "#8a8984" }, headers: headers() });
  expect(r.ok(), `create project → ${r.status()}`).toBeTruthy();
  projectId = ((await r.json()) as { results: { id: string }[] }).results[0]!.id;

  await page.goto("/settings/agents");
  await expect(page.getByRole("heading", { name: "Agents & keys" })).toBeVisible();
  await page.getByRole("button", { name: /^(New key|Create a key for Claude Code)$/ }).click();
  const form = page.getByRole("form", { name: "New agent key" });
  await form.getByLabel("Name").fill(KEY_NAME);
  const box = form.getByRole("checkbox", { name: new RegExp(PROJECT_KEY) });
  if (!(await box.isChecked())) await box.check();
  const createdKey = page.waitForResponse((r) => r.url().endsWith("/api/v1/agents") && r.request().method() === "POST");
  await form.getByRole("button", { name: "Create key" }).click();
  agentKey = { keyId: ((await (await createdKey).json()) as { agent: { keyId: string } }).agent.keyId, revoked: false };
  const reveal = page.getByRole("region", { name: "Your new key" });
  const key = await reveal.getByTestId("agent-key").innerText();
  expect(key).toMatch(/^jade_live_/);
  await expect(reveal).toContainText(`${origin}/api/mcp`);
  await reveal.getByRole("button", { name: "I've copied it" }).click();

  // The agent (no cookie, Bearer only) adds a task while its project is open: it must arrive without a reload.
  await page.goto(`/p/${PROJECT_KEY}`);
  await expect(page.getByRole("heading", { name: `Smoke check ${RUN}`, level: 1 })).toBeVisible();
  await page.waitForLoadState("networkidle");
  const agent = await request.newContext({ baseURL: origin });
  try {
    const res = await agent.post("/api/v1/tasks", { data: { projectId, title: AGENT_TITLE }, headers: { authorization: `Bearer ${key}` } });
    expect(res.status()).toBe(201);
    made.push(((await res.json()) as { results: { id: string }[] }).results[0]!.id);
    await expect(row(AGENT_TITLE)).toBeVisible({ timeout: 10_000 });

    // MCP answers too (an initialize call): /api/mcp (the address the Agents page hands out) and, behind Caddy, /mcp.
    const init = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "jade-smoke", version: "1" } } };
    for (const path of origin.startsWith("https:") ? ["/api/mcp", "/mcp"] : ["/api/mcp"]) {
      const mcp = await agent.post(path, { data: init, headers: { authorization: `Bearer ${key}`, accept: "application/json, text/event-stream" } });
      expect(mcp.status(), `POST ${path} initialize`).toBe(200);
      expect(JSON.stringify(await mcp.json())).toContain("serverInfo");
    }

    await page.goto("/settings/agents");
    const keyRow = page.locator("tr").filter({ hasText: KEY_NAME });
    await keyRow.getByRole("button", { name: `Revoke ${KEY_NAME}` }).click();
    await keyRow.getByRole("group", { name: /Revoke/ }).getByRole("button", { name: "Revoke" }).click();
    await expect(page.locator("tr").filter({ hasText: KEY_NAME })).toHaveCount(0);
    agentKey.revoked = true;
    expect((await agent.get("/api/v1/tasks", { headers: { authorization: `Bearer ${key}` } })).status()).toBe(401);
  } finally {
    await agent.dispose();
  }
});

test("Ask Jade answers, streamed through Caddy (skipped without an AI key)", async () => {
  const ai = await json<{ hasKey: boolean; provider: string | null; model: string | null }>(api.get("/api/v1/ai"));
  test.skip(!ai.hasKey, "no AI key configured in Settings");
  await page.goto("/now");
  // Ask Jade is a ⌘J sheet since the redesign.
  await page.keyboard.press("ControlOrMeta+j");
  const box = ask().getByLabel("Message Jade");
  await expect(box).toBeEnabled();
  const log = ask().getByRole("log", { name: "Conversation" });
  const t0 = Date.now();
  const reply = page.waitForResponse((r) => r.url().endsWith("/api/v1/chat") && r.request().method() === "POST", { timeout: 60_000 });
  await box.fill("Count from one to forty in words, separated by spaces. Nothing else, and don't change any tasks.");
  await box.press("Enter");
  const res = await reply;
  expect(res.status(), "POST /api/v1/chat").toBe(200);
  expect(res.headers()["content-encoding"], "the chat stream must not be compressed").toBeUndefined();
  const headersAt = Date.now() - t0;
  // First words on screen, then the whole reply. A buffering proxy would show everything at once at the end.
  await expect(log).toContainText(/\bthree\b/i, { timeout: 60_000 });
  const firstWordsAt = Date.now() - t0;
  await res.finished();
  const doneAt = Date.now() - t0;
  await expect(log).toContainText(/\bforty\b/i);
  await expect(ask().getByRole("button", { name: "Stop" })).toHaveCount(0, { timeout: 30_000 });
  await expect(log.getByRole("alert")).toHaveCount(0);
  console.log(`chat (${ai.provider} · ${ai.model}): headers ${headersAt} ms, first words ${firstWordsAt} ms, done ${doneAt} ms`);
  if (doneAt - headersAt > 1500) expect(firstWordsAt, "the reply streamed in, not all at once").toBeLessThan(doneAt - 200);
});

test("clean up: the tasks this run made go to the Trash; its project is archived", async () => {
  for (const id of made.splice(0)) {
    const r = await api.delete(`/api/v1/tasks/${id}`, { headers: headers() });
    expect(r.ok(), `DELETE task → ${r.status()}`).toBeTruthy();
  }
  const { tasks } = await json<{ tasks: { title: string }[] }>(api.get("/api/v1/tasks?includeDone=true"));
  expect(tasks.filter((t) => t.title.includes(RUN))).toHaveLength(0);
  if (projectId) {
    expect((await api.post(`/api/v1/projects/${projectId}/archive`, { headers: headers() })).ok()).toBeTruthy();
    projectId = undefined;
  }
});
