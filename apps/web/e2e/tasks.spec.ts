import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { daysFromNow, seedPrototype, type Seeded } from "./seed";

// Runs after shell.spec.ts on the same stack: the owner exists. One story, in order.
test.describe.configure({ mode: "serial" });

const SHOTS = path.resolve(__dirname, "../../../test-results/shots/task12");
const OWNER = { email: "sam@example.com", password: "correct horse battery" };
let seeded: Seeded;
let page: Page;

async function setTheme(p: Page, theme: "light" | "dark") {
  await p.evaluate((t) => {
    localStorage.setItem("jade-theme", t);
    if (t === "dark") document.documentElement.setAttribute("data-theme", "dark");
    else document.documentElement.removeAttribute("data-theme");
  }, theme);
}

/** Screenshots at 1440×900 and 390×844, light and dark. `before` runs at each size (e.g. reopen something). */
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

const row = (p: Page, title: string) => p.getByTestId("task-row").filter({ hasText: title });
const toast = (p: Page) => p.getByTestId("toast");

test.beforeAll(async ({ browser, baseURL }) => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const res = await ctx.request.post("/api/v1/auth/login", { data: OWNER, headers: { origin: baseURL! } });
  expect(res.status()).toBe(204);
  page = await ctx.newPage();
  // Start from the prototype's data only: clear what the shell story left behind.
  const { tasks } = (await (await ctx.request.get("/api/v1/tasks?includeDone=true")).json()) as { tasks: { id: string }[] };
  if (tasks.length) {
    const r = await ctx.request.post("/api/v1/ops", { data: { ops: tasks.map((t) => ({ op: "task.delete", id: t.id })) }, headers: { origin: baseURL! } });
    expect(r.ok()).toBeTruthy();
  }
  const { projects } = (await (await ctx.request.get("/api/v1/projects")).json()) as { projects: { id: string; key: string; archivedAt: string | null }[] };
  for (const p of projects.filter((x) => !["INB", "UNS", "PRM", "ME"].includes(x.key) && !x.archivedAt)) {
    await ctx.request.post(`/api/v1/projects/${p.id}/archive`, { headers: { origin: baseURL! } });
  }
  seeded = await seedPrototype(ctx.request, baseURL!);
});

test.afterAll(async () => {
  await page?.context().close();
});

test("Today groups the prototype's work by project, with live agent changes", async () => {
  await page.goto("/tasks");
  await expect(page.getByRole("heading", { name: "My tasks", level: 1 })).toBeVisible();
  await expect(row(page, "Upload the Android 16 build")).toBeVisible();

  // An agent's in-progress task says so from the data itself (Ruling 42).
  await expect(row(page, "Website redesign to the Linen brand")).toContainText("Claude is working");
  // The agent finishes two tasks and edits a third: the feed carries it live.
  for (const t of ["Linen app icon set", "Play store screenshots for Android 16"]) await seeded.agent("patch", `/tasks/${seeded.ids[t]}`, { status: "done" });
  await seeded.agent("patch", `/tasks/${seeded.ids["Upload the Android 16 build and new Play listing assets"]}`, { description: "Build 53 is uploading." });
  await expect(row(page, "Upload the Android 16 build")).toContainText("Claude is editing", { timeout: 3000 });
  await expect(page.getByText("Claude finished 2 today")).toBeVisible();

  const groups = page.locator("section").filter({ has: page.getByTestId("task-row") });
  await expect(groups.nth(0)).toContainText("Unsung");
  await expect(groups.nth(1)).toContainText("Prism");
  await expect(groups.nth(2)).toContainText("Personal");
  // Blocked first, then the late one.
  await expect(groups.nth(1).getByTestId("task-row").first()).toContainText("Register the OAuth sign-in client");
  await expect(row(page, "Send beta invite batch 3").locator("span").filter({ hasText: "Yesterday" })).toBeVisible();

  // Done today is collapsed until opened.
  const doneBar = page.getByRole("button", { name: /^Done today/ });
  await expect(doneBar).toHaveAttribute("aria-expanded", "false");
  await doneBar.click();
  await expect(row(page, "Linen app icon set")).toBeVisible();

  await shoot(page, "today");
  await page.screenshot({ path: path.join(SHOTS, "today-1440-light-fullpage.png"), fullPage: true });

  // The sidebar's user row: avatar, name and theme button on one line, even if the flex rule were lost.
  const me = page.getByRole("complementary", { name: "Navigation" }).getByRole("button", { name: /^. Sam$/ });
  const av = await me.locator(".av").boundingBox();
  const name = await me.getByText("Sam").boundingBox();
  expect(Math.abs(av!.y + av!.height / 2 - (name!.y + name!.height / 2))).toBeLessThan(3);
  await me.locator("..").screenshot({ path: path.join(SHOTS, "sidebar-user-row-1440.png") });
});

