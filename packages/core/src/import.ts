import { z } from "zod";
import { claudeMdLineHash } from "./brief.ts";
import { globProblem } from "./glob.ts";
import { type MemoryKind, oneLine, secretKind } from "./memory.ts";

/**
 * The cold-start import (Notebook): facts a client (jadectl import) gathers from a repo — the README, CLAUDE.md /
 * AGENTS.md line hashes, recent commit subjects, TODO/FIXME lines, package scripts, top-level folders, recent PR titles —
 * turned into a project Overview, an Architecture note ("where things are"), a few memory facts and the CLAUDE.md dedupe
 * list, so a day-1 brief is useful with no history. Pure and deterministic: no AI. Everything is data from the repo:
 * flattened, capped, stripped of HTML and the brief's fence, and anything that looks like a secret is dropped.
 */

const hash = z.string().regex(/^[0-9a-f]{1,16}$/);
export const RepoImport = z
  .object({
    repo: z.string().trim().max(100).optional(),
    /** The README's start (the server keeps about 1,200 characters of prose). */
    readme: z.string().max(20_000).optional(),
    /** CLAUDE.md / AGENTS.md line hashes (claudeMdLineHash). */
    claudeMd: z.array(hash).max(5000).optional(),
    /** Or the lines themselves: hashed by the server, never stored. */
    instructions: z.array(z.string().max(2000)).max(2000).optional(),
    commits: z.array(z.object({ subject: z.string().max(500), date: z.string().max(40).optional() }).strict()).max(50).optional(),
    todos: z.array(z.object({ path: z.string().min(1).max(300), line: z.number().int().min(1).max(10_000_000).optional(), text: z.string().max(1000) }).strict()).max(200).optional(),
    scripts: z.record(z.string().max(100), z.string().max(1000)).optional(),
    folders: z.array(z.string().max(200)).max(200).optional(),
    prs: z.array(z.object({ number: z.number().int().min(1).optional(), title: z.string().max(300), date: z.string().max(40).optional() }).strict()).max(30).optional(),
    /** Show what would change; write nothing. */
    dryRun: z.boolean().optional(),
  })
  .strict();
export type RepoImport = z.infer<typeof RepoImport>;

export interface ImportFact {
  /** Stable per project: layout, scripts, commits, prs, todo:<path>. A re-import updates the fact with the same key. */
  key: string;
  kind: MemoryKind;
  text: string;
  paths: string[];
}
export interface ImportPlan {
  overview: string | null;
  architecture: string | null;
  facts: ImportFact[];
  claudeMd: string[];
  skipped: { what: string; reason: string }[];
  counts: Record<string, number>;
}

/** Paths a client must never read or send: env files, keys, credentials. The server drops them too. */
export const SECRET_PATH = /(^|\/)(\.env(\.[^/]*)?|\.npmrc|\.netrc|\.pgpass|id_[a-z0-9]+|[^/]*\.(pem|key|p12|pfx|keystore|jks)|credentials?(\.[^/]*)?|secrets?(\.[^/]*)?|\.aws\/[^/]*|\.ssh\/[^/]*)$/i;

const MAX_FACT = 500;
const MAX_TODO_FILES = 30;
const cap = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
/** One line of repo text as data: no HTML tags, no markdown images or badges, no brief fence, one line. */
const clean = (s: string) =>
  oneLine(
    s
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/<\/?[a-z][^>]*>/gi, " ")
      .replace(/<(\s*\/?\s*jade)/gi, "‹$1"),
  );

