import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PHASE_DEVELOPMENT_SERVER, PHASE_PRODUCTION_BUILD, PHASE_PRODUCTION_SERVER } from "next/constants";
import config from "../next.config";

/** Docs pages as Markdown (Task 20), in every phase. */
const DOCS_MD = { source: "/docs/:slug([a-z0-9-]+).md", destination: "/docs-md/:slug" };

type Rewrites = Awaited<ReturnType<NonNullable<ReturnType<typeof config>["rewrites"]>>>;
const rewritesFor = async (phase: string): Promise<Rewrites> => config(phase).rewrites!();

describe("next.config /api rewrite", () => {
  it("forwards /api/* to the API only under next dev", async () => {
    expect(await rewritesFor(PHASE_DEVELOPMENT_SERVER)).toEqual([DOCS_MD, { source: "/api/:path*", destination: expect.stringMatching(/\/:path\*$/) }]);
  });
  it("has no /api rewrite in a production build or server: Caddy routes /api first", async () => {
    expect(await rewritesFor(PHASE_PRODUCTION_BUILD)).toEqual([DOCS_MD]);
    expect(await rewritesFor(PHASE_PRODUCTION_SERVER)).toEqual([DOCS_MD]);
  });
  it("sends the old app addresses to the new screens, temporarily", async () => {
    const redirects = await config(PHASE_PRODUCTION_BUILD).redirects!();
    expect(redirects).toEqual(
      expect.arrayContaining([
        { source: "/today", destination: "/now", permanent: false },
        { source: "/mission", destination: "/now", permanent: false },
        { source: "/review", destination: "/inbox", permanent: false },
        { source: "/upcoming", destination: "/tasks?view=upcoming", permanent: false },
        { source: "/settings", destination: "/settings/account", permanent: false },
      ]),
    );
  });
  it("keeps the standalone output the Docker image needs", () => {
    expect(config(PHASE_PRODUCTION_BUILD).output).toBe("standalone");
  });
});

describe("the site's bundle (redesign Task 9)", () => {
  const web = path.resolve(__dirname, "..");
  it("has no three.js: the 3D board is gone", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(web, "package.json"), "utf8")) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    expect(pkg.dependencies?.three).toBeUndefined();
    expect(pkg.devDependencies?.["@types/three"]).toBeUndefined();
    expect(fs.existsSync(path.join(web, "lib/site/board.ts"))).toBe(false);
  });
  it("loads Cal Sans for display and no Funnel Display anywhere in the app's source", () => {
    // One definition, shared by the app and the site (merge of stages 2 and 3): app/fonts.ts, applied in the root layout.
    const fonts = fs.readFileSync(path.join(web, "app/fonts.ts"), "utf8");
    expect(fonts).toMatch(/Cal_Sans\(\{[^}]*variable: "--font-cal"/);
    const layout = fs.readFileSync(path.join(web, "app/layout.tsx"), "utf8");
    expect(layout).toContain("calSans.variable");
    const css = fs.readFileSync(path.join(web, "app/globals.css"), "utf8");
    expect(css).toMatch(/--font-display:var\(--font-cal\)/);
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.name === "node_modules" || e.name.startsWith(".next")) continue;
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(tsx?|css)$/.test(e.name) && !p.endsWith("nextConfig.test.ts") && /funnel/i.test(fs.readFileSync(p, "utf8"))) hits.push(path.relative(web, p));
      }
    };
    for (const d of ["app", "components", "lib"]) walk(path.join(web, d));
    expect(hits).toEqual([]);
  });
});
