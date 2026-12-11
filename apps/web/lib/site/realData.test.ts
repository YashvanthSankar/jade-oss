import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { BANNED, bannedHits, compileBanned, envTerms } from "./banned";

// The public site is public, so its source carries fictional data only. Scans app/(site) (home, the product
// pages, pricing, security, status; Task 29), components/site, lib/site and the trust content, except the list itself
// and this test.

const WEB = path.resolve(__dirname, "../..");
const ROOTS = ["app/(site)", "components/site", "lib/site", "content/trust", "content/guides", "content/pages", "content/llms", "app/.well-known"];
const SKIP = new Set([path.join(WEB, "lib/site/banned.ts"), path.join(WEB, "lib/site/realData.test.ts")]);

function files(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === "docs" ? [] : files(p);
    return /\.(tsx?|css|md|mdx|json)$/.test(e.name) && !SKIP.has(p) ? [p] : [];
  });
}

describe("landing source has no real data", () => {
  const all = ROOTS.flatMap((r) => files(path.join(WEB, r)));

  it("scans the site's files, every page and demo included", () => {
    expect(all.length).toBeGreaterThan(20);
    const rel = all.map((f) => path.relative(WEB, f));
    for (const f of [
      "app/(site)/page.tsx",
      "app/(site)/product/claims/page.tsx",
      "app/(site)/product/memory/page.tsx",
      "app/(site)/product/handoff/page.tsx",
      "app/(site)/product/mission-control/page.tsx",
      "app/(site)/pricing/page.tsx",
      "app/(site)/security/page.tsx",
      "app/(site)/status/page.tsx",
      "components/site/NowPreview.tsx",
      "components/site/LeaseDial.tsx",
      "components/site/ReviewPack.tsx",
      "components/site/MissionPanel.tsx",
      "content/trust/security.md",
      "app/(site)/guides/[slug]/page.tsx",
      "app/(site)/compare/page.tsx",
      "app/(site)/roadmap/page.tsx",
      "content/guides/run-multiple-claude-code-agents.md",
      "content/guides/agent-memory-across-sessions.md",
      "content/guides/resume-agent-work-after-session-limit.md",
      "content/guides/supervise-coding-agents.md",
      "content/pages/compare.md",
      "content/pages/roadmap.md",
      "content/llms/overview.md",
    ])
      expect(rel, f).toContain(f);
  });

  it.each(all.map((f) => [path.relative(WEB, f), f]))("%s", (_rel, f) => {
    expect(bannedHits(fs.readFileSync(f, "utf8"))).toEqual([]);
  });

  it("the guard itself catches each kind of leak, in any case", () => {
    // The real list comes from JADE_BANNED_TERMS (kept out of the repo); these fictional terms test the mechanism.
    const terms = envTerms({ JADE_BANNED_TERMS: " Acme Rockets , \\bACM-, \\bCRM\\b,secret-client-id " });
    expect(terms).toEqual(["Acme Rockets", "\\bACM-", "\\bCRM\\b", "secret-client-id"]);
    const re = compileBanned(["Yashvanth", ...terms]);
    for (const s of ["acme rockets", "ACM-31", "the crm export", "Secret-Client-ID", "yashvanth"]) expect(s.match(re), s).not.toBeNull();
    for (const s of ["HOM-4", "Home", "Orbit", "ORB-31", "acme", "scrm", "icon.36ix4ua6.svg"]) expect(s.match(re), s).toBeNull();
    expect(bannedHits("we use Acme Rockets", re)).toHaveLength(1);
    expect("yashvanth".match(BANNED)).not.toBeNull();
  });

  it("allows only the exact studio credit (Task 28); the name anywhere else is still a leak", () => {
    expect(bannedHits('<a href="https://yup.fyi">Built by Yashvanth</a>')).toEqual([]);
    expect(bannedHits("Built by Yashvanth. Write to Yashvanth.")).toHaveLength(1);
    expect(bannedHits("built by yashvanth")).toHaveLength(1);
  });
});
