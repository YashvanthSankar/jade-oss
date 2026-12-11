import { QUIET_MS, runDisplay, type RunDisplay } from "@jade/core";
import type { RunEvent, RunOutcome, RunView } from "./api";

/**
 * Mission control's data on the client (Task 25): the live runs and those that ended in the last day, kept current
 * by the change feed (each run row carries the run as it is now), and the words and tones the UI shows for them.
 * Every number is from stored runs: nothing here is estimated.
 */

export interface RunLists {
  live: RunView[];
  recent: RunView[];
  /** The workspace's claim lease, as of the last load. */
  leaseMinutes?: number;
}

/** How long an ended run stays under "Recently ended". */
export const RECENT_MS = 24 * 3600_000;
const RECENT_MAX = 20;

/** What needs a person first (waiting on you, then looping), then paused, then the newest claim. */
function liveOrder(a: RunView, b: RunView): number {
  const rank = (r: RunView) => (r.state === "waiting_on_you" ? 0 : r.state === "paused" ? 2 : r.loopFlag ? 1 : 3);
  return rank(a) - rank(b) || b.startedAt.localeCompare(a.startedAt) || a.id.localeCompare(b.id);
}

/** The lists with one run put where it belongs now (live, recently ended, or out of both when it ended long ago). */
export function putRun(lists: RunLists, run: RunView, now: number): RunLists {
  const live = lists.live.filter((r) => r.id !== run.id);
  const recent = lists.recent.filter((r) => r.id !== run.id);
  if (run.state !== "ended") return { ...lists, live: [...live, run].sort(liveOrder), recent };
  if (run.endedAt && now - Date.parse(run.endedAt) < RECENT_MS) {
    return { ...lists, live, recent: [run, ...recent].sort((a, b) => (b.endedAt ?? "").localeCompare(a.endedAt ?? "")).slice(0, RECENT_MAX) };
  }
  return { ...lists, live, recent };
}

export const sortLive = (runs: RunView[]) => [...runs].sort(liveOrder);

/** The state chip: its words and its tone (colour only where it means something). */
export interface Chip {
  display: RunDisplay;
  label: string;
  tone: "live" | "attention" | "neutral" | "alert" | "quiet";
}

export function runChip(r: RunView, now: number): Chip {
  const d = runDisplay(r, now);
  switch (d) {
    case "working":
      return { display: d, label: "Working", tone: "live" };
    case "waiting_on_you":
      return { display: d, label: "Waiting on you", tone: "attention" };
    case "paused":
      return { display: d, label: "Paused", tone: "neutral" };
    case "looping":
      return { display: d, label: "Looping", tone: "alert" };
    case "quiet":
      return { display: d, label: `Quiet · ${shortSince(r.lastSeenAt, now)}`, tone: "quiet" };
    case "expired":
      return { display: d, label: "Expired", tone: "quiet" };
    default:
      return { display: d, label: OUTCOME[r.outcome ?? "done"], tone: "quiet" };
  }
}

export const OUTCOME: Record<RunOutcome, string> = {
  done: "Done",
  released: "Released",
  expired: "Expired",
  taken_back: "Taken back",
  handed_off: "Handed off",
  cancelled: "Cancelled",
  reassigned: "Reassigned",
  undone: "Undone",
  revoked: "Key revoked",
};

/** "47m", "2h 05m", "3d": time since an ISO moment, compact and fixed-width friendly. */
export function shortSince(iso: string, now: number): string {
  return shortDuration(Math.max(0, now - Date.parse(iso)));
}

