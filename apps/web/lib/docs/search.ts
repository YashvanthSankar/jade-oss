/**
 * The docs' search (Task 20): client-side, over page titles, descriptions and h2/h3 headings. Every word of the
 * query must appear; titles that start with the query rank first, then titles containing it, then headings.
 */

export interface SearchablePage {
  href: string;
  title: string;
  section: string;
  description: string;
  headings: { id: string; text: string; depth: number }[];
}

export interface SearchHit {
  href: string;
  /** The page title, or the heading's text. */
  title: string;
  /** Where it is: the section for a page, the page title for a heading. */
  where: string;
  kind: "page" | "heading";
  score: number;
}

const norm = (s: string) => s.toLowerCase().replace(/[`*]/g, "").replace(/\s+/g, " ").trim();

function score(q: string, words: string[], primary: string, extra: string): number {
  const p = norm(primary);
  const all = `${p} ${norm(extra)}`;
  if (!words.every((w) => all.includes(w))) return 0;
  if (p === q) return 100;
  if (p.startsWith(q)) return 90;
  if (p.split(/[^a-z0-9_]+/).some((w) => w.startsWith(q))) return 75;
  if (p.includes(q)) return 70;
  if (words.every((w) => p.includes(w))) return 55;
  return 25;
}

export function searchDocs(pages: SearchablePage[], query: string, limit = 12): SearchHit[] {
  const q = norm(query);
  if (!q) return pages.map((p) => ({ href: p.href, title: p.title, where: p.section, kind: "page" as const, score: 1 })).slice(0, limit);
  const words = q.split(" ");
  const hits: SearchHit[] = [];
  for (const p of pages) {
    const ps = score(q, words, p.title, `${p.section} ${p.description}`);
    if (ps) hits.push({ href: p.href, title: p.title, where: p.section, kind: "page", score: ps + 5 });
    for (const h of p.headings) {
      const hs = score(q, words, h.text, p.title);
      if (hs) hits.push({ href: `${p.href}#${h.id}`, title: h.text, where: p.title, kind: "heading", score: hs - (h.depth - 2) });
    }
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, limit);
}

/** Splits `text` around the first match of `query` (case-insensitive), for highlighting. */
export function markMatch(text: string, query: string): [string, string, string] {
  const q = query.trim().toLowerCase();
  const i = q ? text.toLowerCase().indexOf(q) : -1;
  if (i < 0) return [text, "", ""];
  return [text.slice(0, i), text.slice(i, i + q.length), text.slice(i + q.length)];
}
