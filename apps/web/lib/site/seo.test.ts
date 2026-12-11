import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import robots, { AI_CRAWLERS, PRIVATE_PATHS } from "@/app/robots";
import sitemap from "@/app/sitemap";
import { llmsFullTxt, llmsTxt } from "@/lib/docs/content";
import { anchors, links, parseMarkdown } from "@/lib/docs/markdown";
import { DOCS, docHref } from "@/lib/docs/manifest";
import { bannedHits } from "./banned";
import { aiCatalog } from "./discovery";
import { JADECTL, PLUGIN } from "./links";
import { AGENT_STEP_ANCHORS, docJsonLd } from "./docsSchema";
import { GUIDES, guideHref } from "./guides";
import { docSeo, SITE_PAGES, siteMeta } from "./pages";
import { article, breadcrumbs, faqPage, FOUNDER, jsonLdString, organization, softwareApplication } from "./schema";
import { DESCRIPTION_MAX, fitDescription, SITE_URL, TITLE_MAX } from "./seo";
import { readContent } from "./trust";

// Task 36: search, structured data and agent discovery for the public site.

const WEB = path.resolve(__dirname, "../..");
const SITE_DIR = path.join(WEB, "app/(site)");

/** Every page.tsx under app/(site) except the docs, as its route ("/product/claims"); dynamic segments kept as [slug]. */
function sitePageFiles(): { route: string; file: string }[] {
  const out: { route: string; file: string }[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (path.relative(SITE_DIR, p) !== "docs") walk(p);
      } else if (e.name === "page.tsx") {
        const rel = path.relative(SITE_DIR, dir);
        out.push({ route: rel ? `/${rel.split(path.sep).join("/")}` : "/", file: p });
      }
    }
  };
  walk(SITE_DIR);
  return out;
}

const APP_ROUTES = ["/now", "/inbox", "/agents", "/agents/runs/x", "/tasks", "/trash", "/p/ORB", "/settings/account", "/connect", "/login", "/signin", "/signup", "/setup", "/onboarding", "/invite/abc"];

describe("page metadata", () => {
  const all = [...SITE_PAGES.map((p) => ({ path: p.path, title: p.title, description: p.description })), ...DOCS.map(docSeo)];

  it("every site page reads its metadata from the list, by its own route", () => {
    const files = sitePageFiles();
    expect(files.length).toBeGreaterThan(15);
    for (const { route, file } of files) {
      const src = fs.readFileSync(file, "utf8");
      if (route === "/guides/[slug]") {
        expect(src, route).toContain("siteMeta(guideHref(g.slug))");
        continue;
      }
      expect(src, route).toContain(`siteMeta("${route}")`);
      expect(SITE_PAGES.some((p) => p.path === route), route).toBe(true);
    }
    for (const g of GUIDES) expect(SITE_PAGES.some((p) => p.path === guideHref(g.slug))).toBe(true);
  });

  it("titles and descriptions fit search results and are unique", () => {
    for (const p of all) {
      expect(p.title.length, p.path).toBeLessThanOrEqual(TITLE_MAX);
      expect(p.description.length, p.path).toBeLessThanOrEqual(DESCRIPTION_MAX);
      expect(p.description.length, p.path).toBeGreaterThan(15);
    }
    expect(new Set(all.map((p) => p.title)).size).toBe(all.length);
    expect(new Set(all.map((p) => p.description)).size).toBe(all.length);
  });

  it("gives each page a canonical address on the site, and share fields", () => {
    const m = siteMeta("/pricing");
    expect(m.alternates?.canonical).toBe(`${SITE_URL}/pricing`);
    expect(m.openGraph).toMatchObject({ url: `${SITE_URL}/pricing`, title: "Pricing · Jade", siteName: "Jade" });
    expect(m.twitter).toMatchObject({ card: "summary_large_image" });
    expect(siteMeta("/").alternates?.canonical).toBe(`${SITE_URL}/`);
  });

  it("cuts a long description at a clause or a word, never mid-word", () => {
    const long = "Hosted Jade's plans: Free (one person, 3 projects, 2 agent keys), Pro and Team in INR through Razorpay, the founder price, seats, failed payments, what happens when a plan ends, exempt workspaces.";
    const cut = fitDescription(long);
    expect(cut.length).toBeLessThanOrEqual(DESCRIPTION_MAX);
    expect(cut.endsWith("…")).toBe(true);
    expect(long.startsWith(cut.slice(0, -1))).toBe(true);
    expect(fitDescription("Short.")).toBe("Short.");
  });
});

