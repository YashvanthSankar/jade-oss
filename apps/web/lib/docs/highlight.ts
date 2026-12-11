/**
 * Quiet syntax colouring for the docs' code blocks (Task 20): comments, strings, keywords, numbers, JSON keys,
 * shell flags and variables. A small scanner per language family; anything it doesn't know stays plain text.
 * Returns tokens; the renderer wraps them in spans. Never builds HTML.
 */

export type TokenKind = "plain" | "comment" | "string" | "keyword" | "number" | "property" | "variable" | "command" | "punct";
export interface Token {
  kind: TokenKind;
  text: string;
}

const JS_KEYWORDS = new Set(
  "import export from const let var function return if else for of in new await async true false null undefined typeof class extends try catch throw while do switch case break continue default this".split(" "),
);
const PY_KEYWORDS = new Set("import from def return if elif else for in not and or is None True False with as class try except raise while pass lambda async await".split(" "));
const SH_COMMANDS = new Set(
  "curl export cd ssh git claude codex npx npm node docker infra/deploy.sh bash ufw cat echo dc python pip".split(" "),
);

export const LANG_LABEL: Record<string, string> = {
  bash: "Terminal",
  sh: "Terminal",
  shell: "Terminal",
  json: "JSON",
  js: "JavaScript",
  javascript: "JavaScript",
  ts: "TypeScript",
  typescript: "TypeScript",
  python: "Python",
  py: "Python",
  toml: "TOML",
  http: "HTTP",
  markdown: "Markdown",
  md: "Markdown",
  text: "",
};

type Family = "js" | "py" | "sh" | "json" | "toml" | "http" | "plain";

function familyOf(lang: string): Family {
  if (["js", "javascript", "ts", "typescript", "mjs"].includes(lang)) return "js";
  if (["py", "python"].includes(lang)) return "py";
  if (["bash", "sh", "shell", "zsh"].includes(lang)) return "sh";
  if (lang === "json") return "json";
  if (lang === "toml") return "toml";
  if (lang === "http") return "http";
  return "plain";
}

function push(out: Token[], kind: TokenKind, text: string) {
  if (!text) return;
  const last = out[out.length - 1];
  if (last && last.kind === kind) last.text += text;
  else out.push({ kind, text });
}

/** A quoted string starting at `i` (handles backslash escapes); returns its end index (exclusive). */
function stringEnd(src: string, i: number, q: string): number {
  let j = i + 1;
  while (j < src.length && src[j] !== q) {
    if (src[j] === "\\") j++;
    if (q !== "`" && src[j] === "\n") return j;
    j++;
  }
  return Math.min(j + 1, src.length);
}

export function highlight(code: string, lang: string): Token[] {
  const fam = familyOf(lang);
  if (fam === "plain") return [{ kind: "plain", text: code }];
  if (fam === "http") return highlightHttp(code);
  const out: Token[] = [];
  let i = 0;
  let lineStart = true;
  while (i < code.length) {
    const ch = code[i]!;
    const rest = code.slice(i);
    if (ch === "\n") {
      push(out, "plain", ch);
      i++;
      lineStart = true;
      continue;
    }
    // Comments.
    if ((fam === "js" && rest.startsWith("//")) || ((fam === "py" || fam === "sh" || fam === "toml") && ch === "#" && (i === 0 || /\s/.test(code[i - 1]!)))) {
      const end = code.indexOf("\n", i);
      push(out, "comment", code.slice(i, end < 0 ? code.length : end));
      i = end < 0 ? code.length : end;
      continue;
    }
    if (fam === "js" && rest.startsWith("/*")) {
      const end = code.indexOf("*/", i + 2);
      const stop = end < 0 ? code.length : end + 2;
      push(out, "comment", code.slice(i, stop));
      i = stop;
      continue;
    }
    // Strings (and JSON keys: a string followed by a colon).
    if (ch === '"' || ch === "'" || (fam === "js" && ch === "`")) {
      if (fam === "py" && ch === '"' && rest.startsWith('"""')) {
        const end = code.indexOf('"""', i + 3);
        const stop = end < 0 ? code.length : end + 3;
        push(out, "string", code.slice(i, stop));
        i = stop;
        continue;
      }
      const end = stringEnd(code, i, ch);
      const s = code.slice(i, end);
      const isKey = (fam === "json" || fam === "js") && /^\s*:/.test(code.slice(end));
      push(out, isKey && fam === "json" ? "property" : "string", s);
      i = end;
      lineStart = false;
      continue;
    }
    if (fam === "sh" && ch === "$") {
      const m = /^\$(\{[^}]*\}|\(|[A-Za-z_][A-Za-z0-9_]*)/.exec(rest);
      if (m && m[1] !== "(") {
        push(out, "variable", m[0]);
        i += m[0].length;
        continue;
      }
    }
    if (fam === "sh" && ch === "-" && (i === 0 || /\s/.test(code[i - 1]!))) {
      const m = /^--?[A-Za-z][\w-]*/.exec(rest);
      if (m) {
        push(out, "variable", m[0]);
        i += m[0].length;
        continue;
      }
    }
    if (/[0-9]/.test(ch) && (i === 0 || !/[\w.-]/.test(code[i - 1]!)) && fam !== "sh") {
      const m = /^\d[\d_.]*(e[+-]?\d+)?/i.exec(rest);
      if (m && !/[A-Za-z]/.test(code[i + m[0].length] ?? "")) {
        push(out, "number", m[0]);
        i += m[0].length;
        continue;
      }
    }
    const word = /^[A-Za-z_][\w./-]*/.exec(rest);
    if (word) {
      let w = word[0];
      if (fam !== "sh") w = /^[A-Za-z_]\w*/.exec(w)![0];
      const kind: TokenKind =
        fam === "sh"
          ? lineStart && SH_COMMANDS.has(w)
            ? "command"
            : "plain"
          : (fam === "js" && JS_KEYWORDS.has(w)) || (fam === "py" && PY_KEYWORDS.has(w)) || ((fam === "json" || fam === "toml") && (w === "true" || w === "false" || w === "null"))
            ? "keyword"
            : fam === "toml" && lineStart
              ? "property"
              : "plain";
      push(out, kind, w);
      i += w.length;
      lineStart = false;
      continue;
    }
    if (/\s/.test(ch)) {
      push(out, "plain", ch);
      i++;
      continue;
    }
    push(out, /[{}[\]();,:=.]/.test(ch) ? "punct" : "plain", ch);
    lineStart = false;
    i++;
  }
  return out;
}

/** HTTP: the request line's method, header names, then the body as JSON if it looks like it. */
function highlightHttp(code: string): Token[] {
  const out: Token[] = [];
  const lines = code.split("\n");
  let body = false;
  lines.forEach((line, n) => {
    if (n > 0) push(out, "plain", "\n");
    if (body) {
      for (const t of highlight(line, "json")) push(out, t.kind, t.text);
      return;
    }
    if (line.trim() === "") {
      body = true;
      return;
    }
    const req = /^([A-Z]+)(\s.*)$/.exec(line);
    if (n === 0 && req) {
      push(out, "keyword", req[1]!);
      push(out, "plain", req[2]!);
      return;
    }
    const h = /^([A-Za-z0-9-]+)(:)(.*)$/.exec(line);
    if (h) {
      push(out, "property", h[1]!);
      push(out, "punct", h[2]!);
      push(out, "plain", h[3]!);
      return;
    }
    push(out, "plain", line);
  });
  return out;
}
