import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { bannedHits } from "../lib/site/banned";

// Task 19 (Rulings 48, 49), redone for Task 29: the public home page at "/". Signed out it renders (static, fictional
// data only, OG images on the site's origin, light only); signed in, "/" goes to Today; a stale cookie is cleared on the
// way to /login. Request access posts to /v1/waitlist and the owner sees it in Settings → Requests. Reduced motion shows
// every section at rest. Runs on the stack the earlier specs set up.
test.describe.configure({ mode: "serial" });

const SHOTS = path.resolve(__dirname, "../../../test-results/shots/task29");
const OWNER = { email: "sam@example.com", password: "correct horse battery" };
const H1 = "Your agents never start from zero.";

async function signIn(page: Page) {
  await page.goto("/login");
  await page.waitForLoadState("networkidle");
  await page.getByLabel("Email").fill(OWNER.email);
  await page.getByLabel("Password").fill(OWNER.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/now$/);
}

test("signed out: the home page renders with fictional data only", async ({ page, baseURL }) => {
  const res = await page.goto("/");
  expect(res?.status()).toBe(200);
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(H1);
  await expect(page).toHaveTitle("Jade · Mission control for your coding agents");
  await expect(page.locator('meta[name="description"]')).toHaveAttribute(
    "content",
    // Task 36: from the site's one list of titles and descriptions (fits a search result).
    "One queue for every coding agent across your repos: claims with leases, project memory people approve, checkpoints to resume from, one screen to supervise.",
  );
  await expect(page.locator(".hero .lede")).toHaveText(
    "Jade keeps the tasks, memory and checkpoints for every repo. Claude Code, Codex and Cursor claim work, report each step, and ask you when they’re stuck.",
  );
  // The install command names this server, not a placeholder.
  expect(await page.getByRole("button", { name: "Copy the install command" }).getAttribute("data-copy")).toContain(`--transport http jade ${new URL(baseURL!).origin}/mcp `);
  // Task 29: the footer's links, and the studio credit (the one place the founder's first name appears).
  const foot = page.getByRole("navigation", { name: "Footer" });
  for (const [name, href] of [
    ["Claims", "/product/claims"],
    ["Memory", "/product/memory"],
    ["Handoff", "/product/handoff"],
    ["Mission control", "/product/mission-control"],
    ["Pricing", "/pricing"],
    ["Docs", "/docs"],
    ["Security", "/security"],
    ["Status", "/status"],
    ["Changelog", "/docs/changelog"],
    ["llms.txt", "/llms.txt"],
    ["Built by Yashvanth", "https://yup.fyi"],
  ] as const)
    await expect(foot.getByRole("link", { name, exact: true })).toHaveAttribute("href", href);
  for (const name of ["Every run starts where the last one stopped.", "Agents forget. Jade doesn’t.", "Two minutes. One line.", /Your agents, supervised/]) await expect(page.getByRole("heading", { level: 2, name })).toBeVisible();
  // The four product cards link to their pages; a self-hosted server sells nothing, so no prices here.
  for (const href of ["/product/claims", "/product/memory", "/product/handoff", "/product/mission-control"]) await expect(page.locator(`#product a.card[href="${href}"]`)).toBeVisible();
  await expect(page.getByTestId("pricing")).toHaveCount(0);
  // No real data (lib/site/banned.ts, case-insensitive): in the server HTML, and in the live DOM once the lease rings
  // have started (they become the real LeaseRing after mount).
  expect(bannedHits(await res!.text()), "server HTML").toEqual([]);
  // Dev work only in the demos (Task 28): no personal errands.
  const PERSONAL = /car service|renew the domain|parking permit|own life/i;
  expect(await res!.text()).not.toMatch(PERSONAL);
  // The product picture is the Now screen with sample data, not a 3D board (redesign Task 9).
  await expect(page.locator("canvas")).toHaveCount(0);
  await expect(page.getByRole("img", { name: /^Jade Now screen/ })).toBeVisible();
  await page.waitForTimeout(3000);
  expect(bannedHits(await page.content()), "hero DOM").toEqual([]);
  await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
  await page.waitForTimeout(1200);
  expect(bannedHits(await page.content()), "whole page").toEqual([]);
  expect(await page.content()).not.toMatch(PERSONAL);
  await page.evaluate(() => scrollTo(0, 0));
  // The OG and Twitter images use the site's origin (metadataBase from SITE_ORIGIN), and are served.
  const ogUrl = await page.locator('meta[property="og:image"]').getAttribute("content");
  expect(new URL(ogUrl!).origin).toBe(new URL(baseURL!).origin);
  expect(new URL((await page.locator('meta[name="twitter:image"]').getAttribute("content"))!).origin).toBe(new URL(baseURL!).origin);
  const og = await page.request.get(new URL(ogUrl!).pathname + new URL(ogUrl!).search);
  expect(og.status()).toBe(200);
  expect(og.headers()["content-type"]).toContain("image/png");

  fs.mkdirSync(SHOTS, { recursive: true });
  await page.waitForTimeout(3000);
  await page.screenshot({ path: path.join(SHOTS, "home-1440-hero.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await page.waitForTimeout(6000);
  await page.screenshot({ path: path.join(SHOTS, "home-390-hero.png") });
});

test("reduced motion: nothing is hidden or moving", async ({ browser }) => {
  const ctx = await browser.newContext({ reducedMotion: "reduce", viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.goto("/");
  await expect(page.getByRole("img", { name: /^Jade Now screen/ })).toBeVisible();
  // Headline, lede and every section are at rest: no entrance holds anything back (some small print is designed at
  // .7–.8 opacity, so "hidden" means fully transparent or still moved).
  const held = () =>
    page.evaluate(
      () => [...document.querySelectorAll(".site [data-rise], .site [data-load], .site [data-line]")].filter((e) => getComputedStyle(e).opacity === "0" || getComputedStyle(e).transform !== "none").length,
    );
  expect(await held()).toBe(0);
  await page.waitForTimeout(500);
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, "home-1440-reduced.png") });
  // The product pages too.
  await page.goto("/product/claims");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Two agents grabbed the same task.");
  expect(await held()).toBe(0);
  await ctx.close();
});

test("request access: the inline form posts and the owner sees it in Settings → Requests", async ({ page }) => {
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  await page.locator(".hero").getByRole("button", { name: "Request access" }).click();
  const form = page.locator(".hero").getByRole("form", { name: "Request access" });
  await expect(form.getByLabel("Email")).toBeFocused();
  await form.getByRole("button", { name: "Send" }).click();
  await expect(form.getByRole("alert")).toHaveText("Enter an email address we can write to.");
  await form.getByLabel("Email").fill("sam@orbit.example");
  await form.getByLabel("Note (optional)").fill("Three repos and two agents.");
  await page.screenshot({ path: path.join(SHOTS, "home-1440-request-form.png") });
  await form.getByRole("button", { name: "Send" }).click();
  await expect(page.locator(".hero .ra-done")).toHaveText("Thanks. We’ll write to you when there’s a place for you.");

  // The header's Request access opens the form in the footer.
  await page.getByRole("banner").getByRole("link", { name: "Request access" }).click();
  await expect(page.locator("#request").getByLabel("Email")).toBeVisible();

  await signIn(page);
  await page.goto("/settings/requests"); // Settings is one topic per page since the redesign (Task 7)
  const requests = page.getByRole("region", { name: "Requests" }).or(page.locator('section[aria-labelledby="requests-h"]'));
  await expect(requests.getByRole("table", { name: "Access requests" })).toBeVisible();
  const row = requests.getByRole("row", { name: /sam@orbit\.example/ });
  await expect(row).toContainText("Three repos and two agents.");
  await row.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(SHOTS, "settings-1440-requests.png") });
  await row.getByRole("button", { name: "Delete the request from sam@orbit.example" }).click();
  await expect(requests.getByText("No requests yet.")).toBeVisible();
});

