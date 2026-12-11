import type { Metadata } from "next";
import { DOCS, type DocPage, docHref, docMarkdownHref } from "@/lib/docs/manifest";
import { GUIDES, guideHref } from "./guides";
import { DESCRIPTION_MAX, fitDescription, pageMeta } from "./seo";

export { GUIDES, guideBySlug, guideHref, type Guide } from "./guides";

/**
 * Every public page's title and description, in one place (Task 36): the pages read their metadata from here, and the
 * sitemap and the tests use the same list. Titles stay under 60 characters and descriptions under 155; each is unique.
 * The docs pages come from the docs manifest (docMeta below).
 */

export interface SitePage {
  path: string;
  title: string;
  description: string;
  /** Guides and the comparison read as articles. */
  type?: "website" | "article";
  /** How often it changes, for the sitemap. */
  changeFrequency?: "daily" | "weekly" | "monthly" | "yearly";
  priority?: number;
}

export const SITE_PAGES: SitePage[] = [
  {
    path: "/",
    title: "Jade · Mission control for your coding agents",
    description: "One queue for every coding agent across your repos: claims with leases, project memory people approve, checkpoints to resume from, one screen to supervise.",
    changeFrequency: "weekly",
    priority: 1,
  },
  {
    path: "/product/claims",
    title: "Claims · Jade",
    description: "Agents claim a task with a lease. Every call renews it, no other agent can take it while it is live, and a quiet agent's task goes back to the queue.",
    priority: 0.8,
  },
  {
    path: "/product/memory",
    title: "Memory · Jade",
    description: "A short memory per project that every agent reads first: rules a person approved, decisions, gotchas, facts with review dates. Secrets are refused.",
    priority: 0.8,
  },
  {
    path: "/product/handoff",
    title: "Handoff · Jade",
    description: "Agents save checkpoints as they work: done, next, files. When a session ends, any agent in any tool resumes from it, or you copy the resume prompt.",
    priority: 0.8,
  },
  {
    path: "/product/mission-control",
    title: "Mission control · Jade",
    description: "Every agent on one screen: answer their questions, pause, take back or hand off a task, see loops flagged, and undo a whole run in one click.",
    priority: 0.8,
  },
  {
    path: "/pricing",
    title: "Pricing · Jade",
    description: "Free for one person. Pro for one person with no limits. Team per seat. Agents are never seats. Self-hosting is free.",
    priority: 0.8,
  },
  {
    path: "/security",
    title: "Security · Jade",
    description: "How Jade protects your workspace: hashed keys, server-enforced confirmation, SSRF checks, tenant isolation tests, encrypted secrets and backups.",
    changeFrequency: "monthly",
    priority: 0.6,
  },
  { path: "/status", title: "Status · Jade", description: "Is Jade up right now? A live check of the API and its database, with the deployed version.", changeFrequency: "daily", priority: 0.3 },
  {
    path: "/guides",
    title: "Guides to running coding agents · Jade",
    description: "Plain guides to running several coding agents: avoiding collisions, keeping memory across sessions, resuming after limits, and supervising them.",
    priority: 0.7,
  },
  ...GUIDES.map((g) => ({ path: guideHref(g.slug), title: `${g.title} · Jade`, description: g.description, type: "article" as const, changeFrequency: "monthly" as const, priority: 0.7 })),
  {
    path: "/compare",
    title: "Jade vs Linear, GitHub Issues, Vibe Kanban and others",
    description: "How Jade compares with Linear, GitHub Issues, Vibe Kanban, Task Master, Beads and Backlog.md: what each is built for, and where Jade differs.",
    type: "article",
    changeFrequency: "monthly",
    priority: 0.7,
  },
  {
    path: "/roadmap",
    title: "Roadmap · Jade",
    description: "What is live in Jade today, and what comes next: a Claude Code plugin, answering agents from your phone, proof of done, and live share pages.",
    changeFrequency: "weekly",
    priority: 0.6,
  },
  { path: "/terms", title: "Terms of service · Jade", description: "The terms for using Jade, the hosted service for supervising coding agents.", changeFrequency: "yearly", priority: 0.2 },
  { path: "/privacy", title: "Privacy policy · Jade", description: "What data Jade keeps, who processes it, and how to have it deleted.", changeFrequency: "yearly", priority: 0.2 },
  { path: "/refunds", title: "Cancellation and refund policy · Jade", description: "How to cancel a Jade plan, and when you get your money back.", changeFrequency: "yearly", priority: 0.2 },
  { path: "/contact", title: "Contact us · Jade", description: "How to reach the people behind Jade.", changeFrequency: "yearly", priority: 0.3 },
  { path: "/shipping", title: "Delivery policy · Jade", description: "Jade is a digital service. Access is given online the moment you pay.", changeFrequency: "yearly", priority: 0.2 },
];

export const sitePage = (path: string): SitePage => {
  const p = SITE_PAGES.find((x) => x.path === path);
  if (!p) throw new Error(`no site page ${path}`);
  return p;
};

/** A site page's metadata, from the list above. */
export function siteMeta(path: string): Metadata {
  const p = sitePage(path);
  return pageMeta({ path: p.path, title: p.title, description: p.description, type: p.type });
}

/** A docs page's title and description for search: "<title> · Jade docs", and its summary cut to fit. */
export function docSeo(d: DocPage): { path: string; title: string; description: string } {
  if (d.slug === "index") return { path: "/docs", title: "Jade docs", description: "Mission control for your coding agents. How to use Jade, connect agents, call the API and self-host." };
  return { path: docHref(d.slug), title: `${d.title} · Jade docs`, description: fitDescription(d.description, DESCRIPTION_MAX) };
}

export function docMeta(d: DocPage): Metadata {
  const s = docSeo(d);
  return pageMeta({ ...s, type: "article", markdown: docMarkdownHref(d.slug) });
}

/** Every public address: the site's pages, then the docs. */
export const PUBLIC_PATHS = (): string[] => [...SITE_PAGES.map((p) => p.path), ...DOCS.map((d) => docHref(d.slug))];
