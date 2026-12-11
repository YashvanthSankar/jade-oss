/** Keyboard shortcuts never fire while someone is typing (Ruling 32). */
export function isTyping(el: Element | null): boolean {
  if (!el || !(el instanceof HTMLElement)) return false;
  if (el.isContentEditable) return true;
  if (el.tagName === "TEXTAREA" || el.tagName === "SELECT") return true;
  if (el.tagName !== "INPUT") return false;
  const type = (el as HTMLInputElement).type;
  return !["checkbox", "radio", "button", "submit", "reset", "range", "color"].includes(type);
}

/** How long after G the second key still counts. */
export const SEQUENCE_MS = 1200;

export type GoTarget = "/now" | "/inbox" | "/agents" | "/tasks" | "/settings/account" | "projects";

/** The place G then <key> goes to (G N, G I, G A, G T, G S); "projects" (G P) opens the project picker in ⌘K. */
export function goTarget(key: string): GoTarget | null {
  const map: Record<string, GoTarget> = { n: "/now", i: "/inbox", a: "/agents", t: "/tasks", s: "/settings/account", p: "projects" };
  return map[key.toLowerCase()] ?? null;
}

let gAt = 0;
/** The Shell calls this on G: the next key (within SEQUENCE_MS) belongs to the go-to sequence. */
export function noteSequenceStart(now = Date.now()): void {
  gAt = now;
}
/**
 * A G sequence is pending: list and page keys (J/K, A, E, Enter, P, T, H) stand back, so "G then A" goes to Agents and
 * never approves a rule. It stays set for the window even after the Shell uses the key, whatever order listeners run in.
 */
export function sequencePending(now = Date.now()): boolean {
  return now - gAt < SEQUENCE_MS;
}