export function shortDuration(ms: number): string {
  const m = Math.floor(ms / 60_000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${String(m % 60).padStart(2, "0")}m`;
  return `${Math.floor(h / 24)}d`;
}

/** "12 min", "1 h 20 min": a median or a duration in minutes, for the stats table. */
export function minutesLabel(min: number | null): string {
  if (min === null) return "—";
  if (min < 1) return "<1 min";
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const r = min % 60;
  return r ? `${h} h ${r} min` : `${h} h`;
}

/** Where the agent works: "Claude Code · orbit-app @ fix/login" (any part may be missing). */
export function whereText(r: Pick<RunView, "client" | "repo" | "branch">): string {
  const repo = r.repo ? (r.branch ? `${r.repo} @ ${r.branch}` : r.repo) : r.branch ? `@ ${r.branch}` : "";
  return [r.client, repo].filter(Boolean).join(" · ");
}

/**
 * Where, next to the agent's name: what the name doesn't already say. Keys are usually named "<client> · <repo>"
 * ("Cursor · home-scripts"); then only the branch is new. Otherwise the whole of whereText.
 */
export function whereFor(r: Pick<RunView, "client" | "repo" | "branch" | "agent">): string {
  const name = r.agent.name.toLowerCase();
  const said = (x: string | null) => !x || name.includes(x.toLowerCase());
  if (said(r.client) && said(r.repo)) return r.branch ? `@ ${r.branch}` : "";
  return whereText(r);
}

/** How much of the claim lease is left: "1h 12m left", or "lapsed" (the worker frees it within a minute). */
export function leaseLeft(r: Pick<RunView, "leaseExpiresAt" | "state">, now: number): string | null {
  if (r.state === "ended" || r.state === "paused") return null;
  const ms = Date.parse(r.leaseExpiresAt) - now;
  return ms <= 0 ? "Claim lapsed" : `Claim ${shortDuration(ms)} left`;
}

/** Reported usage in words: "182k in · 9.4k out · $0.71". Only what the agent sent. */
export function usageText(u: RunView["usage"] | { inputTokens: number; outputTokens: number; costUsd: number } | null): string | null {
  if (!u) return null;
  const k = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 100_000 ? 0 : 1)}k` : String(n));
  const parts = [
    u.inputTokens ? `${k(u.inputTokens)} in` : null,
    u.outputTokens ? `${k(u.outputTokens)} out` : null,
    u.costUsd ? `$${u.costUsd.toFixed(2)}` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

/** A run needs a person: waiting on them, or looping. */
export const needsYou = (r: RunView) => r.state === "waiting_on_you" || (!!r.loopFlag && r.state !== "ended");

export { QUIET_MS };

/**
 * A run event as one timeline line: who, a short tag, and the text. Lines Jade also writes as notes (an answer, a
 * take back, a hand off, an expiry) are left to the notes.
 */
export function eventLine(e: RunEvent, run: RunView | undefined): { who: string; tag: string; text: string | null; tone: "note" | "quiet" | "alert" } {
  const agent = run?.agent.name ?? "the agent";
  const d = (e.data ?? {}) as { client?: string | null; repo?: string | null; branch?: string | null; outcome?: RunOutcome; toName?: string };
  switch (e.kind) {
    case "claim": {
      // A run started again because the task came back to the agent (an Undo, a person setting it in progress).
      if ((e.data as { restored?: unknown } | null)?.restored) return { who: e.actor.name, tag: "run restored", text: `${agent} holds the task again, with a fresh claim lease.`, tone: "quiet" };
      const where = whereText({ client: d.client ?? null, repo: d.repo ?? null, branch: d.branch ?? null });
      return { who: e.actor.name, tag: "claimed", text: where || null, tone: "quiet" };
    }
    case "progress":
      return { who: e.actor.name, tag: "progress", text: e.body, tone: "note" };
    case "question":
      return { who: e.actor.name, tag: "asked", text: e.body, tone: "note" };
    case "pause":
      return { who: e.actor.name, tag: "paused", text: `${agent} is told to stop at its next call.`, tone: "quiet" };
    case "resume":
      return { who: e.actor.name, tag: "resumed", text: null, tone: "quiet" };
    case "loop":
      if ((e.data as { cleared?: unknown } | null)?.cleared) return { who: e.actor.name, tag: "cleared the loop flag", text: null, tone: "quiet" };
      return { who: "Jade", tag: "looping", text: e.body, tone: "alert" };
    case "end": {
      const o = d.outcome ?? "done";
      const text =
        o === "done" ? "Finished: the task is done." : o === "released" ? "Released the task." : o === "cancelled" ? "The task was cancelled or deleted." : o === "undone" ? "The claim was undone." : o === "revoked" ? "Its key was revoked." : "The task was given to someone else.";
      return { who: o === "done" || o === "released" ? agent : "Jade", tag: "run ended", text, tone: "quiet" };
    }
    default:
      return { who: e.actor.name, tag: e.kind.replace("_", " "), text: e.body, tone: "quiet" };
  }
}
