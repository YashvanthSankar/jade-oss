import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { bannedHits } from "../lib/site/banned";

// Task 29 on the self-hosted stack: the marketing site's routed pages. Every product page renders with its own title,
// description and share card and fictional data only; the Product menu works from the keyboard; pages link to each other
// with client-side navigation (no full reload); the demos respond; phones get the menu as a list. Screenshots of every
// page at 1440 and 390. Needs no account.
test.describe.configure({ mode: "serial" });

const SHOTS = path.resolve(__dirname, "../../../test-results/shots/task29");

const PAGES = [
  { path: "/product/claims", title: "Claims · Jade", h1: "Two agents grabbed the same task.", shot: "claims" },
  { path: "/product/memory", title: "Memory · Jade", h1: "It repeated a mistake you fixed last week.", shot: "memory" },
  { path: "/product/handoff", title: "Handoff · Jade", h1: "The session ran out. The work didn’t.", shot: "handoff" },
  { path: "/product/mission-control", title: "Mission control · Jade", h1: "Every agent. One screen. Your call.", shot: "mission-control" },
] as const;

/** Scrolls the whole page so every entrance has run, then back to the top. */
async function settle(p: Page) {
  await p.evaluate(async () => {
    for (let y = 0; y < document.documentElement.scrollHeight; y += 400) {
      scrollTo(0, y);
      await new Promise((r) => setTimeout(r, 40));
    }
    scrollTo(0, 0);
  });
  await p.waitForTimeout(1100);
}

test("every product page renders, with its own title, description and share card, and fictional data only", async ({ page, baseURL }) => {
  for (const pg of PAGES) {
    const res = await page.goto(pg.path);
    expect(res?.status(), pg.path).toBe(200);
    await expect(page).toHaveTitle(pg.title);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(pg.h1);
    expect((await page.locator('meta[name="description"]').getAttribute("content"))!.length).toBeGreaterThan(60);
    const og = await page.locator('meta[property="og:image"]').getAttribute("content");
    expect(new URL(og!).origin).toBe(new URL(baseURL!).origin);
    const img = await page.request.get(new URL(og!).pathname);
    expect(img.status(), `${pg.path} og image`).toBe(200);
    expect(img.headers()["content-type"]).toContain("image/png");
    expect(bannedHits(await res!.text()), `${pg.path} server HTML`).toEqual([]);
    await expect(page.getByRole("navigation", { name: "Footer" }).getByRole("link", { name: "Built by Yashvanth", exact: true })).toHaveAttribute("href", "https://yup.fyi");
    await expect(page.getByRole("heading", { level: 2, name: "Questions" })).toBeVisible();
  }
  // Light only, like the rest of the public site.
  await expect(page.locator("html")).not.toHaveAttribute("data-theme", "dark");
});

