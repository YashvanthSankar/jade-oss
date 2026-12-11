import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

// One story, in order, against a fresh database (playwright.config.ts starts the stack with FRESH_DB=1).
test.describe.configure({ mode: "serial" });

const SHOTS = path.resolve(__dirname, "../../../test-results/shots/task11");
const OWNER = { name: "Sam", email: "sam@example.com", password: "correct horse battery" };

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const daysFromNow = (n: number) => iso(new Date(Date.now() + n * 864e5));

async function setTheme(page: Page, theme: "light" | "dark") {
  await page.evaluate((t) => {
    localStorage.setItem("jade-theme", t);
    if (t === "dark") document.documentElement.setAttribute("data-theme", "dark");
    else document.documentElement.removeAttribute("data-theme");
  }, theme);
}

/** Screenshots at desktop and phone size, light and dark. Leaves the page at 1440×900, light. */
async function shoot(page: Page, name: string, extra?: (page: Page, theme: string) => Promise<void>) {
  fs.mkdirSync(SHOTS, { recursive: true });
  for (const [w, h] of [
    [1440, 900],
    [390, 844],
  ] as const) {
    await page.setViewportSize({ width: w, height: h });
    for (const theme of ["light", "dark"] as const) {
      await setTheme(page, theme);
      await page.waitForTimeout(120);
      await page.screenshot({ path: path.join(SHOTS, `${name}-${w}-${theme}.png`) });
      if (extra && w === 390) await extra(page, theme);
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await setTheme(page, "light");
}

const sidebar = (page: Page) => page.getByRole("complementary", { name: "Navigation" });
const navLink = (page: Page, name: string) => sidebar(page).getByRole("link", { name: new RegExp(`^${name}`) });

async function api(page: Page, method: "post" | "patch", url: string, data: unknown) {
  const origin = new URL(page.url()).origin;
  const res = await page.request[method](`/api/v1${url}`, { data, headers: { origin } });
  expect(res.ok(), `${method} ${url} → ${res.status()}`).toBeTruthy();
  return res.json();
}

test("setup, live sidebar, logout and login", async ({ page }) => {
  // 1. "/" is the public landing page (Ruling 48); on a fresh database, Sign in leads on to first-run setup.
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: /Your agents never start from zero/ })).toBeVisible();
  await page.getByRole("link", { name: "Sign in" }).first().click();
  await expect(page).toHaveURL(/\/setup$/);
  await expect(page.getByRole("heading", { name: "Set up Jade" })).toBeVisible();
  await shoot(page, "setup");

  // Client-side check before the API sees a short password.
  await page.getByLabel("Your name").fill(OWNER.name);
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill("short");
  await page.getByRole("button", { name: "Create workspace" }).click();
  await expect(page.getByText("Use at least 12 characters.")).toBeVisible();

  // 2. Complete setup and land on Now with the Inbox in the sidebar.
  await page.getByLabel("Password").fill(OWNER.password);
  await page.getByRole("button", { name: "Create workspace" }).click();
  await expect(page).toHaveURL(/\/now$/);
  await expect(page.getByRole("heading", { name: "Now", level: 1 })).toBeVisible();
  for (const name of ["Now", "Inbox", "Agents", "My tasks", "Trash", "Settings"]) await expect(navLink(page, name)).toBeVisible();
  await expect(navLink(page, "Inbox")).toBeVisible();
  await expect(sidebar(page).getByText("Sam's workspace")).toBeVisible();
  await expect(sidebar(page).getByText("No agents connected")).toBeVisible();

  // 3–4. A project created through the API (with this page's cookie) shows up within 3 s by polling.
  await api(page, "post", "/projects", { key: "UNS", name: "Unsung", color: "#b45309" });
  await expect(navLink(page, "Unsung")).toBeVisible({ timeout: 3000 });

  // Tasks flow in the same way, and the counts follow the Today rule.
  await api(page, "post", "/projects", { key: "PRM", name: "Prism", color: "#0f766e" });
  await api(page, "post", "/tasks", { projectKey: "UNS", title: "Upload the Android 16 build", due: daysFromNow(0), priority: 3 });
  await api(page, "post", "/tasks", { projectKey: "UNS", title: "Get PayGate live keys", due: daysFromNow(3) });
  await api(page, "post", "/tasks", { projectKey: "UNS", title: "Website redesign to the Linen brand", status: "in_progress" });
  await api(page, "post", "/tasks", { projectKey: "PRM", title: "Send beta invite batch 3", due: daysFromNow(-1) });
  const inb = await api(page, "post", "/tasks", { projectKey: "INB", title: "Compare Resend and Postmark" });
  await expect(navLink(page, "Unsung")).toHaveText(/Unsung\s*3$/, { timeout: 3000 });
  await expect(navLink(page, "Prism")).toHaveText(/Prism\s*1$/);
  await expect(navLink(page, "My tasks")).toHaveText(/My tasks\s*3$/); // due today + in progress + late
  await expect(page.getByText("PRM-1 is late")).toBeVisible();
  // My tasks: Today · Upcoming · No date (the old task Inbox), each with its count.
  await navLink(page, "My tasks").click();
  await expect(page).toHaveURL(/\/tasks$/);
  const tabs = page.getByRole("navigation", { name: "My tasks" });
  await expect(tabs.getByRole("link", { name: /^Today/ })).toHaveText(/Today\s*3$/);
  await expect(tabs.getByRole("link", { name: /^Upcoming/ })).toHaveText(/Upcoming\s*1$/);
  await expect(tabs.getByRole("link", { name: /^No date/ })).toHaveText(/No date\s*1$/);

  // Completing a task elsewhere lowers the counts.
  const inbId = inb.results[0].id as string;
  await api(page, "patch", `/tasks/${inbId}`, { status: "done" });
  await expect(tabs.getByRole("link", { name: /^No date/ })).toHaveText(/^No date$/, { timeout: 3000 });
  await tabs.getByRole("link", { name: /^No date/ }).click();
  await expect(page).toHaveURL(/\/tasks\?view=nodate$/);
  await expect(tabs.getByRole("link", { name: /^No date/ })).toHaveAttribute("aria-current", "page");
  await page.goto("/now");

  await shoot(page, "now", async (p, theme) => {
    // The phone: a floating tab bar, and the sidebar as a sheet from the top bar.
    const tabs = p.getByRole("navigation", { name: "Tabs" });
    for (const name of ["Now", "Inbox", "Agents", "Tasks"]) await expect(tabs.getByRole("link", { name })).toBeVisible();
    await expect(sidebar(p)).toBeHidden();
    await p.getByRole("button", { name: "Open navigation" }).click();
    await expect(sidebar(p)).toBeVisible();
    await p.screenshot({ path: path.join(SHOTS, `today-390-${theme}-nav.png`) });
    await p.getByRole("button", { name: "Close navigation" }).click();
    await p.getByRole("navigation", { name: "Tabs" }).getByRole("button", { name: "Ask Jade" }).click();
    await p.screenshot({ path: path.join(SHOTS, `today-390-${theme}-ask.png`) });
    await p.getByRole("button", { name: "Close Ask Jade" }).click();
  });

  // The theme toggle persists across a reload.
  await page.getByRole("button", { name: "Switch to dark theme" }).click();
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.getByRole("button", { name: "Switch to light theme" }).click();
  await expect.poll(() => page.evaluate(() => document.documentElement.getAttribute("data-theme"))).toBeNull();

  // The user menu, for the record.
  await sidebar(page).getByRole("button", { name: new RegExp(`^. ${OWNER.name}$`) }).click();
  await expect(page.getByRole("menuitem", { name: "Log out" })).toBeVisible();
  await page.waitForTimeout(250); // let the menu finish rising
  await page.screenshot({ path: path.join(SHOTS, "today-1440-light-usermenu.png") });

  // 5. Log out, get redirected, and stay out.
  await page.getByRole("menuitem", { name: "Log out" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.goto("/today");
  await expect(page).toHaveURL(/\/login$/);
  await shoot(page, "login");

  // 6. A wrong password says so.
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill("not the password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("main").getByRole("alert")).toHaveText("That email and password don't match.");
  await page.screenshot({ path: path.join(SHOTS, "login-1440-light-wrong.png") });

  // ...and the right one signs back in.
  await page.getByLabel("Password").fill(OWNER.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/now$/);
  await expect(navLink(page, "Unsung")).toBeVisible();

  // Old links (bookmarks, agent docs) land on the new screens with their query kept: the drawer opens on Now.
  const ref = (await api(page, "post", "/tasks", { projectKey: "UNS", title: "Follow an old link" })).results[0].ref as string;
  await page.goto(`/today?task=${ref}`);
  await expect(page).toHaveURL(new RegExp(`/now\\?task=${ref}$`));
  await expect(page.getByTestId("drawer")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("drawer")).toHaveCount(0);
  for (const [from, to] of [
    ["/upcoming", /\/tasks\?view=upcoming$/],
    ["/mission", /\/now$/],
    ["/review", /\/inbox$/],
    ["/settings", /\/settings\/account$/],
  ] as const) {
    await page.goto(from);
    await expect(page).toHaveURL(to);
  }
  await page.goto("/settings/nope");
  await expect(page.getByText(/could not be found|404/i).first()).toBeVisible();

  // Setup can't run twice.
  await page.goto("/setup");
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Setup is already done.");
});

test("a change in one window shows up in another within 1 s, pushed over the WebSocket", async ({ browser, baseURL }) => {
  const windows = [];
  for (let i = 0; i < 2; i++) {
    const ctx = await browser.newContext();
    const res = await ctx.request.post("/api/v1/auth/login", { data: { email: OWNER.email, password: OWNER.password }, headers: { origin: baseURL! } });
    expect(res.status()).toBe(204);
    const page = await ctx.newPage();
    const polls: string[] = [];
    page.on("request", (r) => {
      if (r.url().includes("/api/v1/changes")) polls.push(r.url());
    });
    const socket = page.waitForEvent("websocket", (ws) => ws.url().endsWith("/ws"));
    await page.goto("/now");
    const ws = await socket;
    await ws.waitForEvent("framereceived"); // the hello answer: this window is live
    await expect(navLink(page, "Unsung")).toBeVisible();
    windows.push({ ctx, page, polls, ws });
  }
  const [a, b] = windows as [(typeof windows)[number], (typeof windows)[number]];

  // A change made in window A (with A's session) appears in window B well inside one 2 s poll.
  await api(a.page, "post", "/projects", { key: "LIV", name: "Live push", color: "#334155" });
  await expect(navLink(b.page, "Live push")).toBeVisible({ timeout: 1000 });
  await expect(navLink(a.page, "Live push")).toBeVisible({ timeout: 1000 });
  await api(a.page, "post", "/tasks", { projectKey: "LIV", title: "Pushed, not polled", status: "in_progress" });
  await expect(navLink(b.page, "Live push")).toHaveText(/Live push\s*1$/, { timeout: 1000 });

  // Nothing polled: every change arrived over the socket.
  expect(a.polls).toEqual([]);
  expect(b.polls).toEqual([]);
  expect(a.ws.isClosed()).toBe(false);
  expect(b.ws.isClosed()).toBe(false);
  for (const w of windows) await w.ctx.close();
});
