/**
 * A small Markdown reader for the docs (Task 20). It covers exactly what the docs use, the GitHub-flavoured way:
 * ATX headings, paragraphs, fenced code, pipe tables (with `\|` inside cells), nested lists, blockquotes and
 * `> [!NOTE]` style callouts, rules; inline code, links, **strong** and *emphasis*. It returns a plain tree that
 * the renderer turns into React elements, so no HTML string is ever built from the content.
 */

export type Inline =
  | { type: "text"; value: string }
  | { type: "code"; value: string }
  | { type: "strong"; children: Inline[] }
  | { type: "em"; children: Inline[] }
  | { type: "link"; href: string; children: Inline[] };

export type CalloutKind = "note" | "tip" | "warning";

export type Block =
  | { type: "heading"; depth: number; id: string; text: string; children: Inline[] }
  | { type: "paragraph"; children: Inline[] }
  | { type: "code"; lang: string; value: string }
  | { type: "table"; align: ("left" | "center" | "right" | null)[]; head: Inline[][]; rows: Inline[][][] }
  | { type: "list"; ordered: boolean; start: number; items: Block[][] }
  | { type: "quote"; children: Block[] }
  | { type: "callout"; kind: CalloutKind; children: Block[] }
  | { type: "rule" };

/* ---------- inline ---------- */

/** The text of inline content, without markup (heading ids, search, the table of contents). */
export function plainText(nodes: Inline[]): string {
  return nodes.map((n) => (n.type === "text" || n.type === "code" ? n.value : plainText(n.children))).join("");
}

export function parseInline(src: string): Inline[] {
  const out: Inline[] = [];
  let text = "";
  const flush = () => {
    if (text) out.push({ type: "text", value: text });
    text = "";
  };
  let i = 0;
  while (i < src.length) {
    const ch = src[i]!;
    if (ch === "\\" && i + 1 < src.length && /[\\`*_[\]()#|!>-]/.test(src[i + 1]!)) {
      text += src[i + 1];
      i += 2;
      continue;
    }
    if (ch === "`") {
      let n = 1;
      while (src[i + n] === "`") n++;
      const fence = "`".repeat(n);
      const end = src.indexOf(fence, i + n);
      if (end > 0) {
        flush();
        let value = src.slice(i + n, end);
        if (value.startsWith(" ") && value.endsWith(" ") && value.trim()) value = value.slice(1, -1);
        out.push({ type: "code", value });
        i = end + n;
        continue;
      }
    }
    if (ch === "[") {
      const close = matching(src, i, "[", "]");
      if (close > 0 && src[close + 1] === "(") {
        const paren = matching(src, close + 1, "(", ")");
        if (paren > 0) {
          flush();
          out.push({ type: "link", href: src.slice(close + 2, paren).trim(), children: parseInline(src.slice(i + 1, close)) });
          i = paren + 1;
          continue;
        }
      }
    }
    if (ch === "*" && src[i + 1] === "*") {
      const end = src.indexOf("**", i + 2);
      if (end > i + 2) {
        flush();
        out.push({ type: "strong", children: parseInline(src.slice(i + 2, end)) });
        i = end + 2;
        continue;
      }
    }
    if (ch === "*" && src[i + 1] !== " " && src[i + 1] !== "*") {
      const end = src.indexOf("*", i + 1);
      if (end > i + 1 && src[end - 1] !== " ") {
        flush();
        out.push({ type: "em", children: parseInline(src.slice(i + 1, end)) });
        i = end + 1;
        continue;
      }
    }
    text += ch;
    i++;
  }
  flush();
  return out;
}

/** The index of the bracket that closes the one at `open`, skipping code spans; -1 if none. */
function matching(src: string, open: number, a: string, b: string): number {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === "\\") {
      i++;
      continue;
    }
    if (c === "`") {
      const end = src.indexOf("`", i + 1);
      if (end > 0) i = end;
      continue;
    }
    if (c === a) depth++;
    else if (c === b && --depth === 0) return i;
  }
  return -1;
}