test("quick-add shows the chips and Enter adds the row within 100 ms", async () => {
  const input = page.getByLabel("Add a task");
  await input.fill("call the lawyer friday high #legal");
  const chips = page.locator("#quick-add-chips");
  await expect(chips.locator('[data-chip="project"]')).toHaveText("Inbox");
  await expect(chips.locator('[data-chip="due"]')).toHaveText(/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d+ \w{3}$/);
  await expect(chips.locator('[data-chip="due"]')).toContainText("Fri");
  await expect(chips.locator('[data-chip="priority"]')).toHaveText("High");
  await expect(chips.locator('[data-chip="label"]')).toHaveText("#legal");
  await page.screenshot({ path: path.join(SHOTS, "quickadd-chips-1440-light.png"), clip: { x: 240, y: 230, width: 824, height: 140 } });

  // Measure from the Enter keydown to the first frame that shows the new row.
  await page.evaluate(() => {
    const w = window as unknown as { __qa: { down?: number; shown?: number } };
    w.__qa = {};
    window.addEventListener("keydown", (e) => e.key === "Enter" && (w.__qa.down = performance.now()), { capture: true, once: true });
    const obs = new MutationObserver(() => {
      const hit = [...document.querySelectorAll('[data-testid="task-row"]')].some((r) => r.textContent?.includes("Call the lawyer"));
      if (hit) {
        obs.disconnect();
        requestAnimationFrame(() => (w.__qa.shown = performance.now()));
      }
    });
    obs.observe(document.body, { childList: true, subtree: true, characterData: true });
  });
  const created = page.waitForResponse((r) => r.url().endsWith("/api/v1/ops") && r.request().method() === "POST");
  await input.press("Enter");
  await expect(row(page, "Call the lawyer")).toBeVisible();
  const qa = await page.evaluate(() => (window as unknown as { __qa: { down: number; shown: number } }).__qa);
  const ms = qa.shown - qa.down;
  console.log(`quick-add: keypress → row painted in ${ms.toFixed(1)} ms`);
  fs.writeFileSync(path.join(SHOTS, "quickadd-latency.txt"), `${ms.toFixed(1)} ms\n`);
  expect(ms).toBeLessThan(100);
  await expect(input).toHaveValue("");
  await expect(toast(page)).toContainText(/Added INB-\d+ to Inbox · Fri \d+ \w{3}/);
  expect((await created).ok()).toBeTruthy();
  await expect(row(page, "Call the lawyer")).toContainText(/INB-\d+/);
  await expect(row(page, "Call the lawyer")).toContainText("legal");

  // An empty title asks for words and doesn't add.
  await input.fill("friday #legal");
  await expect(page.getByText("Add a few words for the title")).toBeVisible();
  await input.press("Enter");
  await expect(input).toHaveValue("friday #legal");
  await input.press("Escape");
  await expect(input).toHaveValue("");
});

