import { expect, request, test, type APIRequestContext, type Page } from "@playwright/test";

// Redesign Task 5: the Inbox, a list with a detail pane. An agent asks a question (answered from the Inbox with ⌘↵)
// and another proposes a rule (kept from the keyboard: J, K, then Enter to reach "Keep rule" and Enter again).
// At 390 px an item opens full screen, and Back returns to the list. Fictional data (Orbit/ORB, Lumen/LUM); every key
// it makes is revoked at the end and its projects are archived again if they were.
test.describe.configure({ mode: "serial" });

const OWNER = { name: "Sam", email: "sam@example.com", password: "correct horse battery" };
const PROJECTS = [
  { key: "ORB", name: "Orbit", color: "#4f46e5" },
  { key: "LUM", name: "Lumen", color: "#0e7490" },
];
const QUESTION = "Existing users still have passwords. Keep password sign-in as a fallback for 30 days, or move everyone at once?";
const RULE = "Before any migration in lumen-api, run pnpm db:check and stop if it fails.";

let page: Page;
let origin: string;
let bare: APIRequestContext;
const pid: Record<string, string> = {};
const keys: Record<string, { key: string; keyId: string }> = {};
const archivedBefore = new Set<string>();
let ref = "";
let runId = "";
let ruleId = "";

const as = async (who: string, method: "get" | "post", url: string, data?: unknown) => {
  const r = await bare[method](`/api/v1${url}`, { headers: { authorization: `Bearer ${keys[who]!.key}` }, ...(data ? { data } : {}) });
  expect(r.ok(), `${who} ${method} ${url} → ${r.status()} ${await r.text()}`).toBe(true);
  return r.json();
};

async function allChanges(req: APIRequestContext) {
  const out: { groupId: string; entityType: string; entityId: string }[] = [];
  let since = 0;
  for (;;) {
    const p = (await (await req.get(`/api/v1/changes?since=${since}&limit=500`)).json()) as { changes: typeof out; lastActivityId: number; hasMore: boolean };
    out.push(...p.changes);
    since = p.lastActivityId;
    if (!p.hasMore) return out;
  }
}

test.beforeAll(async ({ browser, baseURL }) => {
  origin = baseURL!;
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const req = ctx.request;
  const setup = (await (await req.get("/api/v1/setup")).json()) as { needed: boolean };
  if (setup.needed) expect((await req.post("/api/v1/setup", { data: OWNER, headers: { origin } })).status()).toBe(201);
  else expect((await req.post("/api/v1/auth/login", { data: { email: OWNER.email, password: OWNER.password }, headers: { origin } })).status()).toBe(204);
  const listed = async () => ((await (await req.get("/api/v1/projects")).json()) as { projects: { id: string; key: string; archivedAt: string | null }[] }).projects;
  for (const p of PROJECTS) {
    const have = (await listed()).find((x) => x.key === p.key);
    if (!have) {
      const r = await req.post("/api/v1/projects", { data: p, headers: { origin } });
      expect(r.status()).toBe(201);
      pid[p.key] = ((await r.json()) as { results: { id: string }[] }).results[0]!.id;
      continue;
    }
    pid[p.key] = have.id;
    if (have.archivedAt) {
      archivedBefore.add(have.id);
      const last = (await allChanges(req)).filter((c) => c.entityType === "project" && c.entityId === have.id).pop()!;
      expect((await req.post(`/api/v1/undo/${last.groupId}`, { data: {}, headers: { origin } })).status()).toBe(200);
    }
  }
  for (const [id, name, key] of [
    ["claude", "Claude · orbit-app", "ORB"],
    ["codex", "Codex · lumen-api", "LUM"],
  ] as const) {
    const r = await req.post("/api/v1/agents", { data: { name, projectIds: [pid[key]] }, headers: { origin } });
    expect(r.status()).toBe(201);
    const body = (await r.json()) as { key: string; agent: { keyId: string } };
    keys[id] = { key: body.key, keyId: body.agent.keyId };
  }
  const t = await req.post("/api/v1/tasks", { data: { projectId: pid.ORB, title: "Move sign-in to passkeys" }, headers: { origin } });
  ref = ((await t.json()) as { results: { ref: string }[] }).results[0]!.ref;
  page = await ctx.newPage();
  bare = await request.newContext({ baseURL: origin });

  runId = ((await as("claude", "post", `/tasks/${ref}/claim`, { client: "Claude Code", repo: "orbit-app", branch: "feat/passkeys" })) as { runId: string }).runId;
  await as("claude", "post", `/tasks/${ref}/checkpoint`, { done: "Passkey table and migration added", next: "Sign-in screen" });
  await as("claude", "post", `/tasks/${ref}/ask`, { question: QUESTION });
  const m = (await as("codex", "post", "/projects/LUM/memory", { kind: "rule", text: RULE })) as { entry?: { id: string } };
  ruleId = m.entry?.id ?? "";
});

test.afterAll(async () => {
  const req = page?.context().request;
  if (req) {
    await req.post(`/api/v1/runs/${runId}/take-back`, { data: {}, headers: { origin } }).catch(() => {});
    for (const k of Object.values(keys)) await req.delete(`/api/v1/agents/${k.keyId}`, { headers: { origin } });
    const ids = Object.values(pid).filter((id) => archivedBefore.has(id));
    if (ids.length) await req.post("/api/v1/ops", { data: { ops: ids.map((id) => ({ op: "project.archive", id })) }, headers: { origin } });
  }
  await bare?.dispose();
  await page?.context().close();
});

