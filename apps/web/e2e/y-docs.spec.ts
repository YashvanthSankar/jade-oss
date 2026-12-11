import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { DOCS, docHref, neighbours } from "../lib/docs/manifest";
import { BANNED_HOSTS, bannedHits } from "../lib/site/banned";

// Task 20: the public docs at /docs (for people) and their Markdown, llms.txt and OpenAPI (for agents).
// No sign-in needed. Screenshots of three pages at 1440 and 390 go to shots/task30 (Task 30: the site look, light only).
test.describe.configure({ mode: "serial" });

const SHOTS = path.resolve(__dirname, "../../../test-results/shots/task30");
const HOSTS = BANNED_HOSTS;

test("/docs renders the welcome page with the full nav", async ({ page }) => {
  const res = await page.goto("/docs");
  expect(res?.status()).toBe(200);
  await expect(page).toHaveTitle("Jade docs");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("What is Jade");
  const nav = page.getByRole("navigation", { name: "Docs" }).first();
  for (const d of DOCS) await expect(nav.getByRole("link", { name: d.nav ?? d.title, exact: true })).toBeVisible();
  await expect(nav.getByRole("link", { name: "Welcome" })).toHaveAttribute("aria-current", "page");
  // The page offers itself as Markdown.
  await expect(page.locator('link[rel="alternate"][type="text/markdown"]')).toHaveAttribute("href", /\/docs\/index\.md$/);

  await nav.getByRole("link", { name: "Connect your agents" }).click();
  await expect(page).toHaveURL(/\/docs\/agents$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Connect your agents");
  await expect(page.getByRole("navigation", { name: "On this page" })).toBeVisible();
  await page.getByRole("navigation", { name: "Previous and next" }).getByRole("link", { name: /Next/ }).click();
  // The next page in the manifest (jadectl for agents since Task 35).
  await expect(page).toHaveURL(new RegExp(`/docs/${neighbours("agents").next!.slug}$`));
});

test("search finds pages and headings, by mouse and by keyboard", async ({ page }) => {
  await page.goto("/docs");
  await page.getByTestId("docs-search").click();
  const box = page.getByRole("combobox", { name: "Search the docs" });
  await expect(box).toBeFocused();
  await box.fill("webhooks");
  await expect(page.getByRole("option").first()).toContainText("Webhooks");
  await box.press("Enter");
  await expect(page).toHaveURL(/\/docs\/webhooks$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Webhooks");

  // "/" opens it too; a heading result jumps to its anchor.
  await page.keyboard.press("/");
  await box.fill("claim_task");
  await expect(page.getByRole("option").first()).toContainText("claim_task");
  await page.getByRole("option").first().click();
  await expect(page).toHaveURL(/\/docs\/mcp#claim_task$/);
  await expect(page.locator("#claim_task")).toBeInViewport();

  // Nothing found says so; Esc closes.
  await page.keyboard.press("ControlOrMeta+k");
  await box.fill("zzqx");
  await expect(page.getByText("Nothing matches")).toBeVisible();
  await box.press("Escape");
  await expect(box).toBeHidden();
});

test("code blocks copy exactly what they show", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/docs/agents");
  const block = page.locator("[data-code-block]").filter({ hasText: "claude mcp add" }).first();
  await block.getByRole("button", { name: "Copy code" }).click();
  await expect(block.getByRole("button", { name: "Copied" })).toBeVisible();
  const text = await page.evaluate(() => navigator.clipboard.readText());
  expect(text).toBe('claude mcp add --transport http jade https://jade.example.com/mcp \\\n  --header "Authorization: Bearer jade_live_…"');
});

test("light only, like the rest of the site, whatever the app's theme (Task 30)", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("jade-theme", "dark")); // the app is dark…
  await page.goto("/docs/quickstart");
  const html = page.locator("html");
  await expect(html).not.toHaveAttribute("data-theme", /.*/); // …but the public site stays light (Ruling 49)
  // The site's own header and footer frame the docs.
  await expect(page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Docs" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("navigation", { name: "Footer" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Switch to (dark|light)/ })).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("jade-theme"))).toBe("dark");
});

test("phones get the nav as a sheet", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  await page.goto("/docs");
  const sheet = page.getByRole("dialog", { name: "Docs menu" });
  await expect(sheet).toBeHidden();
  await page.getByRole("button", { name: "Open the docs menu" }).click();
  await expect(sheet).toBeVisible();
  await sheet.getByRole("link", { name: "Self-hosting" }).click();
  await expect(page).toHaveURL(/\/docs\/self-hosting$/);
  await expect(sheet).toBeHidden();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Self-hosting");
  await ctx.close();
});

