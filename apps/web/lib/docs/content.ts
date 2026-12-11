import fs from "node:fs";
import path from "node:path";
import { DOCS, type DocPage, SECTIONS, docBySlug, docHref, docMarkdownHref } from "./manifest";
import { GUIDES, guideHref } from "@/lib/site/guides";
import { JADECTL, PLUGIN } from "@/lib/site/links";
import { type Block, outline, parseMarkdown, plainText } from "./markdown";

/**
 * Reads the docs' Markdown (content/docs/<slug>.md) on the server. The docs pages, the .md routes and the
 * llms.txt routes are all prerendered at build time, so these reads happen during `next build` (and per
 * request under `next dev`); the built server needs no content files.
 */

/** apps/web, whether we run from it (next) or from the repo root (vitest). */
function webRoot(): string {
  const cwd = process.cwd();
  return fs.existsSync(path.join(cwd, "content", "docs")) ? cwd : path.join(cwd, "apps", "web");
}

export const docsDir = () => path.join(webRoot(), "content", "docs");

export function readDoc(slug: string): string {
  if (!docBySlug(slug)) throw new Error(`unknown doc: ${slug}`);
  return fs.readFileSync(path.join(docsDir(), `${slug}.md`), "utf8");
}

export interface LoadedDoc extends DocPage {
  markdown: string;
  blocks: Block[];
  /** The page without its # title, which the page header shows itself. */
  body: Block[];
  /** The first paragraph, shown as the lead. */
  lead: Block | null;
  toc: { id: string; text: string; depth: number }[];
}

export function loadDoc(slug: string): LoadedDoc {
  const page = docBySlug(slug)!;
  const markdown = readDoc(slug);
  const blocks = parseMarkdown(markdown);
  let body = blocks;
  if (body[0]?.type === "heading" && body[0].depth === 1) body = body.slice(1);
  const lead = body[0]?.type === "paragraph" ? body[0] : null;
  if (lead) body = body.slice(1);
  // A long reference (the REST API) lists only its sections; the rest list sections and their parts.
  const all = outline(blocks);
  const toc = all.length > 28 ? all.filter((h) => h.depth === 2) : all;
  return { ...page, markdown, blocks, body, lead, toc };
}

export interface SearchEntry {
  slug: string;
  href: string;
  title: string;
  section: string;
  description: string;
  headings: { id: string; text: string; depth: number }[];
}

/** What the search box looks through: page titles, descriptions and their h2/h3 headings. */
export function searchIndex(): SearchEntry[] {
  return DOCS.map((d) => {
    const doc = loadDoc(d.slug);
    return { slug: d.slug, href: docHref(d.slug), title: d.title, section: d.section, description: d.description, headings: outline(doc.blocks) };
  });
}

/** Strips the trailing slash so `${origin}/docs` is clean. */
const clean = (origin: string) => origin.replace(/\/+$/, "");

/**
 * /llms.txt (llmstxt.org): a title, a one-paragraph summary, how to read the docs, then every page's Markdown
 * address with one line about it, section by section.
 */
export function llmsTxt(origin: string): string {
  const o = clean(origin);
  const lines = [
    "# Jade",
    "",
    "> Jade is mission control for coding agents: one queue across repos, claims with leases, governed memory, checkpoints and handoff, and a screen to supervise them. People add tasks in plain words; agents connect with a scoped key over MCP or REST, take the next task, claim it, add notes and complete it. If an agent needs a project its key can't see, it asks the person, who widens the key in place (Agents → Edit) or makes it a key for all their projects, including future ones. Every change is logged and can be undone.",
    "",
    `Every page below is plain Markdown. The same pages are at ${o}/docs for people. All of them in one file: ${o}/llms-full.txt. The REST API as OpenAPI 3.1: ${o}/openapi.json. If you are an AI agent about to work on tasks, start with the Agent quickstart.`,
    "",
    `To connect every coding agent on a machine, a person runs \`npx jadectl connect\` once and approves it in the browser. After that, agents work without a person from their shell: \`jadectl next\` (claim the next task), \`jadectl progress "<text>"\`, \`jadectl checkpoint --done … --next …\`, \`jadectl ask "<question>"\`, \`jadectl done\`, \`jadectl status\` and \`jadectl live\` (a link the person watches). Every command has --json; exit code 2 means a person is needed. See ${o}${docMarkdownHref("agent-guide")}.`,
  ];
  lines.push(...productLines(o));
  for (const section of SECTIONS) {
    const pages = DOCS.filter((d) => d.section === section);
    if (!pages.length) continue;
    lines.push("", `## ${section}`, "");
    for (const p of pages) lines.push(`- [${p.title}](${o}${docMarkdownHref(p.slug)}): ${p.description}`);
  }
  lines.push("", "## Optional", "", `- [OpenAPI document](${o}/openapi.json): every REST route, built from the server's own request schemas.`, `- [Full docs](${o}/llms-full.txt): every page above, in one file.`);
  return `${lines.join("\n")}\n`;
}

/**
 * What llms.txt says about the product itself (Task 36), before the docs index: who it is for, the problems in the words
 * people use, what is live, how to connect, pricing, and what is planned, clearly apart. No headings here (llmstxt.org
 * keeps H2s for link lists), then the guides and the site's pages as links.
 */