test("ticking fills the circle, fades the row, toasts, and Undo brings it back", async () => {
  const r = row(page, "Reply to beta feedback emails");
  const ref = (await r.locator(".mono").first().textContent())!.trim();
  await r.getByRole("button", { name: `Complete ${ref}` }).click();
  await expect(r.getByRole("button", { name: `Complete ${ref}` })).toHaveAttribute("aria-pressed", "true");
  await expect(toast(page)).toContainText(new RegExp(`Completed ${ref} · \\d+ left today`));
  await page.waitForTimeout(700);
  await page.screenshot({ path: path.join(SHOTS, "tick-toast-1440-light.png") });
  // It left the open list (and sits in the expanded Done today group, as done).
  await expect(page.getByRole("button", { name: `Complete ${ref}` })).toHaveCount(0, { timeout: 2000 });
  await expect(page.getByRole("button", { name: `Reopen ${ref}` })).toBeVisible();
  await toast(page).getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("button", { name: `Complete ${ref}` })).toBeVisible();
  await expect(toast(page)).toContainText("Undone");
  // It stays undone on the server.
  await expect
    .poll(async () => ((await (await page.request.get(`/api/v1/tasks/${ref}`)).json()) as { task: { status: string } }).task.status)
    .toBe("todo");
});

test("the drawer edits every field it shows; title and due survive a reload", async () => {
  await page.goto("/tasks?view=upcoming");
  await page.getByRole("button", { name: "Get the Courier API key" }).click();
  const drawer = page.getByRole("dialog", { name: /^Task / });
  await expect(drawer).toBeVisible();
  await expect(page).toHaveURL(/[?&]task=UNS-\d+/);
  const ref = new URL(page.url()).searchParams.get("task")!;

  const title = drawer.getByLabel("Title", { exact: true });
  await title.fill("Get the Courier API key and test it");
  let saved = page.waitForResponse((r) => r.url().endsWith("/api/v1/ops") && r.ok());
  await title.press("Enter");
  await saved;
  await expect(row(page, "Get the Courier API key and test it")).toBeVisible();

  const due = daysFromNow(5);
  saved = page.waitForResponse((r) => r.url().endsWith("/api/v1/ops") && r.ok());
  await drawer.getByLabel("Due date", { exact: true }).fill(due);
  await saved;

  saved = page.waitForResponse((r) => r.url().endsWith("/api/v1/ops") && r.ok());
  await drawer.getByLabel("Priority", { exact: true }).selectOption("4");
  await saved;
  await drawer.getByLabel("Add a label", { exact: true }).fill("relay");
  saved = page.waitForResponse((r) => r.url().endsWith("/api/v1/ops") && r.ok());
  await drawer.getByLabel("Add a label", { exact: true }).press("Enter");
  await saved;
  await drawer.getByLabel("Estimate", { exact: true }).fill("1h 30m");
  saved = page.waitForResponse((r) => r.url().endsWith("/api/v1/ops") && r.ok());
  await drawer.getByLabel("Estimate", { exact: true }).press("Enter");
  await saved;
  await drawer.getByLabel("Description", { exact: true }).fill("Ask Relay support for a production key.");
  saved = page.waitForResponse((r) => r.url().endsWith("/api/v1/ops") && r.ok());
  await drawer.getByLabel("Add a link", { exact: true }).click(); // blurs the description, which saves it
  await saved;
  await drawer.getByLabel("Add a link", { exact: true }).fill("relay.link/docs");
  saved = page.waitForResponse((r) => r.url().endsWith("/api/v1/ops") && r.ok());
  await drawer.getByLabel("Add a link", { exact: true }).press("Enter");
  await saved;
  saved = page.waitForResponse((r) => r.url().endsWith("/api/v1/ops") && r.ok());
  await drawer.getByRole("button", { name: "Issue" }).click();
  await saved;
  await expect(drawer.getByLabel("Severity", { exact: true })).toBeVisible();
  await expect(drawer.getByLabel("Latest activity")).toContainText("You changed the", { timeout: 3000 });

  await page.reload();
  const again = page.getByRole("dialog", { name: `Task ${ref}` });
  await expect(again).toBeVisible(); // reopened from ?task=
  await expect(again.getByLabel("Title", { exact: true })).toHaveValue("Get the Courier API key and test it");
  await expect(again.getByLabel("Due date", { exact: true })).toHaveValue(due);
  await expect(again.getByLabel("Priority", { exact: true })).toHaveValue("4");
  await expect(again.getByLabel("Estimate", { exact: true })).toHaveValue("1h 30m");
  await expect(again.getByText("relay.link/docs")).toBeVisible();
  await expect(again.getByLabel("Description", { exact: true })).toHaveValue("Ask Relay support for a production key.");
  await expect(row(page, "Get the Courier API key and test it")).toBeVisible();

  await shoot(page, "drawer");
  await again.getByRole("button", { name: "Close task" }).click();
  await expect(again).toHaveCount(0);
  await expect(page).not.toHaveURL(/task=/);

  // Esc closes it too.
  await page.getByRole("button", { name: "Get PayGate live keys" }).click();
  await expect(page.getByRole("dialog", { name: /^Task / })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: /^Task / })).toHaveCount(0);
});