test("for agents: llms.txt, llms-full.txt, every page as Markdown, and openapi.json", async ({ request, baseURL }) => {
  const llms = await request.get("/llms.txt");
  expect(llms.status()).toBe(200);
  expect(llms.headers()["content-type"]).toContain("text/plain");
  const txt = await llms.text();
  expect(txt.startsWith("# Jade\n\n> ")).toBe(true);
  for (const d of DOCS) expect(txt).toContain(`](${baseURL}/docs/${d.slug}.md): ${d.description}`);

  const md = await request.get("/docs/agents.md");
  expect(md.status()).toBe(200);
  expect(md.headers()["content-type"]).toContain("text/markdown");
  expect((await md.text()).startsWith("# Connect your agents\n")).toBe(true);
  for (const d of DOCS) expect((await request.get(`/docs/${d.slug}.md`)).status(), d.slug).toBe(200);
  expect((await request.get("/docs/nope.md")).status()).toBe(404);

  const full = await (await request.get("/llms-full.txt")).text();
  for (const d of DOCS) expect(full).toContain(`\n# ${d.title}\n`);

  const oa = await request.get("/openapi.json");
  expect(oa.headers()["content-type"]).toContain("application/json");
  const spec = (await oa.json()) as { openapi: string; paths: Record<string, unknown> };
  expect(spec.openapi).toBe("3.1.0");
  expect(Object.keys(spec.paths)).toEqual(expect.arrayContaining(["/v1/tasks", "/v1/tasks/{idOrRef}/claim", "/v1/agents/me/next", "/mcp"]));

  // Nothing tells crawlers or agents to stay away.
  const robots = await request.get("/robots.txt");
  if (robots.ok()) expect(await robots.text()).not.toMatch(/Disallow:\s*\/(docs|llms|openapi)?\s*$/m);
});

test("no page, file or Markdown carries real data", async ({ page, request }) => {
  const check = (where: string, text: string) => {
    expect(bannedHits(text), where).toEqual([]);
    for (const h of HOSTS) expect(text.includes(h), `${where} has ${h}`).toBe(false);
  };
  for (const d of DOCS) {
    const res = await page.goto(docHref(d.slug));
    expect(res?.status(), d.slug).toBe(200);
    expect(await page.locator('meta[name="robots"][content*="noindex"]').count(), d.slug).toBe(0);
    check(d.slug, (await res!.text()) + (await page.content()));
    check(`${d.slug}.md`, await (await request.get(`/docs/${d.slug}.md`)).text());
  }
  check("llms.txt", await (await request.get("/llms.txt")).text());
  check("llms-full.txt", await (await request.get("/llms-full.txt")).text());
  check("openapi.json", await (await request.get("/openapi.json")).text());
});

test("screenshots: welcome, agents and the API reference at 1440 and 390", async ({ browser }) => {
  fs.mkdirSync(SHOTS, { recursive: true });
  for (const [w, h] of [
    [1440, 900],
    [390, 844],
  ] as const) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: w < 500 ? 2 : 1 });
    const page = await ctx.newPage();
    for (const [slug, name] of [
      ["/docs", "welcome"],
      ["/docs/agents", "agents"],
      ["/docs/api", "api"],
    ] as const) {
      await page.goto(slug);
      await page.waitForLoadState("networkidle");
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: path.join(SHOTS, `docs-${name}-${w}.png`) });
    }
    await ctx.close();
  }
});