describe("sitemap.xml", () => {
  const urls = sitemap().map((e) => e.url);

  it("lists every public page and every docs page, on the site's address", () => {
    for (const p of SITE_PAGES) expect(urls).toContain(p.path === "/" ? `${SITE_URL}/` : `${SITE_URL}${p.path}`);
    for (const d of DOCS) expect(urls).toContain(`${SITE_URL}${docHref(d.slug)}`);
    for (const g of GUIDES) expect(urls).toContain(`${SITE_URL}${guideHref(g.slug)}`);
    expect(urls).toContain(`${SITE_URL}/compare`);
    expect(urls).toContain(`${SITE_URL}/roadmap`);
    expect(new Set(urls).size).toBe(urls.length);
  });

  it("lists no app or sign-in page", () => {
    for (const u of urls) for (const r of APP_ROUTES) expect(new URL(u).pathname.startsWith(r), `${u} is ${r}`).toBe(false);
  });
});

describe("robots.txt", () => {
  const r = robots();
  const rules = Array.isArray(r.rules) ? r.rules : [r.rules];

  it("closes the app and the sign-in pages to every crawler, and opens the rest", () => {
    for (const rule of rules) {
      expect(rule.allow).toBe("/");
      const dis = [rule.disallow].flat();
      for (const a of APP_ROUTES) expect(dis.some((d) => a.startsWith(d!.replace(/\/$/, ""))), a).toBe(true);
      for (const open of ["/", "/docs", "/docs/agents", "/guides", "/pricing", "/llms.txt", "/llms-full.txt", "/openapi.json", "/sitemap.xml"])
        expect(dis.some((d) => open.startsWith(d!)), open).toBe(false);
    }
    expect(PRIVATE_PATHS).toContain("/api/");
  });

  it("names the AI crawlers as welcome", () => {
    const ai = rules.find((x) => Array.isArray(x.userAgent));
    for (const bot of ["GPTBot", "ClaudeBot", "PerplexityBot", "Google-Extended", "CCBot"]) expect(ai?.userAgent).toContain(bot);
    expect(AI_CRAWLERS.length).toBeGreaterThanOrEqual(5);
    expect(r.sitemap).toBe(`${SITE_URL}/sitemap.xml`);
  });
});