test("typing a due date with the keyboard saves once, on Enter, not per keystroke", async () => {
  await page.goto("/tasks?view=upcoming");
  await page.getByRole("button", { name: "Get PayGate live keys" }).click();
  const drawer = page.getByRole("dialog", { name: /^Task / });
  const ref = new URL(page.url()).searchParams.get("task")!;
  const before = ((await (await page.request.get(`/api/v1/tasks/${ref}/activity?limit=50`)).json()) as { activity: { fields: string[] }[] }).activity;
  const ops: string[] = [];
  const onReq = (r: import("@playwright/test").Request) => {
    if (r.url().endsWith("/api/v1/ops") && r.method() === "POST") ops.push(r.postData() ?? "");
  };
  page.on("request", onReq);
  const input = drawer.getByLabel("Due date", { exact: true });
  // Chrome orders the segments by the OS locale (dd/mm or mm/dd), so type a date that reads the same
  // both ways: 12 / 12 / 2027. The year passes 0002, 0020 and 0202 on the way.
  await input.click({ position: { x: 14, y: 15 } }); // the first segment
  await input.pressSequentially("12122027", { delay: 40 });
  await page.waitForTimeout(400);
  expect(ops).toEqual([]); // nothing saved while typing
  await input.press("Enter");
  await expect.poll(() => ops.length).toBe(1);
  expect(JSON.parse(ops[0]!).ops).toEqual([{ op: "task.update", id: expect.any(String), patch: { due: "2027-12-12" } }]);
  await page.getByRole("heading", { level: 1 }).click(); // blur: already saved, nothing more goes out
  await page.waitForTimeout(500);
  expect(ops).toHaveLength(1);
  page.off("request", onReq);
  const after = ((await (await page.request.get(`/api/v1/tasks/${ref}/activity?limit=50`)).json()) as { activity: { fields: string[] }[] }).activity;
  const dueRows = (xs: { fields: string[] }[]) => xs.filter((a) => a.fields.includes("due")).length;
  expect(dueRows(after) - dueRows(before)).toBe(1);
  await expect(drawer.getByLabel("Due date", { exact: true })).toHaveValue("2027-12-12");
  await page.keyboard.press("Escape");
});

