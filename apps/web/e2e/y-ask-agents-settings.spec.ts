import fs from "node:fs";
import path from "node:path";
import { expect, request, test, type Page } from "@playwright/test";
import { PROJECTS, SEED, daysFromNow } from "./seed";

// Task 14: Settings (the AI key), Ask Jade (streaming, receipts with Undo / Redo, Confirm for a
// delete) and Agents (a key shown once, an agent's write arriving live, revoke). Runs after views.spec.ts
// and before zz-ratelimit.spec.ts (files run in name order) on the same stack. The chat answers with the
// API's scripted test model (JADE_AI_MOCK=1 in playwright.config.ts), never a real provider.
test.describe.configure({ mode: "serial" });

const SHOTS = path.resolve(__dirname, "../../../test-results/shots/task14");
const OWNER = { email: "sam@example.com", password: "correct horse battery" };
const FAKE_KEY = "sk-ant-e2e-not-a-real-key-WXYZ";
let page: Page;
let origin: string;
const refs: Record<string, string> = {};
const ids: Record<string, string> = {};

async function setTheme(p: Page, theme: "light" | "dark") {
  await p.evaluate((t) => {
    localStorage.setItem("jade-theme", t);
    if (t === "dark") document.documentElement.setAttribute("data-theme", "dark");
    else document.documentElement.removeAttribute("data-theme");
  }, theme);
}

/** Screenshots at 1440×900 and 390×844, light and dark. `before` runs at each size. */
async function shoot(p: Page, name: string, before?: (w: number) => Promise<void>) {
  fs.mkdirSync(SHOTS, { recursive: true });
  for (const [w, h] of [
    [1440, 900],
    [390, 844],
  ] as const) {
    await p.setViewportSize({ width: w, height: h });
    if (before) await before(w);
    for (const theme of ["light", "dark"] as const) {
      await setTheme(p, theme);
      await p.waitForTimeout(250);
      await p.screenshot({ path: path.join(SHOTS, `${name}-${w}-${theme}.png`) });
    }
  }
  await p.setViewportSize({ width: 1440, height: 900 });
  await setTheme(p, "light");
}

// The sheet (Settings also has an "Ask Jade" section, so not by role).
const ask = (p: Page) => p.getByTestId("ask-sheet");
const receipt = (p: Page, text: string | RegExp) => ask(p).locator("[data-receipt]").filter({ hasText: text });
/** Ask Jade is a sheet (⌘J) at every width since the redesign: open it when a step needs it. */
const openAsk = async (p: Page = page) => {
  if (!(await ask(p).getByLabel("Message Jade").isVisible())) await p.keyboard.press("ControlOrMeta+j");
  await expect(ask(p).getByLabel("Message Jade")).toBeVisible();
};
const closeAsk = async (p: Page = page) => {
  if (await ask(p).getByLabel("Message Jade").isVisible()) await ask(p).getByRole("button", { name: "Close Ask Jade" }).click();
  await expect(ask(p)).toBeHidden();
};
const openAskOnPhone = async () => openAsk();
const closeAskOnPhone = async () => closeAsk();
/** Sends a message once the previous reply has finished (while one streams, the button is Stop). */
const say = async (p: Page, text: string) => {
  const box = ask(p).getByLabel("Message Jade");
  await box.fill(text);
  await expect(ask(p).getByRole("button", { name: "Send" })).toBeEnabled();
  await box.press("Enter");
  await expect(box).toHaveValue("");
};
/** The task as the API has it now (null once it is in Trash). */
async function live(id: string): Promise<boolean> {
  const r = await page.context().request.get("/api/v1/tasks?includeDone=true");
  const { tasks } = (await r.json()) as { tasks: { id: string }[] };
  return tasks.some((t) => t.id === id);
}

