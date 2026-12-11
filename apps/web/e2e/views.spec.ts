import fs from "node:fs";
import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { seedPrototype, type Seeded } from "./seed";

// Task 13: the Board, ⌘K, New project and the keyboard. Runs after tasks.spec.ts (files run in name
// order) on the same stack; it reseeds the prototype's data first. One story, in order.
test.describe.configure({ mode: "serial" });

const SHOTS = path.resolve(__dirname, "../../../test-results/shots/task13");
const OWNER = { email: "sam@example.com", password: "correct horse battery" };
let seeded: Seeded;
let page: Page;
let origin: string;

async function setTheme(p: Page, theme: "light" | "dark") {
  await p.evaluate((t) => {
    localStorage.setItem("jade-theme", t);
    if (t === "dark") document.documentElement.setAttribute("data-theme", "dark");
    else document.documentElement.removeAttribute("data-theme");
  }, theme);
}

/** Screenshots at 1440×900 and 390×844, light and dark. `before` runs at each size (e.g. reopen ⌘K). */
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

const column = (p: Page, name: string) => p.getByTestId("board").getByRole("region", { name, exact: true });
const card = (scope: Page | Locator, title: string) => scope.getByTestId("board-card").filter({ hasText: title });
const toast = (p: Page) => p.getByTestId("toast");
const palette = (p: Page) => p.getByRole("dialog", { name: /Command menu|Go to a project/ });

/** Drags with the mouse in small steps (dnd-kit starts after 4 px). */
async function drag(p: Page, from: Locator, to: Locator) {
  const a = (await from.boundingBox())!;
  const b = (await to.boundingBox())!;
  await p.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await p.mouse.down();
  await p.mouse.move(a.x + a.width / 2 + 8, a.y + a.height / 2 + 4, { steps: 4 });
  await p.mouse.move(b.x + b.width / 2, b.y + 60, { steps: 12 });
  await p.waitForTimeout(80);
  await p.mouse.up();
}

/** The task as the API has it now. */
async function serverTask(id: string): Promise<{ status: string; sortOrder: number }> {
  const r = await page.context().request.get(`/api/v1/tasks/${id}`);
  return ((await r.json()) as { task: { status: string; sortOrder: number } }).task;
}

test.beforeAll(async ({ browser, baseURL }) => {
  origin = baseURL!;
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const res = await ctx.request.post("/api/v1/auth/login", { data: OWNER, headers: { origin } });
  expect(res.status()).toBe(204);
  page = await ctx.newPage();
  const { tasks } = (await (await ctx.request.get("/api/v1/tasks?includeDone=true")).json()) as { tasks: { id: string }[] };
  if (tasks.length) {
    const r = await ctx.request.post("/api/v1/ops", { data: { ops: tasks.map((t) => ({ op: "task.delete", id: t.id })) }, headers: { origin } });
    expect(r.ok()).toBeTruthy();
  }
  const { projects } = (await (await ctx.request.get("/api/v1/projects")).json()) as { projects: { id: string; key: string; archivedAt: string | null }[] };
  for (const p of projects.filter((x) => !["INB", "UNS", "PRM", "ME"].includes(x.key) && !x.archivedAt)) {
    await ctx.request.post(`/api/v1/projects/${p.id}/archive`, { headers: { origin } });
  }
  seeded = await seedPrototype(ctx.request, origin);
  // Two finished by the agent today, as in the prototype.
  for (const t of ["Linen app icon set", "Play store screenshots for Android 16"]) await seeded.agent("patch", `/tasks/${seeded.ids[t]}`, { status: "done" });
});

test.afterAll(async () => {
  await page?.context().close();
});

