/**
 * The app's addresses after the redesign (2026-12-10), and where the old ones go. Bookmarks and agent docs still point at
 * /today, /mission, /review, /upcoming and /settings: each lands on the new screen with its query string kept
 * (/today?task=ORB-1 opens the drawer on /now). next.config.ts serves LEGACY_REDIRECTS; legacyTarget is the same rule as
 * a function (tests, and anything that needs to resolve an old link on the client).
 */

/** The signed-in home. */
export const HOME = "/now";

export const LEGACY_REDIRECTS: { source: string; destination: string }[] = [
  { source: "/today", destination: "/now" },
  { source: "/mission", destination: "/now" },
  { source: "/review", destination: "/inbox" },
  { source: "/upcoming", destination: "/tasks?view=upcoming" },
  { source: "/settings", destination: "/settings/account" },
];

/** Where an old address goes, with its query string merged in (the old one's own keys win over none); null if it isn't old. */
export function legacyTarget(path: string, search: string): string | null {
  const clean = path.length > 1 ? path.replace(/\/+$/, "") : path;
  const hit = LEGACY_REDIRECTS.find((r) => r.source === clean);
  if (!hit) return null;
  const [base, preset = ""] = hit.destination.split("?");
  const q = new URLSearchParams(preset);
  for (const [k, v] of new URLSearchParams(search.replace(/^\?/, ""))) if (!q.has(k)) q.append(k, v);
  const s = q.toString();
  return s ? `${base}?${s}` : base!;
}

/** My tasks' tabs (`/tasks?view=…`). */
export const TASK_VIEWS = ["today", "upcoming", "nodate"] as const;
export type TaskView = (typeof TASK_VIEWS)[number];
export const taskView = (v: string | null | undefined): TaskView => (TASK_VIEWS as readonly string[]).includes(v ?? "") ? (v as TaskView) : "today";