/** The README's title and first prose paragraphs, about `max` characters. Headings, badges, code and tables are skipped. */
export function readmeExcerpt(md: string, max = 1200): string {
  const paras: string[] = [];
  let cur: string[] = [];
  let fence = false;
  let title = "";
  const flush = () => {
    const t = clean(cur.join(" "));
    cur = [];
    if (t.length >= 20) paras.push(t);
  };
  for (const raw of md.replace(/\r\n?/g, "\n").split("\n")) {
    if (/^\s*(```|~~~)/.test(raw)) {
      flush();
      fence = !fence;
      continue;
    }
    if (fence) continue;
    const h = /^\s{0,3}#{1,6}\s+(.*)$/.exec(raw);
    if (h) {
      flush();
      if (!title) title = clean(h[1]!);
      continue;
    }
    if (!raw.trim() || /^\s*(\||>|<|\[!\[|!\[|---|===)/.test(raw)) {
      flush();
      continue;
    }
    cur.push(raw.trim().replace(/^[-*+]\s+/, ""));
  }
  flush();
  let out = title && !paras[0]?.toLowerCase().startsWith(title.toLowerCase()) ? `${title}. ` : "";
  for (const p of paras) {
    if (out.length + p.length > max && out.length > 0) break;
    out += `${p} `;
  }
  return cap(out.trim(), max);
}

const listCapped = (items: string[], head: string, max = MAX_FACT): string => {
  let out = head;
  let n = 0;
  for (const it of items) {
    const piece = `${n ? "; " : ""}${it}`;
    if (out.length + piece.length + 1 > max) {
      out += `; +${items.length - n} more`;
      break;
    }
    out += piece;
    n++;
  }
  return cap(`${out}.`, max);
};

/** The import plan for a repo's facts: what the project page and memory will say. Pure and deterministic. */
export function buildImport(input: RepoImport): ImportPlan {
  const skipped: ImportPlan["skipped"] = [];
  const keep = (what: string, text: string): boolean => {
    const k = secretKind(text);
    if (k) skipped.push({ what, reason: `looks like a secret (${k})` });
    return !k;
  };
  const repo = clean(input.repo ?? "").slice(0, 100);

  const readme = input.readme ? readmeExcerpt(input.readme) : "";
  const readmeOk = readme && keep("readme", readme) ? readme : "";
  const commits = (input.commits ?? [])
    .map((c) => ({ subject: cap(clean(c.subject), 160), date: /^\d{4}-\d{2}-\d{2}/.exec(c.date ?? "")?.[0] ?? null }))
    .filter((c) => c.subject && keep("commit", c.subject))
    .slice(0, 50);
  const prs = (input.prs ?? []).map((p) => ({ n: p.number ?? null, title: cap(clean(p.title), 160) })).filter((p) => p.title && keep("pull request", p.title)).slice(0, 30);
  const folders = [...new Set((input.folders ?? []).map((f) => clean(f).replace(/^\.?\/+/, "").replace(/\/+$/, "")).filter((f) => f && !f.includes("/") && !f.startsWith(".")))].sort().slice(0, 60);
  const scripts = Object.entries(input.scripts ?? {})
    .map(([k, v]) => [clean(k).slice(0, 60), cap(clean(v), 120)] as const)
    .filter(([k, v]) => k && v && keep(`script ${k}`, v))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .slice(0, 50);
  const todoByPath = new Map<string, string[]>();
  for (const t of input.todos ?? []) {
    const path = t.path.trim().replace(/^\.?\/+/, "");
    if (SECRET_PATH.test(path)) {
      skipped.push({ what: `todo in ${cap(path, 80)}`, reason: "a secret file" });
      continue;
    }
    // The file becomes the fact's path glob: it must be a usable one (glob.ts).
    if (globProblem(path)) {
      skipped.push({ what: `todo in ${cap(path, 80)}`, reason: "a path Jade can't use as a glob" });
      continue;
    }
    const text = cap(clean(t.text).replace(/^.*?\b(TODO|FIXME|XXX|HACK)\b[:\s-]*/i, "$1: "), 200);
    if (!text || !keep(`todo in ${cap(path, 80)}`, text)) continue;
    const list = todoByPath.get(path) ?? [];
    list.push(t.line ? `L${t.line} ${text}` : text);
    todoByPath.set(path, list);
  }
  const claudeMd = [...new Set([...(input.claudeMd ?? []), ...(input.instructions ?? []).filter((l) => l.trim()).map(claudeMdLineHash)])].slice(0, 5000);

  const facts: ImportFact[] = [];
  if (folders.length) facts.push({ key: "layout", kind: "where", text: listCapped(folders.map((f) => `${f}/`), "Top-level folders: "), paths: [] });
  if (scripts.length) facts.push({ key: "scripts", kind: "where", text: listCapped(scripts.map(([k, v]) => `${k} (${v})`), "Package scripts: "), paths: [] });
  if (commits.length) facts.push({ key: "commits", kind: "fact", text: listCapped(commits.map((c) => `${c.date ? `${c.date} ` : ""}${c.subject}`), "Recent commits, newest first: "), paths: [] });
  if (prs.length) facts.push({ key: "prs", kind: "fact", text: listCapped(prs.map((p) => `${p.n ? `#${p.n} ` : ""}${p.title}`), "Recent pull requests: "), paths: [] });
  const todoPaths = [...todoByPath.keys()].sort().slice(0, MAX_TODO_FILES);
  for (const p of todoPaths) facts.push({ key: `todo:${p}`, kind: "fact", text: listCapped(todoByPath.get(p)!, `Open in ${cap(p, 200)}: `), paths: [p] });
  if (todoByPath.size > MAX_TODO_FILES) skipped.push({ what: `${todoByPath.size - MAX_TODO_FILES} more files with TODOs`, reason: `only the first ${MAX_TODO_FILES} files are kept` });

  const overviewLines = [`From the repo${repo ? ` ${repo}` : ""} (imported; check it).`];
  if (readmeOk) overviewLines.push(readmeOk);
  if (commits.length) overviewLines.push(cap(`Recent work: ${commits.slice(0, 5).map((c) => c.subject).join("; ")}.`, 600));
  const overview = readmeOk || commits.length ? cap(overviewLines.join("\n"), 2000) : null;

  const arch: string[] = [];
  if (folders.length) arch.push(cap(`Top-level folders: ${folders.map((f) => `${f}/`).join(", ")}.`, 1200));
  if (scripts.length) arch.push(cap(`Commands: ${scripts.map(([k, v]) => `${k}: ${v}`).join("; ")}.`, 1600));
  if (todoByPath.size) arch.push(`Open TODO/FIXME lines in ${todoByPath.size} ${todoByPath.size === 1 ? "file" : "files"} (in project memory).`);
  const architecture = arch.length ? cap(["Where things are (from the repo):", ...arch].join("\n"), 4000) : null;

  return {
    overview,
    architecture,
    facts,
    claudeMd,
    skipped,
    counts: { commits: commits.length, todos: [...todoByPath.values()].reduce((s, l) => s + l.length, 0), scripts: scripts.length, folders: folders.length, prs: prs.length, claudeMd: claudeMd.length },
  };
}