test("List / Board switches and is remembered per view", async () => {
  await page.goto("/tasks");
  await expect(page.getByTestId("task-row").first()).toBeVisible();
  await page.getByRole("button", { name: "Board", exact: true }).click();
  await expect(page.getByRole("button", { name: "Board", exact: true })).toHaveAttribute("aria-pressed", "true");
  for (const name of ["To do", "In progress", "Blocked", "Done"]) await expect(column(page, name)).toBeVisible();
  await expect(card(column(page, "To do"), "Upload the Android 16 build")).toBeVisible();
  await expect(card(column(page, "Done"), "Linen app icon set")).toBeVisible();
  // Upcoming is list-only; a project page has its own choice (List until switched).
  await page.goto("/tasks?view=upcoming");
  await expect(page.getByRole("button", { name: "Board", exact: true })).toHaveCount(0);
  await page.goto("/p/UNS");
  await expect(page.getByRole("button", { name: "List", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.goto("/tasks");
  await expect(page.getByTestId("board")).toBeVisible();
});

test("dragging a card to another column changes its status at once, persists, and Undo puts it back", async () => {
  const title = "Upload the Android 16 build";
  const id = seeded.ids["Upload the Android 16 build and new Play listing assets"]!;
  const ref = seeded.refs["Upload the Android 16 build and new Play listing assets"]!;
  await drag(page, card(page, title), column(page, "In progress"));
  // Optimistic: there before the server answers.
  await expect(card(column(page, "In progress"), title)).toBeVisible({ timeout: 300 });
  await expect(toast(page)).toContainText(`Moved ${ref} to In progress`);
  await expect.poll(async () => (await serverTask(id)).status).toBe("in_progress");
  await page.reload();
  await expect(card(column(page, "In progress"), title)).toBeVisible();

  // Again to Blocked, then Undo: back in In progress, here and on the server.
  await drag(page, card(page, title), column(page, "Blocked"));
  await expect(card(column(page, "Blocked"), title)).toBeVisible({ timeout: 300 });
  await expect.poll(async () => (await serverTask(id)).status).toBe("blocked");
  await toast(page).getByRole("button", { name: "Undo" }).click();
  await expect(card(column(page, "In progress"), title)).toBeVisible({ timeout: 300 });
  await expect(toast(page)).toContainText("Undone");
  await expect.poll(async () => (await serverTask(id)).status).toBe("in_progress");
  await page.reload();
  await expect(card(column(page, "In progress"), title)).toBeVisible();
});

test("a keyboard drag works: Space, arrows, Space", async () => {
  const title = "Reply to beta feedback emails";
  const id = seeded.ids[title]!;
  const c = card(column(page, "To do"), title);
  await c.focus();
  await page.keyboard.press("Space");
  await page.waitForTimeout(100);
  await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(150);
  await page.keyboard.press("Space");
  await expect(card(column(page, "In progress"), title)).toBeVisible({ timeout: 500 });
  await expect.poll(async () => (await serverTask(id)).status).toBe("in_progress");
  // Enter on a focused card opens it.
  await card(page, title).focus();
  await page.keyboard.press("Enter");
  const drawer = page.getByRole("dialog", { name: /^Task / });
  await expect(drawer).toBeVisible();
  // With focus in the drawer, ⌘K and C belong to it: no palette, quick-add untouched.
  await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'))).toBe(true);
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.press("c");
  await expect(palette(page)).toHaveCount(0);
  await expect(page.getByLabel("Add a task")).not.toBeFocused();
  // Esc during a keyboard drag cancels the drag only: the drawer stays open, the card stays put.
  const other = card(column(page, "In progress"), "Watch the App Store review");
  await other.focus();
  await page.keyboard.press("Space");
  await page.waitForTimeout(100);
  await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(100);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(150);
  await expect(drawer).toBeVisible();
  await expect(card(column(page, "In progress"), "Watch the App Store review")).toBeVisible();
  await expect(toast(page)).not.toContainText("Watch");
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
});

test("reordering within a column keeps the new order after a reload", async () => {
  const col = column(page, "In progress");
  const refs = () => col.getByTestId("board-card").evaluateAll((els) => els.map((e) => e.getAttribute("data-ref")));
  const before = await refs();
  expect(before.length).toBeGreaterThan(2);
  // The third card (all start at sortOrder 0, so this drop renumbers the column in one batch).
  const last = col.getByTestId("board-card").nth(2);
  const first = col.getByTestId("board-card").first();
  const a = (await last.boundingBox())!;
  const b = (await first.boundingBox())!;
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2 - 8, { steps: 4 });
  await page.mouse.move(b.x + b.width / 2, b.y + 4, { steps: 14 });
  await page.waitForTimeout(80);
  await page.mouse.up();
  await expect.poll(async () => (await refs())[0], { timeout: 300 }).toBe(before[2]);
  const after = await refs();
  await expect(toast(page)).toContainText("Reordered");
  await page.waitForTimeout(600);
  await page.reload();
  await expect(col.getByTestId("board-card").first()).toHaveAttribute("data-ref", after[0]!);
});

test("Board screenshots: Today and a project", async () => {
  await page.goto("/tasks");
  await expect(page.getByTestId("board")).toBeVisible();
  await shoot(page, "board-today");
  // A backlog task and a cancelled one: the "Backlog · 2" toggle adds the fifth column.
  const { projects } = (await (await page.context().request.get("/api/v1/projects")).json()) as { projects: { id: string; key: string }[] };
  const uns = projects.find((p) => p.key === "UNS")!.id;
  for (const [title, status] of [
    ["Someday: an offline mode", "backlog"],
    ["Old idea: a desktop app", "cancelled"],
  ]) {
    const r = await page.context().request.post("/api/v1/tasks", { data: { projectId: uns, title, status }, headers: { origin } });
    expect(r.ok()).toBeTruthy();
  }
  await page.goto("/p/UNS");
  await page.getByRole("button", { name: "Board", exact: true }).click();
  await expect(page.getByTestId("board")).toBeVisible();
  await expect(column(page, "Backlog")).toHaveCount(0);
  await shoot(page, "board-project");
  await page.getByRole("button", { name: /^Backlog/ }).click();
  await expect(card(column(page, "Backlog"), "Someday: an offline mode")).toBeVisible();
  await expect(card(column(page, "Backlog"), "Old idea: a desktop app")).toBeVisible();
  await shoot(page, "board-project-backlog");
  await page.getByRole("button", { name: "List", exact: true }).click();
});

test("⌘K opens, a typed ref + Enter opens the drawer, Esc closes", async () => {
  await page.goto("/tasks");
  await expect(page.getByTestId("board")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  await expect(palette(page)).toBeVisible();
  for (const g of ["Actions", "Go to"]) await expect(palette(page).getByText(g, { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(palette(page)).toHaveCount(0);

  const ref = seeded.refs["Get the Courier API key"]!;
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type(ref.toLowerCase());
  await expect(palette(page).getByRole("option", { selected: true })).toContainText("Get the Courier API key");
  await page.keyboard.press("Enter");
  await expect(palette(page)).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: `Task ${ref}` })).toBeVisible();
  await page.getByRole("dialog", { name: `Task ${ref}` }).getByRole("button", { name: "Close task" }).first().click();

  // Title search is fuzzy; the sidebar button opens it too.
  await page.getByRole("button", { name: /Search or ask/ }).first().click();
  await page.keyboard.type("paygate");
  await expect(palette(page).getByRole("group", { name: "Tasks" })).toContainText("Get PayGate live keys");
  await expect(palette(page).getByRole("group", { name: "Ask Jade" })).toContainText("Ask “paygate”");
});

test("⌘K screenshots: open with a search", async () => {
  await page.keyboard.press("Escape");
  await shoot(page, "cmdk-search", async () => {
    await page.keyboard.press("Escape");
    await page.keyboard.press("ControlOrMeta+k");
    await expect(palette(page)).toBeVisible();
    await page.keyboard.type("get");
    await expect(palette(page).getByRole("group", { name: "Tasks" })).toBeVisible();
  });
  await page.keyboard.press("Escape");
});

test("⌘K Ask prefills the Ask Jade composer", async () => {
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("plan my week");
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Message Jade")).toHaveValue("plan my week");
  await expect(page.getByLabel("Message Jade")).toBeFocused();
  await page.getByLabel("Message Jade").fill("");
  await page.keyboard.press("Escape");
});

test("⌘K: a leading ? or Tab switches to Ask, with what was typed as the draft", async () => {
  const sheet = page.getByTestId("ask-sheet");
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("?plan my day");
  const pal = page.getByRole("dialog", { name: "Command menu" });
  await expect(pal.getByRole("group", { name: "Ask Jade" })).toContainText("Ask Jade: “plan my day”");
  await expect(pal.getByRole("group", { name: "Go to" })).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(pal).toHaveCount(0);
  await expect(sheet.getByLabel("Message Jade")).toHaveValue("plan my day");
  await expect(sheet.getByLabel("Message Jade")).toBeFocused();
  await sheet.getByLabel("Message Jade").fill("");
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();

  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("what is late");
  await page.keyboard.press("Tab");
  await expect(pal).toHaveCount(0);
  await expect(sheet.getByLabel("Message Jade")).toHaveValue("what is late");
  await sheet.getByLabel("Message Jade").fill("");
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
});

test("⌘K New project creates a project that shows in the sidebar", async () => {
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("new project");
  await page.keyboard.press("Enter");
  const dlg = page.getByRole("dialog", { name: "New project" });
  await expect(dlg).toBeVisible();
  await expect(dlg.getByRole("button", { name: "Create project" })).toBeDisabled();
  await dlg.getByLabel("Name").fill("Jade Web");
  await expect(dlg.getByLabel("Key")).toHaveValue("JW");
  // A taken key is caught before sending.
  await dlg.getByLabel("Key").fill("uns");
  await expect(dlg).toContainText("UNS is already used.");
  await expect(dlg.getByRole("button", { name: "Create project" })).toBeDisabled();
  await dlg.getByLabel("Key").fill("WEB");
  await dlg.getByRole("radio", { name: "Steel" }).click();
  // Tab and Shift-Tab stay inside the dialog; ⌘K does not open the palette over it.
  for (let i = 0; i < 12; i++) await page.keyboard.press("Tab");
  expect(await page.evaluate(() => !!document.activeElement?.closest('[aria-labelledby="np-title"]'))).toBe(true);
  for (let i = 0; i < 12; i++) await page.keyboard.press("Shift+Tab");
  expect(await page.evaluate(() => !!document.activeElement?.closest('[aria-labelledby="np-title"]'))).toBe(true);
  await page.keyboard.press("ControlOrMeta+k");
  await expect(palette(page)).toHaveCount(0);
  await shoot(page, "new-project");
  await dlg.getByRole("button", { name: "Create project" }).click();
  await expect(dlg).toHaveCount(0);
  const nav = page.locator('aside[aria-label="Navigation"]');
  await expect(nav.getByRole("link", { name: /Jade Web/ })).toBeVisible();
  await expect(page).toHaveURL(/\/p\/WEB$/);
  await expect(page.getByRole("heading", { name: "Jade Web", level: 1 })).toBeVisible();
  await page.reload();
  await expect(nav.getByRole("link", { name: /Jade Web/ })).toBeVisible();
});

test("keyboard: G then N / I / A / T / S / P, C focuses quick-add, nothing fires while typing", async () => {
  await page.goto("/now");
  await expect(page.getByRole("heading", { name: "Now", level: 1 })).toBeVisible();
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  for (const [key, url] of [
    ["i", /\/inbox$/],
    ["a", /\/agents$/],
    ["t", /\/tasks$/],
    ["s", /\/settings\/account$/],
    ["n", /\/now$/],
  ] as const) {
    await page.keyboard.press("g");
    await page.keyboard.press(key);
    await expect(page).toHaveURL(url);
  }
  // G U went to Upcoming; Upcoming is a tab of My tasks now, so G U does nothing.
  await page.keyboard.press("g");
  await page.keyboard.press("u");
  await page.waitForTimeout(200);
  await expect(page).toHaveURL(/\/now$/);
  await page.keyboard.press("g");
  await page.keyboard.press("p");
  await expect(page.getByRole("dialog", { name: "Go to a project" })).toBeVisible();
  await page.keyboard.type("prom");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/p\/PRM$/);

  await page.keyboard.press("c");
  const qa = page.getByLabel("Add a task");
  await expect(qa).toBeFocused();
  // Typing in an input: g u, c and ⌘-less letters stay in the input.
  await page.keyboard.type("gu c gt");
  await expect(qa).toHaveValue("gu c gt");
  await expect(page).toHaveURL(/\/p\/PRM$/);
  await page.keyboard.press("Escape");
  await expect(qa).toHaveValue("");
});

test("a project is archived from its ⋯ menu (with a confirm), sits in the Trash, and comes back by Restore or Undo", async () => {
  const nav = page.getByLabel("Navigation");
  const r = await page.context().request.post("/api/v1/projects", { data: { key: "ARC", name: "Archive me", color: "#2f5f8a" }, headers: { origin } });
  expect(r.status()).toBe(201);
  await page.goto("/p/ARC");
  await expect(nav.getByRole("link", { name: /^Archive me/ })).toBeVisible();

  // ⋯ → Archive project… → the confirm says what happens; Archive (danger) does it.
  await page.getByRole("button", { name: "More for Archive me" }).click();
  await page.getByRole("menuitem", { name: "Archive project…" }).click();
  const confirm = page.getByRole("alertdialog", { name: "Archive Archive me?" });
  await expect(confirm).toContainText("It moves to Trash with its tasks. You can restore it from Trash.");
  await expect(confirm.getByRole("button", { name: "Archive" })).toBeFocused();
  await confirm.getByRole("button", { name: "Archive" }).click();
  await expect(page).toHaveURL(/\/now$/);
  await expect(nav.getByRole("link", { name: /^Archive me/ })).toHaveCount(0);
  await expect(page.getByTestId("toast")).toContainText("Archived Archive me.");

  // In the Trash; Restore puts it back in the sidebar.
  await page.goto("/trash");
  const row = page.locator('[data-testid="trash-project"][data-key="ARC"]');
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: /Restore/ }).click();
  await expect(nav.getByRole("link", { name: /^Archive me/ })).toBeVisible();
  await expect(page.locator('[data-testid="trash-project"][data-key="ARC"]')).toHaveCount(0);

  // Again, then the toast's Undo brings it back too.
  await page.goto("/p/ARC");
  await page.getByRole("button", { name: "More for Archive me" }).click();
  await page.getByRole("menuitem", { name: "Archive project…" }).click();
  await page.getByRole("alertdialog", { name: "Archive Archive me?" }).getByRole("button", { name: "Archive" }).click();
  await expect(nav.getByRole("link", { name: /^Archive me/ })).toHaveCount(0);
  await page.getByTestId("toast").getByRole("button", { name: "Undo" }).click();
  await expect(nav.getByRole("link", { name: /^Archive me/ })).toBeVisible();

  // Esc on the confirm cancels it, and nothing is archived.
  await page.goto("/p/ARC");
  await page.getByRole("button", { name: "More for Archive me" }).click();
  await page.getByRole("menuitem", { name: "Archive project…" }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(nav.getByRole("link", { name: /^Archive me/ })).toBeVisible();
  // Leave it archived, so later specs' project lists don't change.
  const id = ((await (await page.context().request.get("/api/v1/projects")).json()) as { projects: { id: string; key: string }[] }).projects.find((p) => p.key === "ARC")!.id;
  await page.context().request.post(`/api/v1/projects/${id}/archive`, { headers: { origin } });
});