/* ---------- blocks ---------- */

/** GitHub-style anchor: lower case, markup dropped, spaces to dashes, only letters, digits, - and _. */
export function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[`*]/g, "")
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .trim()
    .replace(/\s+/g, "-");
}

const FENCE = /^(\s*)(`{3,})\s*([\w+-]*)\s*$/;
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const BULLET = /^(\s*)([-*])\s+(.*)$/;
const ORDERED = /^(\s*)(\d+)[.)]\s+(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const RULE = /^\s*(-{3,}|\*{3,})\s*$/;
const CALLOUT = /^\[!(NOTE|TIP|WARNING|IMPORTANT|CAUTION)\]\s*$/i;

const indentOf = (line: string) => line.length - line.trimStart().length;
const isBlank = (line: string) => line.trim() === "";

/** Splits a table row on unescaped pipes; `\|` inside a cell (even in code) stays a pipe. */
export function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  const cells: string[] = [];
  let cur = "";
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "\\" && s[i + 1] === "|") {
      cur += "|";
      i++;
    } else if (s[i] === "|") {
      cells.push(cur.trim());
      cur = "";
    } else cur += s[i];
  }
  cells.push(cur.trim());
  return cells;
}

interface Ctx {
  ids: Map<string, number>;
}

export function parseMarkdown(src: string): Block[] {
  return parseBlocks(src.replace(/\r\n?/g, "\n").split("\n"), { ids: new Map() });
}

function startsBlock(line: string): boolean {
  return HEADING.test(line) || FENCE.test(line) || /^\s*>/.test(line) || BULLET.test(line) || ORDERED.test(line) || RULE.test(line) || /^\s*\|/.test(line);
}

function parseBlocks(lines: string[], ctx: Ctx): Block[] {
  const out: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (isBlank(line)) {
      i++;
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence) {
      const [, pad, ticks, lang] = fence;
      const body: string[] = [];
      i++;
      while (i < lines.length && !new RegExp(`^\\s*${ticks}\\s*$`).test(lines[i]!)) {
        const l = lines[i]!;
        body.push(l.startsWith(pad!) ? l.slice(pad!.length) : l.trimStart());
        i++;
      }
      i++; // the closing fence
      out.push({ type: "code", lang: (lang || "text").toLowerCase(), value: body.join("\n") });
      continue;
    }

    const h = HEADING.exec(line);
    if (h) {
      const children = parseInline(h[2]!);
      const text = plainText(children);
      const base = slugify(text) || "section";
      const n = ctx.ids.get(base) ?? 0;
      ctx.ids.set(base, n + 1);
      out.push({ type: "heading", depth: h[1]!.length, id: n ? `${base}-${n}` : base, text, children });
      i++;
      continue;
    }

    if (RULE.test(line)) {
      out.push({ type: "rule" });
      i++;
      continue;
    }

    if (/^\s*>/.test(line)) {
      const body: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i]!)) {
        body.push(lines[i]!.replace(/^\s*>\s?/, ""));
        i++;
      }
      const m = CALLOUT.exec(body[0] ?? "");
      if (m) {
        const k = m[1]!.toLowerCase();
        out.push({ type: "callout", kind: k === "tip" ? "tip" : k === "note" || k === "important" ? "note" : "warning", children: parseBlocks(body.slice(1), ctx) });
      } else out.push({ type: "quote", children: parseBlocks(body, ctx) });
      continue;
    }

    if (/^\s*\|/.test(line) && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]!)) {
      const head = splitRow(line);
      const align = splitRow(lines[i + 1]!).map((c) => (c.startsWith(":") && c.endsWith(":") ? "center" : c.endsWith(":") ? "right" : c.startsWith(":") ? "left" : null));
      const rows: Inline[][][] = [];
      i += 2;
      while (i < lines.length && /^\s*\|/.test(lines[i]!)) {
        const cells = splitRow(lines[i]!);
        while (cells.length < head.length) cells.push("");
        rows.push(cells.slice(0, head.length).map(parseInline));
        i++;
      }
      out.push({ type: "table", align, head: head.map(parseInline), rows });
      continue;
    }

    const bullet = BULLET.exec(line);
    const ordered = ORDERED.exec(line);
    if (bullet || ordered) {
      const [list, next] = parseList(lines, i, ctx);
      out.push(list);
      i = next;
      continue;
    }

    const para: string[] = [];
    while (i < lines.length && !isBlank(lines[i]!) && (para.length === 0 || !startsBlock(lines[i]!))) {
      para.push(lines[i]!.trim());
      i++;
    }
    out.push({ type: "paragraph", children: parseInline(para.join(" ")) });
  }
  return out;
}

