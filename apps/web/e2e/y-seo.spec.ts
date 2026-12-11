import { expect, test } from "@playwright/test";
import { BANNED_HOSTS, bannedHits } from "../lib/site/banned";
import { GUIDES, guideHref } from "../lib/site/guides";
import { SITE_URL } from "../lib/site/seo";

// Task 36 on the self-hosted stack: llms.txt and llms-full.txt carry the product, sitemap.xml and robots.txt answer, the
// guides, the comparison and the roadmap render with their h1, canonical link and structured data, fictional data only;
// the head links llms.txt and the OpenAPI document; MCP discovery answers. Needs no account.
test.describe.configure({ mode: "serial" });

const HOSTS = BANNED_HOSTS;

const PAGES = [
  ...GUIDES.map((g) => ({ path: guideHref(g.slug), h1: g.title })),
  { path: "/guides", h1: "Running coding agents, in practice" },
  { path: "/compare", h1: "Jade compared with Linear, GitHub Issues and agent task tools" },
  { path: "/roadmap", h1: "Roadmap" },
];

test("llms.txt and llms-full.txt answer with the product, the guides and the docs", async ({ request }) => {
  const llms = await request.get("/llms.txt");
  expect(llms.status()).toBe(200);
  const txt = await llms.text();
  for (const phrase of ["mission control for coding agents", "Two Claude Code agents edited the same file", "My agent forgot what we decided", "The session ran out mid-task", "Coming next, not available yet", "₹999"])
    expect(txt, phrase).toContain(phrase);
  const full = await request.get("/llms-full.txt");
  expect(full.status()).toBe(200);
  const ftxt = await full.text();
  for (const g of GUIDES) expect(ftxt).toContain(`# ${g.title}`);
  expect(ftxt).toContain("# Jade: overview for AI assistants");
  for (const t of [txt, ftxt]) {
    expect(bannedHits(t)).toEqual([]);
    for (const h of HOSTS) expect(t.includes(h), h).toBe(false);
  }
});

test("sitemap.xml and robots.txt", async ({ request }) => {
  const sm = await request.get("/sitemap.xml");
  expect(sm.status()).toBe(200);
  const xml = await sm.text();
  for (const p of ["/pricing", "/docs/agents", "/compare", ...GUIDES.map((g) => guideHref(g.slug))]) expect(xml).toContain(`<loc>${SITE_URL}${p}</loc>`);
  expect(xml).not.toContain("/settings");
  const rb = await request.get("/robots.txt");
  expect(rb.status()).toBe(200);
  const robots = await rb.text();
  expect(robots).toContain("User-Agent: GPTBot");
  expect(robots).toContain("User-Agent: ClaudeBot");
  expect(robots).toMatch(/Disallow: \/settings/);
  expect(robots).toContain(`Sitemap: ${SITE_URL}/sitemap.xml`);
  expect(robots).not.toMatch(/Disallow: \/\s*$/m);
});

test("the guides, comparison and roadmap render, with canonical links, structured data and fictional data only", async ({ page }) => {
  for (const pg of PAGES) {
    const res = await page.goto(pg.path);
    expect(res?.status(), pg.path).toBe(200);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(pg.h1);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", `${SITE_URL}${pg.path}`);
    const desc = await page.locator('meta[name="description"]').getAttribute("content");
    expect(desc!.length, pg.path).toBeGreaterThan(60);
    for (const ld of await page.locator('script[type="application/ld+json"]').allTextContents()) expect(() => JSON.parse(ld)).not.toThrow();
    const og = await page.locator('meta[property="og:image"]').getAttribute("content");
    expect((await page.request.get(new URL(og!).pathname)).status(), `${pg.path} og image`).toBe(200);
    expect(bannedHits(await res!.text()), pg.path).toEqual([]);
  }
  await page.goto("/");
  await page.getByRole("navigation", { name: "Footer" }).getByRole("link", { name: "Guides", exact: true }).click();
  await expect(page).toHaveURL(/\/guides$/);
});

test("the head links llms.txt and the OpenAPI document; the home page and pricing carry structured data", async ({ page }) => {
  const res = await page.goto("/");
  await expect(page.locator('link[rel="alternate"][type="text/plain"]')).toHaveAttribute("href", "/llms.txt");
  await expect(page.locator('link[rel="service-desc"]')).toHaveAttribute("href", "/openapi.json");
  const types = (await page.locator('script[type="application/ld+json"]').allTextContents()).flatMap((t) => [JSON.parse(t)].flat().map((x: { "@type": string }) => x["@type"]));
  expect(types).toEqual(expect.arrayContaining(["SoftwareApplication", "Organization"]));
  expect(bannedHits(await res!.text())).toEqual([]);
  await page.goto("/pricing");
  const ptypes = (await page.locator('script[type="application/ld+json"]').allTextContents()).flatMap((t) => [JSON.parse(t)].flat().map((x: { "@type": string }) => x["@type"]));
  expect(ptypes).toEqual(expect.arrayContaining(["SoftwareApplication", "FAQPage"]));
  await page.goto("/docs/agents");
  const dtypes = (await page.locator('script[type="application/ld+json"]').allTextContents()).flatMap((t) => [JSON.parse(t)].flat().map((x: { "@type": string }) => x["@type"]));
  expect(dtypes).toEqual(expect.arrayContaining(["BreadcrumbList", "HowTo"]));
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", `${SITE_URL}/docs/agents`);
});

test("MCP discovery: the AI catalog points at the Server Card, which describes /mcp", async ({ request, baseURL }) => {
  const cat = await request.get("/.well-known/ai-catalog.json");
  expect(cat.status()).toBe(200);
  const body = (await cat.json()) as { entries: { url: string; type: string }[] };
  expect(body.entries[0]!.type).toBe("application/mcp-server-card+json");
  expect(body.entries[0]!.url).toBe(`${baseURL}/mcp/server-card`);
  // In development Next forwards only /api/* to the API; in production Caddy sends /mcp/* there too.
  const card = await request.get("/api/mcp/server-card");
  expect(card.status()).toBe(200);
  expect(((await card.json()) as { remotes: { url: string }[] }).remotes[0]!.url).toBe(`${baseURL}/mcp`);
  expect((await request.get("/changelog", { maxRedirects: 0 })).headers()["location"]).toContain("/docs/changelog");
});
