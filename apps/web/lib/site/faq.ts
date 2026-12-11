import { blocksText } from "@/lib/docs/content";
import type { Block } from "@/lib/docs/markdown";

/**
 * Questions and answers from a Markdown page, for FAQPage structured data (Task 36): every h3 is a question, and the
 * blocks after it, up to the next heading, are its answer as plain text. With `section`, only the h3s under the h2 of
 * that title.
 */
export function faqFromBlocks(blocks: Block[], section?: string): { q: string; a: string }[] {
  const out: { q: string; a: string }[] = [];
  let inSection = section === undefined;
  let current: { q: string; body: Block[] } | null = null;
  const flush = () => {
    if (current) {
      const a = blocksText(current.body).replace(/\s+/g, " ").trim();
      if (a) out.push({ q: current.q, a });
    }
    current = null;
  };
  for (const b of blocks) {
    if (b.type === "heading" && b.depth <= 2) {
      flush();
      if (section !== undefined) inSection = b.depth === 2 && b.text === section;
      continue;
    }
    if (!inSection) continue;
    if (b.type === "heading" && b.depth === 3) {
      flush();
      current = { q: b.text, body: [] };
      continue;
    }
    if (b.type === "heading") {
      flush();
      continue;
    }
    (current as { q: string; body: Block[] } | null)?.body.push(b);
  }
  flush();
  return out;
}