test.beforeAll(async ({ browser, baseURL }) => {
  origin = baseURL!;
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const req = ctx.request;
  const res = await req.post("/api/v1/auth/login", { data: OWNER, headers: { origin } });
  expect(res.status()).toBe(204);
  page = await ctx.newPage();
  // A clean slate: no tasks, the prototype's projects, no AI key, an empty conversation, earlier keys revoked.
  const { tasks } = (await (await req.get("/api/v1/tasks?includeDone=true")).json()) as { tasks: { id: string }[] };
  if (tasks.length) expect((await req.post("/api/v1/ops", { data: { ops: tasks.map((t) => ({ op: "task.delete", id: t.id })) }, headers: { origin } })).ok()).toBeTruthy();
  const { projects } = (await (await req.get("/api/v1/projects")).json()) as { projects: { id: string; key: string; archivedAt: string | null }[] };
  for (const p of projects.filter((x) => !["INB", "UNS", "PRM", "ME"].includes(x.key) && !x.archivedAt)) await req.post(`/api/v1/projects/${p.id}/archive`, { headers: { origin } });
  const pid: Record<string, string> = Object.fromEntries(projects.map((p) => [p.key, p.id]));
  for (const p of PROJECTS) {
    if (pid[p.key]) continue;
    const r = await req.post("/api/v1/projects", { data: p, headers: { origin } });
    pid[p.key] = ((await r.json()) as { results: { id: string }[] }).results[0]!.id;
  }
  for (const t of SEED) {
    const r = await req.post("/api/v1/tasks", {
      data: { projectId: pid[t.p], title: t.title, status: t.status ?? "todo", priority: t.priority, due: t.due === null ? null : daysFromNow(t.due), labels: t.labels },
      headers: { origin },
    });
    const task = ((await r.json()) as { results: { id: string; ref: string }[] }).results[0]!;
    refs[t.title] = task.ref;
    ids[t.title] = task.id;
  }
  await req.delete("/api/v1/ai/key", { headers: { origin } });
  await req.delete("/api/v1/chat/history", { headers: { origin } });
  const { agents } = (await (await req.get("/api/v1/agents")).json()) as { agents: { keyId: string; revokedAt: string | null }[] };
  for (const a of agents.filter((x) => !x.revokedAt)) await req.delete(`/api/v1/agents/${a.keyId}`, { headers: { origin } });
});

test.afterAll(async () => {
  await page?.context().close();
});

test("Settings: the owner saves a provider, model and key; only the hint comes back", async () => {
  await page.goto("/settings");
  await expect(page).toHaveURL(/\/settings\/account$/);
  await expect(page.getByRole("heading", { name: "Account", level: 1 })).toBeVisible();
  // Settings has one topic per page: Ask Jade's AI has its own.
  await page.getByRole("navigation", { name: "Settings" }).getByRole("link", { name: "Ask Jade AI" }).click();
  await expect(page).toHaveURL(/\/settings\/ai$/);
  await expect(page.getByRole("heading", { name: "Ask Jade AI", level: 1 })).toBeVisible();
  await openAsk();
  await expect(ask(page).getByText("No AI key")).toBeVisible();
  await closeAsk();
  await expect(page.getByTestId("ai-status")).toHaveText("Not set up");
  // Anthropic and its suggested model are preselected; the key is needed.
  await expect(page.getByRole("radio", { name: "Anthropic" })).toHaveAttribute("aria-checked", "true");
  await expect(page.getByLabel("Model", { exact: true })).toHaveValue("claude-sonnet-5-5");
  const save = page.getByRole("button", { name: "Save" });
  await expect(save).toBeDisabled();
  await page.getByRole("button", { name: "Opus 5.5" }).click();
  await expect(page.getByLabel("Model", { exact: true })).toHaveValue("claude-opus-5-5");
  await page.getByRole("button", { name: "Sonnet 5.5" }).click();
  await page.getByLabel("API key", { exact: true }).fill(FAKE_KEY);
  await expect(save).toBeEnabled();
  await save.click();
  await expect(page.getByTestId("key-hint")).toHaveText("••••WXYZ");
  await expect(page.getByLabel("API key", { exact: true })).toHaveCount(0);
  await expect(page.getByTestId("ai-status")).toHaveText("Anthropic · claude-sonnet-5-5");
  // Ask Jade picks it up at once, and the key itself is nowhere on the page.
  await openAsk();
  await expect(ask(page).getByText("Sonnet 5.5 · your key")).toBeVisible();
  await expect(ask(page).getByText("Uses the workspace Anthropic key")).toBeVisible();
  await closeAsk();
  expect(await page.content()).not.toContain(FAKE_KEY);
  await page.reload();
  await expect(page.getByTestId("key-hint")).toHaveText("••••WXYZ");
  await shoot(page, "settings", closeAskOnPhone);
});