test("the Product menu works from the keyboard, and pages link with client-side navigation", async ({ page }) => {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  // A marker on window survives only client-side navigation.
  await page.evaluate(() => ((window as unknown as { __spa: number }).__spa = 1));
  const product = page.getByRole("banner").getByRole("button", { name: "Product" });
  await expect(product).toHaveAttribute("aria-expanded", "false");
  // Tab: the skip link, the wordmark, then Product, which opens on keyboard focus.
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(product).toBeFocused();
  await expect(product).toHaveAttribute("aria-expanded", "true");
  const panel = page.locator(".pm__panel");
  await expect(panel.getByRole("link")).toHaveCount(4);
  // Escape closes it and keeps focus on the button; ↓ opens it on the first page; the arrows move through them.
  await page.keyboard.press("Escape");
  await expect(product).toHaveAttribute("aria-expanded", "false");
  await expect(product).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(product).toHaveAttribute("aria-expanded", "true");
  await expect(panel.getByRole("link", { name: /^Claims/ })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(panel.getByRole("link", { name: /^Memory/ })).toBeFocused();
  await page.keyboard.press("End");
  await expect(panel.getByRole("link", { name: /^Mission control/ })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(panel.getByRole("link", { name: /^Claims/ })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, "menu-1440-open.png") });
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/product\/memory$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("It repeated a mistake you fixed last week.");
  await expect(product).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("banner").locator('.pm__item[aria-current="page"]')).toHaveCount(1);
  // Focus leaving the menu closes it.
  await product.focus();
  await page.keyboard.press("Enter");
  await expect(product).toHaveAttribute("aria-expanded", "true");
  await page.getByRole("banner").getByRole("link", { name: "Pricing" }).focus();
  await expect(product).toHaveAttribute("aria-expanded", "false");
  // Hover opens it, leaving closes it.
  await product.hover();
  await expect(product).toHaveAttribute("aria-expanded", "true");
  await page.mouse.move(700, 600);
  await expect(product).toHaveAttribute("aria-expanded", "false");

  // Next page link, footer, header and the home cards: all client-side.
  await page.getByRole("link", { name: "Next: Handoff" }).click();
  await expect(page).toHaveURL(/\/product\/handoff$/);
  await expect(page).toHaveTitle("Handoff · Jade");
  await page.getByRole("navigation", { name: "Footer" }).getByRole("link", { name: "Mission control", exact: true }).click();
  await expect(page).toHaveURL(/\/product\/mission-control$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Every agent. One screen. Your call.");
  await page.getByRole("banner").getByRole("link", { name: "Security" }).click();
  await expect(page).toHaveURL(/\/security$/);
  await page.getByRole("banner").getByRole("link", { name: "Jade home" }).click();
  await expect(page).toHaveURL(/\/$/);
  await page.locator('#product a.card[href="/product/claims"]').click();
  await expect(page).toHaveURL(/\/product\/claims$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Two agents grabbed the same task.");
  expect(await page.evaluate(() => (window as unknown as { __spa?: number }).__spa)).toBe(1);
  // Entrances run after client-side navigation too: nothing stays hidden once scrolled through.
  await settle(page);
  expect(await page.evaluate(() => [...document.querySelectorAll(".site [data-rise]")].filter((e) => getComputedStyle(e).opacity !== "1").length)).toBe(0);
});

test("the demos respond: the lease dial, the review pack and mission control", async ({ page }) => {
  await page.goto("/product/claims");
  await page.getByRole("button", { name: "Grab it with Cursor" }).click();
  await expect(page.locator(".dial__log")).toHaveText("Cursor · hub-web asked for ORB-142. Refused: it’s leased to Claude Code.");
  await page.getByRole("button", { name: "Crash Claude Code" }).click();
  await expect(page.locator(".dial__log")).toHaveText("Claude Code · orbit-app stopped responding at step 4 of 7.");
  await expect(page.locator(".dial__log")).toHaveText("Cursor · hub-web claimed it and started from the checkpoint.", { timeout: 20000 });
  await expect(page.locator(".dial__card .who")).toHaveText("Leased to Cursor · hub-web");
  await page.getByRole("button", { name: "Reset" }).click();
  await expect(page.locator(".dial__card .who")).toHaveText("Leased to Claude Code · orbit-app");

  await page.goto("/product/memory");
  const pack = page.getByRole("group", { name: "Needs review for orbit-app" });
  await pack.getByRole("button", { name: "Keep", exact: true }).click();
  await expect(pack).toContainText("Kept by Sam. In every orbit-app task from now on.");
  await pack.getByRole("button", { name: "Archive" }).click();
  await expect(pack).toContainText("Archived. The next agent won’t see it.");
  await expect(pack.locator(".pack__foot")).toHaveText("The next agent on orbit-app gets 4 rules, 2 gotchas and 4 facts.");

  await page.goto("/product/mission-control");
  await page.getByRole("button", { name: "Keep as redirect" }).click();
  await expect(page.getByText("Answer sent. Cursor carries on.")).toBeVisible();
  await page.getByRole("button", { name: "Undo run Claude Code · lumen-api" }).click();
  await expect(page.locator(".mc__log")).toHaveText("Undo run: every change Claude Code · lumen-api made in Jade during LUM-61 is reverted. Your code is never touched.");
  await page.getByRole("button", { name: "Pause Codex · orbit-app" }).click();
  await expect(page.getByRole("button", { name: "Resume Codex · orbit-app" })).toBeVisible();
  expect(bannedHits(await page.content())).toEqual([]);
});

test("phones: the header's links as one list", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  await page.goto("/product/handoff");
  const menu = page.getByRole("banner").getByRole("button", { name: "Menu" });
  await expect(page.getByRole("banner").getByRole("button", { name: "Product" })).toBeHidden();
  await menu.click();
  const list = page.getByRole("navigation", { name: "Menu" });
  for (const name of ["Claims", "Memory", "Handoff", "Mission control", "Pricing", "Docs", "Security", "Sign in"]) await expect(list.getByRole("link", { name, exact: true })).toBeVisible();
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, "menu-390-open.png") });
  await list.getByRole("link", { name: "Claims", exact: true }).click();
  await expect(page).toHaveURL(/\/product\/claims$/);
  await expect(list).toBeHidden();
  // No sideways scroll at 390 on any page.
  for (const p of ["/", ...PAGES.map((x) => x.path), "/pricing", "/security", "/status"]) {
    await page.goto(p);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), p).toBeLessThanOrEqual(390);
  }
  await ctx.close();
});

