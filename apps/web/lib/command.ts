import { billingErrorText } from "./billing";
import type { Task } from "@jade/core";
import { ApiError } from "./api";

/**
 * ⌘K matching (Ruling 32). Lower score = better; null = no match.
 *   0  ref exact ("uns-31")
 *   1  title starts with the query
 *   2  ref starts with the query, or a title word starts with it
 *   3  the query appears in the title, or every query word does
 *   4  fuzzy: the query's letters appear in order in the title
 */
export function taskScore(q: string, t: Pick<Task, "ref" | "title">): number | null {
  const query = norm(q);
  if (!query) return null;
  const ref = t.ref.toLowerCase();
  const title = norm(t.title);
  if (ref === query) return 0;
  if (title.startsWith(query)) return 1;
  if (ref.startsWith(query) || title.split(" ").some((w) => w.startsWith(query))) return 2;
  const words = query.split(" ");
  if (title.includes(query) || words.every((w) => title.includes(w))) return 3;
  const f = fuzzy(query.replace(/ /g, ""), title);
  return f === null ? null : 4 + f;
}

/** ⌘K's mode: a leading `?` asks Jade; anything else searches. */
export function commandMode(input: string): "search" | "ask" {
  return input.trimStart().startsWith("?") ? "ask" : "search";
}

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

/** Subsequence match; returns a 0–1 penalty for how spread out the letters are, or null. */
function fuzzy(q: string, text: string, loose = false): number | null {
  if (q.length < 2) return null;
  let i = 0;
  let first = -1;
  let last = -1;
  for (let j = 0; j < text.length && i < q.length; j++) {
    if (text[j] === q[i]) {
      if (first < 0) first = j;
      last = j;
      i++;
    }
  }
  if (i < q.length) return null;
  const span = last - first + 1;
  // Letters scattered across the whole title are noise, not a match.
  // Labels are short, so initials may spread ("np" → New project); titles are long and must stay tight.
  if (span > (loose ? Math.max(q.length * 2, q.length + 4) : q.length + Math.ceil(q.length / 2) + 1)) return null;
  return Math.min(0.99, (span - q.length) / Math.max(1, text.length));
}

/** The tasks matching `q`, best first: by score, then open before closed, then the lower ref number. */
export function rankTasks(q: string, tasks: Iterable<Task>, limit = 8): Task[] {
  const hits: { t: Task; s: number }[] = [];
  for (const t of tasks) {
    const s = taskScore(q, t);
    if (s !== null) hits.push({ t, s });
  }
  const closed = (t: Task) => Number(t.status === "done" || t.status === "cancelled");
  hits.sort((a, b) => a.s - b.s || closed(a.t) - closed(b.t) || a.t.title.length - b.t.title.length || a.t.number - b.t.number);
  return hits.slice(0, limit).map((h) => h.t);
}

/** For actions and places: prefix, word prefix, substring or fuzzy, on a label. */
export function labelMatches(q: string, label: string): boolean {
  const query = norm(q);
  if (!query) return true;
  const l = norm(label);
  return l.includes(query) || query.split(" ").every((w) => l.includes(w)) || fuzzy(query.replace(/ /g, ""), l, true) !== null;
}

export interface ChoiceGroup {
  group: string;
  items: { value: string; text: string; score?: number }[];
}

/**
 * Which ⌘K row ↵ runs before any arrow key: an exact ref; else an action or place whose name starts
 * with the query ("new pro" → New project); else a task that matches by title (not just fuzzily);
 * else the first row (Ask Jade, when there is a query).
 */
export function defaultChoice(q: string, groups: ChoiceGroup[]): string {
  const query = norm(q);
  const all = groups.flatMap((g) => g.items.map((i) => ({ ...i, group: g.group })));
  if (!query) return all[0]?.value ?? "";
  const tasks = all.filter((i) => i.group === "Tasks");
  const exact = tasks.find((i) => i.score === 0);
  if (exact) return exact.value;
  const named = all.find((i) => (i.group === "Actions" || i.group === "Go to" || i.group === "Projects") && norm(i.text).split(" ").some((_, k, ws) => ws.slice(k).join(" ").startsWith(query)));
  if (named) return named.value;
  const good = tasks.find((i) => (i.score ?? 9) < 4);
  if (good) return good.value;
  return all[0]?.value ?? "";
}

/* ---------- new project ---------- */

/** Project keys: 2–5 uppercase letters or digits, starting with a letter (as the API checks). */
export const KEY_RE = /^[A-Z][A-Z0-9]{1,4}$/;

/**
 * A key from a name: initials for several words ("Prism Desk" → "PD"), the first three letters for
 * one ("Unsung" → "UNS"). If taken, a digit is added (or swapped in) until it is free.
 */
export function suggestKey(name: string, taken: ReadonlySet<string> = new Set()): string {
  const words = name
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9 ]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.toUpperCase());
  // Keys start with a letter: drop leading digit-only words.
  while (words.length && !/^[A-Z]/.test(words[0]!)) words.shift();
  if (!words.length) return "";
  let key = words.length > 1 ? words.map((w) => w[0]).join("").slice(0, 4) : words[0]!.slice(0, 3);
  if (key.length < 2) key = (words[0]! + (words[1] ?? "")).slice(0, 3);
  if (key.length < 2) key = (key + "X").slice(0, 2);
  if (!taken.has(key)) return key;
  for (let n = 2; n < 100; n++) {
    const tail = String(n);
    const k = key.slice(0, 5 - tail.length) + tail;
    if (!taken.has(k)) return k;
  }
  return key;
}

/**
 * The project palette. Stored as the light-theme hex; each has a dark twin (a CSS variable), so dots
 * follow the theme. The first three are the prototype's; grey is the Inbox's.
 */
export const PROJECT_PALETTE: { hex: string; name: string }[] = [
  { hex: "#b45309", name: "Amber" },
  { hex: "#0f766e", name: "Teal" },
  { hex: "#be185d", name: "Rose" },
  { hex: "#4d7c0f", name: "Olive" },
  { hex: "#2f5f8a", name: "Steel" },
  { hex: "#8a8984", name: "Grey" },
];

/** The first palette colour no live project uses yet (else the first). */
export function nextColor(used: Iterable<string>): string {
  const set = new Set([...used].map((c) => c.toLowerCase()));
  return PROJECT_PALETTE.find((c) => c.hex !== "#8a8984" && !set.has(c.hex))?.hex ?? PROJECT_PALETTE[0]!.hex;
}

/** Plain words for a failed New project. The API answers a taken key with 409 {error:"conflict", code}. */
export function projectErrorText(e: unknown): string {
  // Billing (Task 27): "Free includes 3 projects. Archive one or upgrade to Pro." (the dialog adds Upgrade).
  const billing = billingErrorText(e);
  if (billing) return billing;
  if (e instanceof ApiError) {
    const code = (e.body as { code?: unknown } | null)?.code;
    // key_taken from the check, or `duplicate` when two creates race past it to the unique index.
    if (code === "key_taken" || code === "duplicate") return "That key is already used. Try another.";
    if (e.status === 403) return "You can't create projects in this workspace.";
    if (e.status === 0) return "Couldn't reach Jade. Try again.";
    if (e.status === 400) return "Jade couldn't save that. Check the name and key.";
  }
  return "Couldn't create the project. Try again.";
}