test("Ask Jade streams a reply word by word, not all at once", async () => {
  await page.goto("/now");
  // Closed until asked for: ⌘J opens it and the composer has focus.
  await expect(ask(page)).toBeHidden();
  await page.keyboard.press("ControlOrMeta+j");
  await expect(ask(page).getByLabel("Message Jade")).toBeFocused();
  await expect(ask(page).getByText("Today at a glance")).toBeVisible();
  const t0 = Date.now();
  await say(page, "slow please");
  // The mock sends one word every 250 ms: the first words show while the rest is still coming.
  await expect(ask(page).getByText(/This reply arrives/)).toBeVisible({ timeout: 3000 });
  const firstWords = Date.now() - t0;
  await expect(ask(page).getByText("stream in.")).toHaveCount(0);
  await expect(ask(page).getByText(/watch it stream in\./)).toBeVisible({ timeout: 8000 });
  const whole = Date.now() - t0;
  expect(whole - firstWords).toBeGreaterThan(1500);
  console.log(`chat stream: first words after ${firstWords} ms, whole reply after ${whole} ms`);
});

test("a receipt appears for the AI's change; Undo removes the task; Redo brings it back", async () => {
  await say(page, "add Relay webhook secret to UNS");
  const r = receipt(page, /Created UNS-\d+ “Relay webhook secret”/);
  await expect(r).toBeVisible();
  const ref = (await r.locator("b").innerText()).match(/UNS-\d+/)![0];
  // The task arrives on the live feed: it's in the Unsung list.
  await page.getByLabel("Navigation").getByRole("link", { name: /Unsung/ }).click();
  await expect(page.getByTestId("task-row").filter({ hasText: "Relay webhook secret" })).toBeVisible();
  const { task } = (await (await page.context().request.get(`/api/v1/tasks/${ref}`)).json()) as { task: { id: string } };

  await r.getByRole("button", { name: /^Undo/ }).click();
  await expect(r.getByRole("button", { name: /^Redo/ })).toBeVisible();
  await expect(page.getByTestId("task-row").filter({ hasText: "Relay webhook secret" })).toHaveCount(0);
  await expect.poll(() => live(task.id)).toBe(false);

  await r.getByRole("button", { name: /^Redo/ }).click();
  await expect(r.getByRole("button", { name: /^Undo/ })).toBeVisible();
  await expect(page.getByTestId("task-row").filter({ hasText: "Relay webhook secret" })).toBeVisible();
  await expect.poll(() => live(task.id)).toBe(true);
  // Undone once more for the screenshot (struck through, with Redo); it survives a reload.
  await r.getByRole("button", { name: /^Undo/ }).click();
  await expect(r.getByRole("button", { name: /^Redo/ })).toBeVisible();
  await page.reload();
  await openAsk();
  await expect(receipt(page, /Relay webhook secret/).getByRole("button", { name: /^Redo/ })).toBeVisible();
});

