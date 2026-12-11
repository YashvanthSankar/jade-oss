import path from "node:path";
import type { NextConfig } from "next";
import { PHASE_DEVELOPMENT_SERVER } from "next/constants";
import { LEGACY_REDIRECTS } from "./lib/routes";

// The browser always calls /api/v1/... on its own origin, so the session cookie stays first-party.
// In development `next dev` forwards /api/* to the API (stripping the /api prefix). In production Caddy routes
// /api/*, /ws and /mcp to the API before anything reaches Next, so the built app has no rewrite at all
// (and no API address baked into its routes manifest).
const repoRoot = path.resolve(process.cwd(), "../..");

export default function config(phase: string): NextConfig {
  const apiOrigin = process.env.API_ORIGIN ?? "http://localhost:3001";
  return {
    output: "standalone",
    distDir: process.env.NEXT_DIST_DIR || ".next",
    outputFileTracingRoot: repoRoot,
    turbopack: { root: repoRoot },
    // @jade/core is TypeScript source with NodeNext-style ".js" import specifiers.
    transpilePackages: ["@jade/core"],
    poweredByHeader: false,
    devIndicators: false,
    reactStrictMode: true,
    // No generated AGENTS.md in the repo.
    agentRules: false,
    experimental: { agentUpgrade: false },
    // /llms.txt and /llms-full.txt read the docs' Markdown per request (for absolute links on this host).
    // /llms-full.txt also carries the overview, the guides, the comparison and the roadmap (Task 36).
    outputFileTracingIncludes: {
      "/llms.txt": ["./content/docs/*.md"],
      "/llms-full.txt": ["./content/docs/*.md", "./content/llms/*.md", "./content/guides/*.md", "./content/pages/*.md"],
    },
    async redirects() {
      // The docs page's old address from before the rename (Ruling 51), so shared links keep working.
      // The redesign's old app addresses (lib/routes.ts): temporary, so a later move can't be stuck in browser caches.
      // Next keeps the query string (/today?task=ORB-1 → /now?task=ORB-1).
      return [
        { source: "/docs/ask-steward", destination: "/docs/ask-jade", permanent: true }, // rebrand:keep
        { source: "/docs/ask-steward.md", destination: "/docs/ask-jade.md", permanent: true }, // rebrand:keep
        ...LEGACY_REDIRECTS.map((r) => ({ ...r, permanent: false })),
        // The changelog lives in the docs; /changelog is the address people guess (Task 36).
        { source: "/changelog", destination: "/docs/changelog", permanent: false },
      ];
    },
    async rewrites() {
      // Docs pages as raw Markdown for agents (Task 20): /docs/agents.md is served by app/docs-md/[slug].
      const docs = [{ source: "/docs/:slug([a-z0-9-]+).md", destination: "/docs-md/:slug" }];
      if (phase !== PHASE_DEVELOPMENT_SERVER) return docs;
      return [...docs, { source: "/api/:path*", destination: `${apiOrigin}/:path*` }];
    },
  };
}