describe("structured data", () => {
  const roundTrip = (d: unknown) => JSON.parse(jsonLdString(d as Record<string, unknown>)) as Record<string, unknown>;

  it("SoftwareApplication: name, developer category, web, and the plans in INR", () => {
    const app = roundTrip(softwareApplication());
    expect(app).toMatchObject({ "@context": "https://schema.org", "@type": "SoftwareApplication", name: "Jade", applicationCategory: "DeveloperApplication", operatingSystem: "Web", url: SITE_URL });
    const offers = app.offers as { name: string; price: string; priceCurrency: string }[];
    expect(offers.map((o) => [o.name, o.price, o.priceCurrency])).toEqual([
      ["Free", "0.00", "INR"],
      ["Pro", "999.00", "INR"],
      ["Team", "799.00", "INR"],
    ]);
    expect(JSON.stringify(app)).not.toMatch(/aggregateRating|review/i);
  });

  it("Organization: name, address, logo, and the founder only as the footer credits him", () => {
    const org = roundTrip(organization());
    expect(org).toMatchObject({ "@type": "Organization", name: "Jade", url: SITE_URL, logo: `${SITE_URL}/icon.svg` });
    expect(org.sameAs).toEqual([JADECTL.repo, JADECTL.npm, PLUGIN.repo]);
    expect((roundTrip(softwareApplication()) as { sameAs: string[] }).sameAs).toContain("https://www.npmjs.com/package/jadectl");
    expect(bannedHits(JADECTL.repo.replace("/jadectl", "/other"))).not.toEqual([]);
    expect(org.founder).toEqual({ "@type": "Person", name: FOUNDER.name, url: "https://yup.fyi" });
    expect(bannedHits(jsonLdString(organization()))).toEqual([]);
    // Anything more than that is still caught.
    expect(bannedHits(jsonLdString({ founder: { "@type": "Person", name: `${FOUNDER.name} X`, url: "https://yup.fyi" } }))).not.toEqual([]);
  });

  it("FAQPage, HowTo and BreadcrumbList have their required fields", () => {
    const faq = roundTrip(faqPage([{ q: "Q?", a: "A." }]));
    expect(faq).toMatchObject({ "@type": "FAQPage", mainEntity: [{ "@type": "Question", name: "Q?", acceptedAnswer: { "@type": "Answer", text: "A." } }] });
    const docsFaq = docJsonLd("faq").find((x) => x["@type"] === "FAQPage") as { mainEntity: { name: string; acceptedAnswer: { text: string } }[] };
    expect(docsFaq.mainEntity.length).toBeGreaterThan(20);
    for (const q of docsFaq.mainEntity) expect(q.acceptedAnswer.text.length, q.name).toBeGreaterThan(10);
    const how = docJsonLd("agents").find((x) => x["@type"] === "HowTo") as { step: { text: string; url?: string }[] };
    expect(how.step).toHaveLength(AGENT_STEP_ANCHORS.length);
    const agentAnchors = anchors(parseMarkdown(readContent("docs/agents")));
    for (const s of how.step) {
      expect(s.text.length).toBeGreaterThan(10);
      expect(agentAnchors.has(new URL(s.url!).hash.slice(1)), s.url).toBe(true);
    }
    for (const d of DOCS) {
      const crumbs = docJsonLd(d.slug).find((x) => x["@type"] === "BreadcrumbList") as { itemListElement: { position: number; item: string }[] };
      expect(crumbs.itemListElement[0]).toMatchObject({ position: 1, item: `${SITE_URL}/` });
      expect(crumbs.itemListElement.at(-1)!.item).toBe(`${SITE_URL}${docHref(d.slug)}`);
    }
    expect(roundTrip(breadcrumbs([{ name: "Jade", path: "/" }]))).toMatchObject({ "@type": "BreadcrumbList" });
    expect(roundTrip(article({ path: "/compare", title: "T", description: "D" }))).toMatchObject({ "@type": "TechArticle", url: `${SITE_URL}/compare` });
  });

  it("can't close its script element", () => {
    expect(jsonLdString({ a: "</script><script>alert(1)</script>" })).not.toContain("</script>");
  });
});