test("on Now, list keys wait for a visible selection, and G then A goes to Agents without approving the rule", async () => {
  const status = async () => {
    const mem = (await (await page.context().request.get("/api/v1/projects/LUM/memory?status=all")).json()) as { entries: { id: string; status: string }[] };
    return mem.entries.find((e) => e.id === ruleId)?.status;
  };
  await page.goto("/now");
  const needs = page.getByRole("region", { name: "Needs you" });
  await expect(needs.locator(`[data-memory="${ruleId}"]`)).toBeVisible();
  // Nothing is selected yet, so E, A and Enter do nothing.
  await page.mouse.click(760, 20);
  for (const k of ["e", "a", "Enter"]) await page.keyboard.press(k);
  await page.waitForTimeout(500);
  expect(await status()).toBe("needs_review");
  await expect(needs.locator(`[data-memory="${ruleId}"]`)).toBeVisible();
  // G then A is "go to Agents", never "approve".
  await page.keyboard.press("g");
  await page.keyboard.press("a");
  await expect(page).toHaveURL(/\/agents$/);
  await page.waitForTimeout(400);
  expect(await status()).toBe("needs_review");
});

test("answer an agent's question from the Inbox", async () => {
  await page.goto("/inbox");
  await expect(page.getByRole("heading", { name: "Inbox", level: 1 })).toBeVisible();
  const item = page.getByTestId("inbox-item").filter({ hasText: QUESTION.slice(0, 40) });
  await item.click();
  await expect(item).toHaveAttribute("aria-selected", "true");
  const detail = page.getByRole("region", { name: "Claude · orbit-app asks" });
  await expect(detail).toContainText(QUESTION);
  // What the agent sent with it: its last checkpoint.
  await expect(detail).toContainText("Checkpoint: Passkey table and migration added");
  // R focuses the composer; ⌘↵ sends.
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await item.click();
  await page.keyboard.press("r");
  const composer = detail.getByLabel("Answer Claude · orbit-app");
  await expect(composer).toBeFocused();
  await composer.fill("Keep both for 30 days, then remove passwords.");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(detail).toContainText("reads it on its next call");
  const got = (await as("claude", "get", `/tasks/${ref}`)) as { answer: { status: string; answer: string } };
  expect(got.answer).toMatchObject({ status: "answered", answer: "Keep both for 30 days, then remove passwords." });
  // It leaves the list after a moment.
  await expect(page.getByTestId("inbox-item").filter({ hasText: QUESTION.slice(0, 40) })).toHaveCount(0, { timeout: 6000 });
});

test("keep a proposed rule from the keyboard: J, K, then Enter", async () => {
  await page.goto("/inbox");
  const rule = page.getByTestId("inbox-item").filter({ hasText: RULE.slice(0, 30) });
  await expect(rule).toBeVisible();
  // Move to the rule with J (other items from earlier specs may sit above it), one step past and back with K.
  const items = page.getByTestId("inbox-item");
  const n = await items.count();
  const at = await rule.evaluate((el) => [...document.querySelectorAll('[data-testid="inbox-item"]')].indexOf(el));
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  for (let i = 0; i < at; i++) await page.keyboard.press("j");
  if (at < n - 1) {
    await page.keyboard.press("j");
    await page.keyboard.press("k");
  }
  await expect(rule).toHaveAttribute("aria-selected", "true");
  // Enter opens the item: the primary action takes focus. Enter again keeps the rule.
  await page.keyboard.press("Enter");
  const keep = page.getByRole("region", { name: "Rule to review" }).getByRole("button", { name: /^Keep rule/ });
  await expect(keep).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(rule).toHaveCount(0);
  if (ruleId) {
    const mem = (await (await page.context().request.get("/api/v1/projects/LUM/memory")).json()) as { entries: { id: string; status: string }[] };
    expect(mem.entries.find((e) => e.id === ruleId)?.status).toBe("active");
  }
});

test("on a phone an item opens full screen, and Back returns to the list", async () => {
  // Something to open: the agent asks again.
  await as("claude", "post", `/tasks/${ref}/ask`, { question: "Email everyone a sign-in link first?" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/inbox");
  const item = page.getByTestId("inbox-item").filter({ hasText: "Email everyone a sign-in link first?" });
  await item.click();
  const detail = page.getByRole("region", { name: "Claude · orbit-app asks" });
  await expect(detail).toBeVisible();
  await expect.poll(async () => {
    const b = await detail.boundingBox();
    return b ? [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)] : null;
  }).toEqual([0, 0, 390, 844]);
  await detail.getByRole("button", { name: "Inbox" }).click();
  await expect(detail).toBeHidden();
  await expect(item).toBeVisible();
  // The browser's back closes it too.
  await item.click();
  await expect(detail).toBeVisible();
  await page.goBack();
  await expect(detail).toBeHidden();
  await expect(page).toHaveURL(/\/inbox$/);
  await page.setViewportSize({ width: 1440, height: 900 });
});