test("signed in: / goes to Now", async ({ page }) => {
  await signIn(page);
  await page.goto("/");
  await expect(page).toHaveURL(/\/now$/);
  await expect(page.getByRole("heading", { name: "Now", level: 1 })).toBeVisible();
});

test("light only: the app's dark theme never reaches the home page, and stays in the app", async ({ browser }) => {
  const ctx = await browser.newContext({ colorScheme: "dark", viewport: { width: 1440, height: 900 } });
  await ctx.addInitScript(() => localStorage.setItem("jade-theme", "dark"));
  const page = await ctx.newPage();
  await page.goto("/");
  await expect(page.locator("html")).not.toHaveAttribute("data-theme", "dark");
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe("light");
  expect(await page.locator('meta[name="theme-color"]').evaluateAll((ms) => ms.map((m) => m.getAttribute("content")))).toEqual(["#f4f2ee"]);
  await expect(page.locator('meta[name="color-scheme"]')).toHaveAttribute("content", "light");
  // The sign-in screens wear the site's look and stay light too (Task 30)…
  await page.goto("/login");
  await expect(page.locator("html")).not.toHaveAttribute("data-theme", "dark");
  // …and the app keeps its theme: dark once signed in.
  await signIn(page);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await ctx.close();
});

test("a stale session cookie: / ends on /login with the cookie cleared, then shows the landing page", async ({ browser, baseURL }) => {
  const ctx = await browser.newContext();
  await ctx.addCookies([{ name: "jade_session", value: "not-a-real-session", url: baseURL! }]);
  const page = await ctx.newPage();
  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);
  await expect.poll(async () => (await ctx.cookies()).some((c) => c.name === "jade_session")).toBe(false);
  await page.goto("/");
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(H1);
  await ctx.close();
});