describe("the guides, comparison and roadmap", () => {
  const pages = [...GUIDES.map((g) => `guides/${g.slug}`), "pages/compare", "pages/roadmap"];
  const docAnchors = new Map(DOCS.map((d) => [docHref(d.slug), anchors(parseMarkdown(readContent(`docs/${d.slug}`)))]));
  const sitePaths = new Set([...SITE_PAGES.map((p) => p.path), "/openapi.json", "/llms.txt"]);

  it.each(pages)("%s: one title, 600 to 1,200 words for guides, links that resolve, fictional data only", (rel) => {
    const md = readContent(rel);
    const blocks = parseMarkdown(md);
    expect(blocks.filter((b) => b.type === "heading" && b.depth === 1)).toHaveLength(1);
    if (rel.startsWith("guides/")) {
      const words = md.split(/\s+/).filter(Boolean).length;
      expect(words, rel).toBeGreaterThanOrEqual(600);
      expect(words, rel).toBeLessThanOrEqual(1400);
      const g = GUIDES.find((x) => rel.endsWith(x.slug))!;
      expect(blocks[0]).toMatchObject({ type: "heading", text: g.title });
    }
    for (const href of links(blocks)) {
      if (/^https?:\/\//.test(href)) continue;
      const [p, hash] = href.split("#") as [string, string | undefined];
      if (docAnchors.has(p)) {
        if (hash) expect(docAnchors.get(p)!.has(hash), `${rel} → ${href}`).toBe(true);
      } else expect(sitePaths.has(p), `${rel} → ${href}`).toBe(true);
    }
    expect(bannedHits(md)).toEqual([]);
  });

  it("the roadmap keeps planned work under Coming next, and says it isn't available", () => {
    const md = readContent("pages/roadmap");
    const live = md.slice(md.indexOf("## Live now"), md.indexOf("## Coming next"));
    const next = md.slice(md.indexOf("## Coming next"));
    for (const planned of ["Telegram", "GitHub App", "Read-only live"]) {
      expect(live, planned).not.toContain(planned);
      expect(next, planned).toContain(planned);
    }
    expect(next).toContain("None of these is available yet.");
    // jadectl shipped (Task 35): live, with its npm and source links, never under Coming next.
    expect(live).toContain("npx jadectl connect");
    expect(next).not.toContain("jadectl");
    // The Claude Code plugin shipped (v0.1.1): live, with its install commands and repo, never under Coming next.
    expect(live).toContain("claude plugin install jade@jade");
    expect(live).toContain(PLUGIN.repo);
    expect(next).not.toMatch(/plugin/i);
  });
});

describe("llms.txt and llms-full.txt (Task 36)", () => {
  const o = "https://jade.example.com";

  it("llms.txt says who it is for, the problems in people's words, how to connect, pricing and what is planned", () => {
    const txt = llmsTxt(o);
    for (const phrase of ["Two Claude Code agents edited the same file", "My agent forgot what we decided", "The session ran out mid-task", "How do I watch several coding agents", `${o}/mcp`, "₹999", "₹799", "₹499", "Self-hosting is free", "Coming next, not available yet"])
      expect(txt, phrase).toContain(phrase);
    for (const g of GUIDES) expect(txt).toContain(`(${o}${guideHref(g.slug)})`);
    // llmstxt.org: one H1, then H2 link sections only.
    expect(txt.match(/^# /gm)).toHaveLength(1);
    expect(txt).toContain("npm install -g jadectl");
    expect(txt).toContain(JADECTL.repo);
    expect(txt).toContain(PLUGIN.repo);
    expect(txt).toContain("claude plugin install jade@jade");
    expect(bannedHits(PLUGIN.repo.replace("/jade-plugin", "/other"))).not.toEqual([]);
    const coming = txt.slice(txt.indexOf("Coming next"));
    expect(coming.slice(0, coming.indexOf("\n"))).not.toMatch(/jadectl/);
    expect(bannedHits(txt)).toEqual([]);
  });

  it("llms-full.txt has the overview, every guide, the comparison and the roadmap, on this server's address", () => {
    const full = llmsFullTxt(o);
    expect(full).toContain("# Jade: overview for AI assistants");
    for (const g of GUIDES) expect(full).toContain(`\n# ${g.title}\n`);
    expect(full).toContain("\n# Roadmap\n");
    expect(full).not.toContain("{{");
    expect(full).toContain(`claude mcp add --transport http jade ${o}/mcp`);
  });
});

describe("MCP discovery", () => {
  it("the AI catalog points at the Server Card on this server", () => {
    expect(aiCatalog("https://jade.example.com")).toEqual({
      specVersion: "1.0",
      entries: [{ identifier: "urn:air:jade.example.com:mcp:jade", type: "application/mcp-server-card+json", url: "https://jade.example.com/mcp/server-card" }],
    });
  });
});
