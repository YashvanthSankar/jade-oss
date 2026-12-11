import { blocksText, loadDoc } from "@/lib/docs/content";
import { docBySlug, docHref } from "@/lib/docs/manifest";
import { faqFromBlocks } from "./faq";
import { breadcrumbs, faqPage, howTo, type JsonLd } from "./schema";
import { absUrl } from "./seo";

/** Where each step of "How it works" on Connect your agents is explained, in order. */
export const AGENT_STEP_ANCHORS = ["create-a-key", "connect-claude-code", "tell-the-agent-to-use-it", "the-claim-workflow"];

/**
 * A docs page's structured data (Task 36): its breadcrumbs (Jade › Docs › section › page) on every page; a HowTo on
 * Connect your agents, from its own "How it works" steps; a FAQPage on the FAQ, from its questions.
 */
export function docJsonLd(slug: string): JsonLd[] {
  const d = docBySlug(slug);
  if (!d) return [];
  const trail = [
    { name: "Jade", path: "/" },
    { name: "Docs", path: "/docs" },
  ];
  if (slug !== "index") trail.push({ name: d.title, path: docHref(slug) });
  const out = [breadcrumbs(trail)];
  if (slug === "agents") {
    const doc = loadDoc(slug);
    const at = doc.blocks.findIndex((b) => b.type === "heading" && b.text === "How it works");
    const list = doc.blocks.slice(at + 1).find((b) => b.type === "list");
    if (at >= 0 && list?.type === "list") {
      out.push(
        howTo({
          name: "Connect a coding agent to Jade",
          description: "Give Claude Code, Cursor, Codex or any MCP client a Jade agent key, so it takes the next task, claims it, works, and completes it in the same list you work from.",
          steps: list.items.map((item, i) => ({
            text: blocksText(item).replace(/\s+/g, " ").trim(),
            url: AGENT_STEP_ANCHORS[i] ? absUrl(`${docHref(slug)}#${AGENT_STEP_ANCHORS[i]}`) : undefined,
          })),
        }),
      );
    }
  }
  if (slug === "faq") out.push(faqPage(faqFromBlocks(loadDoc(slug).blocks)));
  return out;
}