test("redesign (Task 9): the hero shows the Now screen and the lease drawing, no 3D board, no Funnel Display", async ({ page }) => {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  const hero = page.locator("section.hero");
  await expect(hero.locator("canvas")).toHaveCount(0);
  await expect(page.locator("canvas")).toHaveCount(0);
  // The product picture: the sample Now screen drawn from the app's own parts (state glyphs and live lease rings).
  const now = page.getByRole("img", { name: /^Jade Now screen/ });
  await expect(now).toBeVisible();
  await expect(now.locator("[data-state]").first()).toBeAttached();
  await expect(now.locator('[role="img"][aria-label^="Lease"]')).toHaveCount(4);
  // The lease-dial drawing, with words for it.
  const art = hero.getByRole("img", { name: /lease dial/ });
  await expect(art).toBeVisible();
  expect(await art.getAttribute("src")).toMatch(/\/art\/lease\.png$/);
  expect(await art.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0)).toBe(true);
  // Cal Sans for display headlines, Geist for the rest; Funnel Display is gone everywhere.
  for (const p of ["/", "/product/claims", "/pricing", "/docs", "/terms"]) {
    await page.goto(p);
    expect(await page.evaluate(() => [...document.querySelectorAll("*")].filter((e) => /funnel/i.test(getComputedStyle(e).fontFamily)).length), p).toBe(0);
    // The h1's first family is Cal Sans (not just the fallback after it), and that face really loaded.
    expect(await page.locator("h1").first().evaluate((e) => getComputedStyle(e).fontFamily.split(",")[0]!.trim().replace(/["']/g, "")), p).toBe("Cal Sans");
    expect(
      await page.evaluate(async () => {
        await document.fonts.load('400 66px "Cal Sans"');
        await document.fonts.ready;
        return [...document.fonts].some((f) => f.family.replace(/["']/g, "") === "Cal Sans" && f.status === "loaded");
      }),
      p,
    ).toBe(true);
  }
  // The legal pages still render, in the site's look.
  for (const [p, h] of [["/terms", "Terms of service"], ["/privacy", "Privacy policy"], ["/refunds", "Cancellation and refund policy"], ["/contact", "Contact us"], ["/shipping", "Delivery policy"]] as const) {
    expect((await page.goto(p))?.status(), p).toBe(200);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(h);
  }
});

test("screenshots: every page at 1440 and 390", async ({ browser }) => {
  fs.mkdirSync(SHOTS, { recursive: true });
  for (const [w, h] of [
    [1440, 900],
    [390, 844],
  ] as const) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h } });
    const page = await ctx.newPage();
    for (const [p, name] of [["/", "home"], ...PAGES.map((x) => [x.path, x.shot]), ["/pricing", "pricing-selfhost"], ["/security", "security"], ["/status", "status"]] as const) {
      await page.goto(p);
      await page.waitForLoadState("networkidle");
      await settle(page);
      await page.screenshot({ path: path.join(SHOTS, `${name}-${w}.png`), fullPage: true });
    }
    await ctx.close();
  }
});