test("moving a task to another project from the drawer can be undone, back to its exact ref", async () => {
  await page.goto("/tasks?view=upcoming");
  await page.getByRole("button", { name: "Ask the accountant about VAT on EU sales" }).click();
  const drawer = page.getByRole("dialog", { name: /^Task / });
  const ref = new URL(page.url()).searchParams.get("task")!;
  expect(ref).toMatch(/^UNS-\d+$/);
  const moved = page.waitForResponse((r) => r.url().endsWith("/api/v1/ops") && r.ok());
  await drawer.getByLabel("Project").selectOption({ label: "Prism" });
  await moved;
  await expect(toast(page)).toContainText(`Moved ${ref} to Prism`);
  await expect(drawer).toContainText(/PRM-\d+/);
  await toast(page).getByRole("button", { name: "Undo" }).click();
  await expect(toast(page)).toContainText("Undone");
  const id = seeded.ids["Ask the accountant about VAT on EU sales"]!;
  await expect.poll(async () => ((await (await page.request.get(`/api/v1/tasks/${id}`)).json()) as { task: { ref: string } }).task.ref).toBe(ref);
  await expect(drawer).toContainText(ref);

  // A status change from the drawer has Undo too.
  const st = page.waitForResponse((r) => r.url().endsWith("/api/v1/ops") && r.ok());
  await drawer.getByLabel("Status").selectOption("in_progress");
  await st;
  await expect(toast(page)).toContainText(`Moved ${ref} to In progress`);
  await toast(page).getByRole("button", { name: "Undo" }).click();
  await expect.poll(async () => ((await (await page.request.get(`/api/v1/tasks/${id}`)).json()) as { task: { status: string } }).task.status).toBe("todo");
  await page.keyboard.press("Escape");
});

test("an undo conflict offers Keep current / Restore", async ({ baseURL }) => {
  await page.goto("/tasks");
  const r = row(page, "Upload the Android 16 build");
  const ref = (await r.locator(".mono").first().textContent())!.trim();
  const done = page.waitForResponse((x) => x.url().endsWith("/api/v1/ops") && x.ok());
  await r.getByRole("button", { name: `Complete ${ref}` }).click();
  await done;
  // Someone else moves it on before Undo.
  const res = await page.request.patch(`/api/v1/tasks/${ref}`, { data: { status: "in_progress" }, headers: { origin: baseURL! } });
  expect(res.ok()).toBeTruthy();
  await toast(page).getByRole("button", { name: "Undo" }).click();
  await expect(toast(page)).toContainText("Someone changed this since.");
  await expect(toast(page).getByRole("button", { name: "Keep current" })).toBeVisible();
  await page.screenshot({ path: path.join(SHOTS, "undo-conflict-1440-light.png") });
  await toast(page).getByRole("button", { name: "Restore" }).click();
  await expect
    .poll(async () => ((await (await page.request.get(`/api/v1/tasks/${ref}`)).json()) as { task: { status: string } }).task.status)
    .toBe("todo");
  await expect(row(page, "Upload the Android 16 build")).toBeVisible();
});

test("Upcoming, Inbox and a project page render", async () => {
  await page.goto("/tasks?view=upcoming");
  await expect(page.getByRole("heading", { name: "My tasks", level: 1 })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "My tasks" }).getByRole("link", { name: /^Upcoming/ })).toHaveAttribute("aria-current", "page");
  const first = page.locator("section").first();
  await expect(first).toContainText(/(Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d+ \w{3}/);
  await expect(row(page, "Write questions for the trademark lawyer call")).toBeVisible();
  await shoot(page, "upcoming");

  await page.goto("/tasks?view=nodate");
  await expect(page.getByRole("navigation", { name: "My tasks" }).getByRole("link", { name: /^No date/ })).toHaveAttribute("aria-current", "page");
  await expect(row(page, "Compare Resend and Postmark")).toBeVisible();
  await expect(row(page, "Call the lawyer")).toBeVisible();

  await page.goto("/p/UNS");
  await expect(page.getByRole("heading", { name: "Unsung", level: 1 })).toBeVisible();
  await expect(page.getByText(/^UNS · \d+ open$/)).toBeVisible();
  await expect(row(page, "Get PayGate live keys")).toBeVisible();
  // Quick-add on a project page goes to that project.
  await page.getByLabel("Add a task").fill("ship the release notes");
  await expect(page.locator('#quick-add-chips [data-chip="project"]')).toHaveText("Unsung");
  await page.getByLabel("Add a task").press("Enter");
  await expect(row(page, "Ship the release notes")).toContainText(/UNS-\d+/);
  await shoot(page, "project");

  await page.goto("/p/NOPE");
  await expect(page.getByText("There is no project with the key NOPE")).toBeVisible();
});
