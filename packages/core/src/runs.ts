import { z } from "zod";
import { oneLine } from "./memory.ts";

/**
 * Agent runs (Task 25, spec Part B): one agent key working one task, from its claim to its end. Shared by the API
 * (MCP and REST) and the web app (mission control), so both read a run's state the same way. Deterministic: no AI.
 */

/** What is stored. `paused` and `waiting_on_you` are set by people and by ask_human; `ended` has an outcome. */
export const RunState = z.enum(["working", "waiting_on_you", "paused", "ended"]);
export type RunState = z.infer<typeof RunState>;

export const RunOutcome = z.enum(["done", "released", "expired", "taken_back", "handed_off", "cancelled", "reassigned", "undone", "revoked"]);
export type RunOutcome = z.infer<typeof RunOutcome>;

/** What mission control shows: the stored state, plus quiet (no request for 15 minutes) and looping on top. */
export type RunDisplay = "working" | "waiting_on_you" | "paused" | "quiet" | "looping" | "expired" | "ended";

/** A run with no request from its agent for this long shows as quiet. Nothing is released for it. */
export const QUIET_MS = 15 * 60_000;
/** The claim lease (workspace setting, owner only): default, least and most. */
export const LEASE_DEFAULT_MINUTES = 120;
export const LEASE_MIN_MINUTES = 15;
export const LEASE_MAX_MINUTES = 24 * 60;
export const LeaseMinutes = z.number().int().min(LEASE_MIN_MINUTES).max(LEASE_MAX_MINUTES);

/** Loop detection: the same tool with the same arguments this many times within the window. */
export const LOOP_REPEATS = 5;
export const LOOP_WINDOW_MS = 10 * 60_000;
/** ...or this many claims of one task by one key within the window, each earlier one released. */
export const CLAIM_CYCLES = 3;
export const CLAIM_CYCLE_WINDOW_MS = 60 * 60_000;

export interface RunLike {
  state: RunState;
  outcome: RunOutcome | null;
  lastSeenAt: string;
  loopFlag: { kind: string; reason: string; at: string } | null;
}

/**
 * The one state chip a run shows. Paused and waiting win (they need a person), then looping, then quiet (no request
 * for 15 minutes), then working. An ended run shows "expired" when its claim lapsed, else "ended".
 */
export function runDisplay(r: RunLike, now: number): RunDisplay {
  if (r.state === "ended") return r.outcome === "expired" ? "expired" : "ended";
  if (r.state === "paused") return "paused";
  if (r.state === "waiting_on_you") return "waiting_on_you";
  if (r.loopFlag) return "looping";
  if (now - Date.parse(r.lastSeenAt) >= QUIET_MS) return "quiet";
  return "working";
}

/** "2h", "1h 30m", "45m", "24h": a lease or a duration in minutes, short. */
export function minutesText(min: number): string {
  const m = Math.max(0, Math.round(min));
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (!h) return `${r}m`;
  return r ? `${h}h ${r}m` : `${h}h`;
}

/** The exact words a paused run's agent gets on any call about its task. */
export const pausedText = (ref: string) => `paused: stop work on ${ref} and wait; call get_task later to check`;

/** What a claim lease expiry writes on the task's timeline. */
export const expiredNote = (agentName: string, leaseMinutes: number) =>
  `Claim by ${oneLine(agentName)} expired after ${minutesText(leaseMinutes)} with no activity. Back in the queue.`;

/** Known MCP clients by their clientInfo name (initialize), as people know them. Anything else is kept as sent. */
const CLIENTS: [RegExp, string][] = [
  [/^claude[-_ ]?code/i, "Claude Code"],
  [/^codex/i, "Codex"],
  [/^cursor/i, "Cursor"],
  [/^(gemini[-_ ]?cli|gemini)/i, "Gemini CLI"],
  [/^windsurf/i, "Windsurf"],
  [/^zed/i, "Zed"],
  [/^(vscode|visual studio code|github[-_ ]?copilot)/i, "VS Code"],
  [/^claude[-_ ]?(ai|desktop)?$/i, "Claude"],
];

/** A client name for display: a known client's usual name, else the reported name on one line, at most 60 characters. */
export function clientLabel(name: string | null | undefined): string | null {
  const n = oneLine(name ?? "").slice(0, 60);
  if (!n) return null;
  for (const [re, label] of CLIENTS) if (re.test(n)) return label;
  return n;
}

const metaField = (what: string) =>
  z
    .string()
    .trim()
    .max(100)
    .transform((s) => oneLine(s))
    .describe(what);

/** What an agent may say about itself on claim_task or report_progress. Each is one line, up to 100 characters. */
export const RunMeta = z
  .object({
    client: metaField("The tool you are, e.g. Claude Code, Codex or Cursor. Defaults to what your MCP client reported.").optional(),
    repo: metaField("The repository you work in, e.g. orbit-app.").optional(),
    branch: metaField("The git branch you work on, e.g. fix/login-redirect.").optional(),
  })
  .strict();
export type RunMeta = z.infer<typeof RunMeta>;

/** Optional usage an agent may report when it completes a task. Shown only when reported; never estimated. */
export const ReportedUsage = z
  .object({
    inputTokens: z.number().int().min(0).max(1e12).optional(),
    outputTokens: z.number().int().min(0).max(1e12).optional(),
    costUsd: z.number().min(0).max(1e6).optional(),
  })
  .strict();
export type ReportedUsage = z.infer<typeof ReportedUsage>;

export const PROGRESS_MAX = 500;
export const QUESTION_MAX = 1000;
export const ANSWER_MAX = 2000;
export const ProgressText = z.string().trim().min(1).max(PROGRESS_MAX);
export const QuestionText = z.string().trim().min(1).max(QUESTION_MAX);
export const AnswerText = z.string().trim().min(1).max(ANSWER_MAX);