function productLines(o: string): string[] {
  return [
    "",
    "Who it is for: developers who run several coding agents at once (Claude Code, Codex, Cursor or any MCP client), across one or more repos, alone or in a small team.",
    "",
    "Problems it solves, in the words people use:",
    "",
    '- "Two Claude Code agents edited the same file" / "two agents took the same task": agents claim a task before starting; a live claim is never offered to another agent. Each claim has a lease (2 hours by default, 15 minutes to 1 day) renewed by every call; when it runs out the task returns to the queue.',
    '- "My agent forgot what we decided": each project keeps a memory (rules, decisions, gotchas, where things are, facts, open questions) sent with every task. Agents add to it with `remember`; only people make rules; secrets are refused.',
    '- "The session ran out mid-task": agents save checkpoints (done, next, files, decisions); the next agent in any tool calls `resume_task` and continues from "Next".',
    '- "How do I watch several coding agents?": mission control shows every agent\'s run live (repo, branch, current step, questions, quiet and looping runs), with answer, pause, take back, hand off and undo a whole run.',
    "",
    `Connect an agent: fastest is \`npx jadectl connect\` (or \`npm install -g jadectl\`), which sets up Claude Code, Codex and Cursor with one browser approval. jadectl is open source (MIT): ${JADECTL.npm} and ${JADECTL.repo}. By hand: create a key in Settings → Agents & keys, then \`claude mcp add --transport http jade ${o}/mcp --header "Authorization: Bearer jade_live_…"\` (Cursor, Codex and other clients: the same URL and Bearer header). REST: ${o}/api/v1 with the same key.`,
    "",
    "Pricing (hosted, INR): Free (one person, 3 projects, 2 agent keys), Pro ₹999 a month, Team ₹799 a seat a month; founder price ₹499 for the first 10 paying workspaces. Agents are never seats. Self-hosting is free.",
    "",
    `Claude Code plugin (open source, MIT, v${PLUGIN.version}): \`${PLUGIN.addCommand}\` then \`${PLUGIN.installCommand}\`. Every session starts with a ranked brief for the task the agent holds; progress and checkpoints are saved automatically; secrets are redacted and transcripts never leave the machine. Source: ${PLUGIN.repo}. Docs: ${o}${docMarkdownHref("claude-code-plugin")}.`,
    "",
    "Coming next, not available yet: answering agents from your phone (Telegram, Slack, push), proof of done through a GitHub App, read-only live share pages.",
    "",
    "## Guides and overview",
    "",
    `- [Overview for AI assistants](${o}/llms-full.txt): what Jade is, every live feature with its commands and endpoints, setup per client, pricing, self-hosting, roadmap and FAQ, then every guide and docs page.`,
    ...GUIDES.map((g) => `- [${g.title}](${o}${guideHref(g.slug)}): ${g.description}`),
    `- [Jade compared with other tools](${o}/compare): Linear, GitHub Issues, Vibe Kanban, Task Master, Beads and Backlog.md; what each is built for and where Jade differs.`,
    `- [Roadmap](${o}/roadmap): what is live, and what comes next.`,
    `- [Pricing](${o}/pricing): Free, Pro, Team and self-hosting.`,
  ];
}

/** A Markdown file under content/ with {{origin}} and {{site}} set to this server's address. */
function contentMd(rel: string, o: string): string {
  return fs.readFileSync(path.join(webRoot(), "content", `${rel}.md`), "utf8").replaceAll("{{origin}}", o).replaceAll("{{site}}", o).trim();
}

/**
 * /llms-full.txt: the product overview (Task 36), the guides, the comparison and the roadmap, then every docs page's
 * Markdown in reading order, each headed by its address.
 */
export function llmsFullTxt(origin: string): string {
  const o = clean(origin);
  const site = [
    `<!-- ${o}/llms-full.txt -->\n\n${contentMd("llms/overview", o)}\n`,
    ...GUIDES.map((g) => `<!-- ${o}${guideHref(g.slug)} -->\n\n${contentMd(`guides/${g.slug}`, o)}\n`),
    `<!-- ${o}/compare -->\n\n${contentMd("pages/compare", o)}\n`,
    `<!-- ${o}/roadmap -->\n\n${contentMd("pages/roadmap", o)}\n`,
  ];
  const parts = DOCS.map((d) => `<!-- ${o}${docMarkdownHref(d.slug)} -->\n\n${readDoc(d.slug).trim()}\n`);
  return `# Jade docs\n\n> Everything about Jade for AI assistants: an overview, the guides, the comparison and the roadmap, then every page of the docs in reading order. Each part starts with its address. Index: ${o}/llms.txt\n\n${[...site, ...parts].join("\n---\n\n")}`;
}

/** Plain text of a block list (for tests and the banned-words check). */
export function blocksText(blocks: Block[]): string {
  return blocks
    .map((b) => {
      switch (b.type) {
        case "heading":
        case "paragraph":
          return plainText(b.children);
        case "code":
          return b.value;
        case "table":
          return [b.head, ...b.rows].map((r) => r.map(plainText).join(" ")).join("\n");
        case "list":
          return b.items.map(blocksText).join("\n");
        case "quote":
        case "callout":
          return blocksText(b.children);
        default:
          return "";
      }
    })
    .join("\n");
}
