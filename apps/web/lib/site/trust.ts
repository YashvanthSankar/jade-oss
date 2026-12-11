import fs from "node:fs";
import path from "node:path";
import { type Block, parseMarkdown } from "@/lib/docs/markdown";

/** apps/web, whether we run from it (next) or from the repo root (vitest). */
function webRoot(): string {
  const cwd = process.cwd();
  return fs.existsSync(path.join(cwd, "content")) ? cwd : path.join(cwd, "apps", "web");
}

/** A Markdown file under content/, by its path without ".md" ("trust/security", "guides/supervise-coding-agents"). */
export function readContent(rel: string): string {
  return fs.readFileSync(path.join(webRoot(), "content", `${rel}.md`), "utf8");
}

export interface MarkdownPage {
  title: string;
  lead: Block | null;
  body: Block[];
  /** The h2 sections, for the page's table of contents. */
  sections: { id: string; text: string }[];
  markdown: string;
}

/**
 * A site page written in Markdown (the trust pages; Task 36's guides, comparison and roadmap), read at build time like
 * the docs. The # title and the first paragraph come out as the page's title and lead; the rest is the body.
 */
export function loadMarkdownPage(rel: string): MarkdownPage {
  const markdown = readContent(rel);
  const blocks = parseMarkdown(markdown);
  let body = blocks;
  let title = "";
  if (body[0]?.type === "heading" && body[0].depth === 1) {
    title = body[0].text;
    body = body.slice(1);
  }
  const lead = body[0]?.type === "paragraph" ? body[0] : null;
  if (lead) body = body.slice(1);
  const sections = body.flatMap((b) => (b.type === "heading" && b.depth === 2 ? [{ id: b.id, text: b.text }] : []));
  return { title, lead, body, sections, markdown };
}

/** The trust pages' Markdown (content/trust/<name>.md). */
export function loadTrustPage(name: "security"): { title: string; lead: Block | null; body: Block[] } {
  return loadMarkdownPage(`trust/${name}`);
}