test("the conversation survives moving between screens with the sheet open; Esc and ⌘J close it", async () => {
  await page.goto("/now");
  await openAsk();
  await say(page, "add Survive a route change to UNS");
  await expect(receipt(page, /Survive a route change/)).toBeVisible();
  // The page stays live beside the sheet on a desktop: the sidebar takes the click.
  await page.getByLabel("Navigation").getByRole("link", { name: /^Inbox/ }).click();
  await expect(page).toHaveURL(/\/inbox$/);
  await expect(ask(page).getByLabel("Message Jade")).toBeVisible();
  await expect(receipt(page, /Survive a route change/)).toBeVisible();
  // A draft survives closing and reopening.
  await ask(page).getByLabel("Message Jade").fill("half a thought");
  await page.keyboard.press("Escape");
  await expect(ask(page)).toBeHidden();
  await page.keyboard.press("ControlOrMeta+j");
  await expect(ask(page).getByLabel("Message Jade")).toHaveValue("half a thought");
  await expect(receipt(page, /Survive a route change/)).toBeVisible();
  await ask(page).getByLabel("Message Jade").fill("");
  await page.keyboard.press("ControlOrMeta+j");
  await expect(ask(page)).toBeHidden();
  // On a phone it is a bottom sheet, opened from the tab bar, with the same conversation.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("navigation", { name: "Tabs" }).getByRole("button", { name: "Ask Jade" }).click();
  await expect(receipt(page, /Survive a route change/)).toBeVisible();
  // Settled: a bottom sheet, its top well below the top bar, its bottom on the screen's edge.
  await expect.poll(async () => { const b = (await ask(page).boundingBox())!; return Math.round(b.y + b.height); }).toBe(844);
  expect((await ask(page).boundingBox())!.y).toBeGreaterThan(80);
  await closeAsk();
  await page.setViewportSize({ width: 1440, height: 900 });
});

test("a receipt's ref opens the task beside the open sheet, focused; Esc closes the drawer only, then the sheet", async () => {
  await page.goto("/now");
  await openAsk();
  await say(page, "add Beside the sheet to UNS");
  const r = receipt(page, /Beside the sheet/);
  await expect(r).toBeVisible();
  const refButton = r.getByRole("button", { name: /^Open UNS-\d+$/ });
  await refButton.click();
  const drawer = page.getByTestId("drawer");
  await expect(drawer).toBeVisible();
  await expect(drawer).toBeFocused();
  // Fully visible: the drawer sits left of the sheet, neither covers the other.
  await expect.poll(async () => (await drawer.boundingBox())!.x + (await drawer.boundingBox())!.width).toBeLessThanOrEqual((await ask(page).boundingBox())!.x);
  expect((await drawer.boundingBox())!.x).toBeGreaterThanOrEqual(0);
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
  await expect(ask(page).getByLabel("Message Jade")).toBeVisible();
  await expect(refButton).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(ask(page)).toBeHidden();
});

