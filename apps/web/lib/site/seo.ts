import type { Metadata } from "next";

/**
 * Search and share metadata for the public site (Task 36). One address for canonical links, the sitemap, robots.txt and
 * the structured data: the hosted Jade's. A self-hosted server serves the same pages, and their canonical links point
 * here, so search engines index one copy. When the domain moves, change SITE_URL and nothing else.
 */
export const SITE_URL = "https://jade.yup.fyi";
export const SITE_NAME = "Jade";

/** Search results cut titles near 60 characters and descriptions near 155. */
export const TITLE_MAX = 60;
export const DESCRIPTION_MAX = 155;

/** An absolute address on the site. */
export const absUrl = (path: string) => (path === "/" ? `${SITE_URL}/` : `${SITE_URL}${path}`);

/**
 * A description that fits a search result: the text itself when it fits, otherwise cut at the last clause or word
 * that fits, with an ellipsis. Hand-written descriptions should fit; this keeps a long docs summary from breaking.
 */
export function fitDescription(text: string, max = DESCRIPTION_MAX): string {
  const t = text.replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const room = t.slice(0, max - 1);
  const clause = Math.max(room.lastIndexOf("; "), room.lastIndexOf(", "), room.lastIndexOf(": "));
  const cut = clause > max * 0.6 ? clause : room.lastIndexOf(" ");
  return `${room.slice(0, cut > 0 ? cut : max - 1).replace(/[\s,;:.]+$/, "")}…`;
}

export interface PageMetaInput {
  /** The page's path, such as "/pricing". */
  path: string;
  /** The whole title, as the browser tab and search results show it. */
  title: string;
  description: string;
  /** article for guides and docs; website for the rest. */
  type?: "website" | "article";
  /** The same page as Markdown, for agents (the docs: /docs/<slug>.md). */
  markdown?: string;
}

/**
 * A page's metadata: its title (absolute: no template), description, canonical address, and the OpenGraph and Twitter
 * fields. The share image comes from the segment's opengraph-image file, which Next adds on its own.
 */
export function pageMeta({ path, title, description, type = "website", markdown }: PageMetaInput): Metadata {
  const url = absUrl(path);
  return {
    title: { absolute: title },
    description,
    alternates: { canonical: url, ...(markdown ? { types: { "text/markdown": markdown } } : {}) },
    openGraph: { title, description, url, type, siteName: SITE_NAME, locale: "en_US" },
    twitter: { card: "summary_large_image", title, description },
  };
}