/** One list from `start`: its items (each parsed as blocks, nested lists included) and the next line index. */
function parseList(lines: string[], start: number, ctx: Ctx): [Block, number] {
  const first = lines[start]!;
  const ordered = !BULLET.test(first);
  const baseIndent = indentOf(first);
  const marker = (l: string) => {
    const m = ordered ? ORDERED.exec(l) : BULLET.exec(l);
    return m && indentOf(l) === baseIndent ? m : null;
  };
  const items: Block[][] = [];
  let startNum = 1;
  let i = start;
  while (i < lines.length) {
    const m = marker(lines[i]!);
    if (!m) break;
    if (items.length === 0 && ordered) startNum = Number(m[2]);
    const contentIndent = lines[i]!.length - m[3]!.length;
    const body = [m[3]!];
    i++;
    while (i < lines.length) {
      const l = lines[i]!;
      if (isBlank(l)) {
        // A blank line continues the item only if what follows is indented under it.
        let j = i + 1;
        while (j < lines.length && isBlank(lines[j]!)) j++;
        if (j < lines.length && indentOf(lines[j]!) >= contentIndent) {
          for (; i < j; i++) body.push("");
          continue;
        }
        break;
      }
      if (indentOf(l) >= contentIndent) body.push(l.slice(contentIndent));
      else if (indentOf(l) > baseIndent) body.push(l.trimStart());
      else if (marker(l) || startsBlock(l)) break;
      else body.push(l.trim()); // a lazy continuation line
      i++;
    }
    items.push(parseBlocks(body, ctx));
    // Blank lines between items of the same list.
    let j = i;
    while (j < lines.length && isBlank(lines[j]!)) j++;
    if (j < lines.length && marker(lines[j]!)) i = j;
    else break;
  }
  return [{ type: "list", ordered, start: startNum, items }, i];
}

/** h2 and h3 headings, for "On this page". */
export function outline(blocks: Block[]): { id: string; text: string; depth: number }[] {
  return blocks.flatMap((b) => (b.type === "heading" && (b.depth === 2 || b.depth === 3) ? [{ id: b.id, text: b.text, depth: b.depth }] : []));
}

/** Every heading id on the page (anchors that links may point to). */
export function anchors(blocks: Block[]): Set<string> {
  const ids = new Set<string>();
  const walk = (bs: Block[]) => {
    for (const b of bs) {
      if (b.type === "heading") ids.add(b.id);
      if (b.type === "quote" || b.type === "callout") walk(b.children);
      if (b.type === "list") b.items.forEach(walk);
    }
  };
  walk(blocks);
  return ids;
}

/** Every link target in the page. */
export function links(blocks: Block[]): string[] {
  const out: string[] = [];
  const inl = (ns: Inline[]) => {
    for (const n of ns) {
      if (n.type === "link") out.push(n.href);
      if (n.type === "link" || n.type === "strong" || n.type === "em") inl(n.children);
    }
  };
  const walk = (bs: Block[]) => {
    for (const b of bs) {
      if (b.type === "heading" || b.type === "paragraph") inl(b.children);
      if (b.type === "table") [b.head, ...b.rows].forEach((r) => r.forEach(inl));
      if (b.type === "quote" || b.type === "callout") walk(b.children);
      if (b.type === "list") b.items.forEach(walk);
    }
  };
  walk(blocks);
  return out;
}
