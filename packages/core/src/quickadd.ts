import * as chrono from "chrono-node";
import type { Priority } from "./schema.ts";

export type QuickAddContext = {
  projects: { id: string; key: string; name: string }[];
  today: Date;
  /** Agents an `@name` may name (active keys). Omit when there are none. */
  agents?: { id: string; name: string }[];
};

/**
 * Who an `@name` token gives the task to (Ruling 45): `@me` → the person typing; `@<agent>` → the one
 * agent key it names; anything unknown or naming more than one agent → nobody, with the name kept so
 * the UI can say "No agent named x" (and the `@word` stays in the title).
 */
export type QuickAddAssignee = { kind: "me" } | { kind: "agent"; agentId: string; name: string } | { kind: "unknown"; name: string };

export type QuickAddResult = {
  title: string;
  projectId: string | null;
  due: string | null;
  priority: Priority;
  labels: string[];
  /** From an `@name` token; null when there is none (new tasks are unassigned by default). */
  assignee: QuickAddAssignee | null;
};

const EXPLICIT_PRIORITY_RE = /\b(?:urgent|high|medium|low)\s+priority\b/gi;
const TRAILING_PRIORITY_RE = /\s*\b(urgent|asap|high|important|medium|low)\s*$/i;
const ABBR_WEEKDAY = /\b(?:mon|tue|wed|thu|fri|sat|sun)\b/i;
const DATE_CUE = /\b(?:on|by|due|next|this)\s*$/i;

function priorityOf(word: string): Priority {
  const w = word.toLowerCase();
  if (w.startsWith("urgent") || w === "asap") return 4;
  if (w.startsWith("high") || w === "important") return 3;
  if (w.startsWith("medium")) return 2;
  return 1;
}

// Chrono also reads bare numbers ("batch 3", "build 52") as dates. Only accept
// matches that carry a real date signal.
const WEEKDAY = /\b(mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)[a-z]*\b/i;
const MONTH = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\b/i;
const RELATIVE = /\b(today|tonight|tomorrow|tmrw|yesterday|next|this|last|week|weekend|month|year|day|days|weeks|months|years|noon|midnight)\b/i;
const NUMERIC_DATE = /\d{4}-\d{1,2}-\d{1,2}|\d{1,2}\/\d{1,2}(\/\d{2,4})?/;

function looksLikeDate(text: string): boolean {
  return WEEKDAY.test(text) || MONTH.test(text) || RELATIVE.test(text) || NUMERIC_DATE.test(text);
}

// 3-letter weekday abbreviations ("sat", "mon") are also ordinary words: accept them
// only after on/by/due/next/this, or as the very last word.
function abbrevOk(r: chrono.ParsedResult, text: string): boolean {
  if (!ABBR_WEEKDAY.test(r.text)) return true;
  if (/\b(?:on|by|due|next|this)\s+\S/i.test(r.text)) return true;
  if (DATE_CUE.test(text.slice(0, r.index))) return true;
  return text.slice(r.index + r.text.length).trim() === "";
}

function formatLocal(d: Date): string {
  const y = String(d.getFullYear()).padStart(4, "0");
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** parseQuickAdd for a line still being typed: the title may be "" (the UI asks for a few words). */
export function parseQuickAddDraft(text: string, ctx: QuickAddContext): QuickAddResult {
  let rest = text;

  // Project prefix: "<word>:" matching a project key or name.
  let projectId: string | null = null;
  const prefix = /^\s*([^\s:]+):\s+/.exec(rest);
  if (prefix) {
    const word = prefix[1]!.toLowerCase();
    const hit = ctx.projects.find((p) => p.key.toLowerCase() === word || p.name.toLowerCase() === word);
    if (hit) {
      projectId = hit.id;
      rest = rest.slice(prefix[0].length);
    }
  }

  // Assignee: "@me" or "@<agent>" (the last one that resolves wins). "bob@x.com" is not a token: it needs a
  // space before. Only resolved tokens leave the title: "reply to @john" keeps "@john" when no agent is
  // called john, and the last unresolved name is still reported (the UI's muted "No agent named john").
  let resolved: QuickAddAssignee | null = null;
  let unresolved: QuickAddAssignee | null = null;
  rest = rest.replace(/(^|\s)@([A-Za-z0-9][A-Za-z0-9_.-]*)/g, (m: string, pre: string, word: string) => {
    const who = resolveAssignee(word.replace(/[.]+$/, ""), ctx.agents ?? []);
    if (who.kind === "unknown") {
      unresolved = who;
      return m;
    }
    resolved = who;
    return pre;
  });
  const assignee: QuickAddAssignee | null = resolved ?? unresolved;

  // Labels.
  const labels: string[] = [];
  rest = rest.replace(/(^|\s)#([A-Za-z0-9_-]+)/g, (_m, pre: string, word: string) => {
    const l = word.toLowerCase();
    if (!labels.includes(l)) labels.push(l);
    return pre;
  });

  // Priority: "<level> priority" counts anywhere (last wins); bare words only as the trailing word.
  let priority: Priority = 0;
  rest = rest.replace(EXPLICIT_PRIORITY_RE, (m) => {
    priority = priorityOf(m);
    return " ";
  });
  let bare = false;
  const stripTrailing = () => {
    if (bare) return;
    const m = TRAILING_PRIORITY_RE.exec(rest);
    if (m) {
      priority = priorityOf(m[1]!);
      rest = rest.slice(0, m.index);
      bare = true;
    }
  };
  stripTrailing();

  // Date.
  let due: string | null = null;
  const results = chrono.parse(rest, ctx.today, { forwardDate: true });
  const hit = results.find((r) => looksLikeDate(r.text) && abbrevOk(r, rest));
  if (hit) {
    due = formatLocal(hit.start.date());
    const before = rest.slice(0, hit.index).replace(/\b(on|by|due)\s*$/i, "");
    rest = before + " " + rest.slice(hit.index + hit.text.length);
    stripTrailing();
  }

  let title = rest.replace(/\s+/g, " ").trim();
  title = title.charAt(0).toUpperCase() + title.slice(1);
  return { title, projectId, due, priority, labels, assignee };
}

/** Lower-case words of a key name ("Claude · unsung repo" → claude, unsung, repo). */
const words = (name: string) => name.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/**
 * Which agent `@word` names. A key whose whole name is the word wins outright; otherwise exactly one key
 * must match, by a prefix of its name or a whole word in it (the short alias: "claude" for
 * "Claude · unsung repo"). None or several → unknown.
 */
export function resolveAssignee(word: string, agents: { id: string; name: string }[]): QuickAddAssignee {
  const w = word.toLowerCase();
  if (w === "me") return { kind: "me" };
  const exact = agents.filter((a) => a.name.trim().toLowerCase() === w);
  if (exact.length === 1) return { kind: "agent", agentId: exact[0]!.id, name: exact[0]!.name };
  const hits = agents.filter((a) => a.name.trim().toLowerCase().startsWith(w) || words(a.name).includes(w));
  if (hits.length === 1) return { kind: "agent", agentId: hits[0]!.id, name: hits[0]!.name };
  return { kind: "unknown", name: word };
}

/** Reads a quick-add line: an optional "<project>:" prefix, #labels, a priority word and a date. Null when no title is left. */
export function parseQuickAdd(text: string, ctx: QuickAddContext): QuickAddResult | null {
  const r = parseQuickAddDraft(text, ctx);
  return r.title ? r : null;
}