test("one Esc closes only the topmost layer; clearing quick-add with Esc closes nothing", async () => {
  await page.goto("/tasks");
  await openAsk();
  // ⌘K over the sheet: Esc closes ⌘K only.
  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.getByRole("dialog", { name: "Command menu" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Command menu" })).toHaveCount(0);
  await expect(ask(page).getByLabel("Message Jade")).toBeVisible();
  // A menu over the sheet: Esc closes the menu only.
  await page.getByLabel("Navigation").getByRole("button", { name: /Workspace:/ }).click();
  await expect(page.getByRole("menu", { name: "Workspaces" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu", { name: "Workspaces" })).toHaveCount(0);
  await expect(ask(page).getByLabel("Message Jade")).toBeVisible();
  // A task row's drawer over the sheet: Esc closes the drawer only.
  await page.getByTestId("task-row").first().getByRole("button").nth(1).click();
  await expect(page.getByTestId("drawer")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("drawer")).toHaveCount(0);
  await expect(ask(page).getByLabel("Message Jade")).toBeVisible();
  // Quick-add: Esc clears what was typed and nothing else closes.
  const qa = page.getByLabel("Add a task");
  await qa.fill("never mind");
  await qa.press("Escape");
  await expect(qa).toHaveValue("");
  await expect(ask(page).getByLabel("Message Jade")).toBeVisible();
  // Then the sheet itself.
  await page.keyboard.press("Escape");
  await expect(ask(page)).toBeHidden();
});

test("on a phone the sheet is a modal dialog: the page behind is inert, Tab stays inside, focus comes back", async () => {
  await page.goto("/now");
  await page.setViewportSize({ width: 390, height: 844 });
  const opener = page.getByRole("navigation", { name: "Tabs" }).getByRole("button", { name: "Ask Jade" });
  await opener.click();
  const dialog = page.getByRole("dialog", { name: "Ask Jade" });
  await expect(dialog).toHaveAttribute("aria-modal", "true");
  await expect(ask(page).getByLabel("Message Jade")).toBeFocused();
  // Behind it, nothing takes focus or clicks.
  expect(await page.locator("nav[aria-label='Tabs']").evaluate((el) => (el as HTMLElement).inert)).toBe(true);
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => !!document.activeElement?.closest("[data-testid='ask-sheet']"))).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(ask(page)).toBeHidden();
  await expect(opener).toBeFocused();
  // On a desktop it is a side panel (complementary), not a dialog.
  await page.setViewportSize({ width: 1440, height: 900 });
  await openAsk();
  await expect(page.getByRole("complementary", { name: "Ask Jade" })).toBeVisible();
  await closeAsk();
});

test("a delete asks first: typed yes doesn't unlock it, Confirm does", async () => {
  const title = "Get PayGate live keys";
  const ref = refs[title]!;
  await openAsk();
  await say(page, `delete ${ref}`);
  const cards = ask(page).getByRole("group", { name: "Needs your OK" });
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText(`Delete ${ref}`);
  // While the reply is still streaming the server doesn't know the card yet: Confirm waits.
  const finishing = cards.first().getByRole("button", { name: "Finishing…" });
  await expect(finishing).toBeVisible();
  await expect(finishing).toBeDisabled();
  await finishing.click({ force: true }).catch(() => {}); // a click now does nothing
  await expect(cards.first().getByRole("button", { name: "Confirm" })).toBeEnabled();
  await expect(cards.first()).not.toContainText("Not ready yet");
  await expect(ask(page).getByText("Press Confirm to go ahead.").first()).toBeVisible();

  // Typing yes makes the model retry with confirmed: true, and the server still says no.
  await say(page, "yes");
  await expect(cards).toHaveCount(2);
  await expect(cards.first()).toContainText("Not confirmed");
  expect(await live(ids[title]!)).toBe(true);
  await expect(cards.last().getByRole("button", { name: "Finishing…" })).toBeDisabled();
  await expect(cards.last().getByRole("button", { name: "Confirm" })).toBeEnabled();
  await page.mouse.move(0, 0);
  await shoot(page, "ask-confirm", openAskOnPhone);

  await cards.last().getByRole("button", { name: "Confirm" }).click();
  await expect(ask(page).getByText("Confirmed. Go ahead.")).toBeVisible();
  await expect(receipt(page, `Moved ${ref}`)).toBeVisible();
  await expect(cards.last()).toContainText("Confirmed and done.");
  await expect.poll(() => live(ids[title]!)).toBe(false);
  await expect(ask(page).getByText(/^Done\. Moved/)).toBeVisible();
  await shoot(page, "ask-conversation", openAskOnPhone);
});

test("Agents: a key is shown once with the Claude Code command; its write shows live; revoke ends it", async () => {
  await page.goto("/settings/agents");
  await expect(page.getByRole("heading", { name: "Agents & keys" })).toBeVisible();
  // No keys yet: the first run shows the real setup for the picked client and "Create a key for …".
  const first = page.getByRole("region", { name: "Connect your first agent" });
  await first.getByRole("radio", { name: "Codex" }).click();
  await expect(first.getByTestId("setup-command")).toContainText('bearer_token_env_var = "JADE_KEY"');
  await first.getByRole("radio", { name: "Claude Code" }).click();
  await expect(first.getByTestId("setup-command")).toContainText(`claude mcp add --transport http jade ${origin}/api/mcp`);
  await first.getByRole("button", { name: "Create a key for Claude Code" }).click();
  const form = page.getByRole("form", { name: "New agent key" });
  await expect(form.getByLabel("Name")).toHaveValue("Claude Code · ");
  await form.getByLabel("Name").fill("Claude · unsung repo");
  await form.getByRole("checkbox", { name: /Unsung/ }).check();
  await form.getByRole("button", { name: "Create key" }).click();

  const reveal = page.getByRole("region", { name: "Your new key" });
  const key = await reveal.getByTestId("agent-key").innerText();
  expect(key).toMatch(/^jade_live_[a-z2-7]{16}_[A-Za-z0-9_-]{43}$/);
  await expect(reveal).toContainText(`claude mcp add --transport http jade ${origin}/api/mcp --header "Authorization: Bearer ${key}"`);
  await expect(reveal).toContainText(`curl -X POST ${origin}/api/v1/tasks`);
  // Esc never throws the one-time key away, nor leaves Settings with it.
  await page.keyboard.press("Escape");
  await expect(reveal).toBeVisible();
  await expect(page).toHaveURL(/\/settings\/agents$/);
  await shoot(page, "agents-key-shown-once", closeAskOnPhone);
  await reveal.getByRole("button", { name: "I've copied it" }).click();
  await expect(reveal).toHaveCount(0);
  expect(await page.content()).not.toContain(key);

  // The agent calls the API with its key (no cookie): the task arrives live and the agent card updates.
  const agent = await request.newContext({ baseURL: origin });
  const uns = (await (await page.context().request.get("/api/v1/projects")).json()) as { projects: { id: string; key: string }[] };
  const res = await agent.post("/api/v1/tasks", {
    data: { projectId: uns.projects.find((p) => p.key === "UNS")!.id, title: "Hello from my agent" },
    headers: { authorization: `Bearer ${key}` },
  });
  expect(res.status()).toBe(201);
  const made = ((await res.json()) as { results: { ref: string }[] }).results[0]!;
  // Its first call flips "Waiting for the first call…" to connected, on this page, live.
  await expect(page.getByTestId("first-call")).toContainText("Claude · unsung repo is connected");
  const row = page.locator("tr").filter({ hasText: "Claude · unsung repo" });
  await expect(row).toContainText(`Working · Added ${made.ref}`);
  await expect(row).toContainText("Read and write");
  await page.goto("/p/UNS");
  await expect(page.getByTestId("task-row").filter({ hasText: "Hello from my agent" })).toBeVisible();
  // The sidebar's agent card (outside Settings, which has its own navigation) says who is working.
  const card = page.locator('[data-agent-card="working"]');
  await expect(card).toContainText("Claude · unsung repo");
  await expect(card).toContainText(`Added ${made.ref} Hello from my agent`);
  await expect(page.getByLabel("Navigation").getByRole("link", { name: /^Agents/ })).toContainText("1 working");
  await page.goto("/settings/agents");
  await shoot(page, "agents", closeAskOnPhone);

  // Revoke asks first (Esc cancels the question, and stays in Settings), then the key gets 401.
  await row.getByRole("button", { name: "Revoke Claude · unsung repo" }).click();
  await page.keyboard.press("Escape");
  await expect(row.getByRole("group", { name: /Revoke/ })).toHaveCount(0);
  await expect(page).toHaveURL(/\/settings\/agents$/);
  await row.getByRole("button", { name: "Revoke Claude · unsung repo" }).click();
  await row.getByRole("group", { name: /Revoke/ }).getByRole("button", { name: "Revoke" }).click();
  await expect(page.locator("tr").filter({ hasText: "Claude · unsung repo" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Show \d+ revoked/ })).toBeVisible();
  const after = await agent.get("/api/v1/tasks", { headers: { authorization: `Bearer ${key}` } });
  expect(after.status()).toBe(401);
  await agent.dispose();
});

test("Settings: removing the key clears provider and model; Ask Jade says it needs a key", async () => {
  await page.goto("/settings/ai");
  await page.getByRole("button", { name: "Remove" }).click();
  await page.getByRole("group", { name: "Remove the key" }).getByRole("button", { name: "Remove" }).click();
  await expect(page.getByTestId("ai-status")).toHaveText("Not set up");
  await expect(page.getByLabel("API key", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Model", { exact: true })).toHaveValue("claude-sonnet-5-5");
  const ai = (await (await page.context().request.get("/api/v1/ai")).json()) as Record<string, unknown>;
  expect(ai).toEqual({ provider: null, model: null, hasKey: false, baseUrl: null });
  await openAsk();
  await expect(ask(page).getByText("No AI key")).toBeVisible();
  await expect(ask(page).getByRole("button", { name: "Send" })).toBeDisabled();
});
