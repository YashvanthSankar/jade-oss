import { z } from "zod";
import { BRIEF_BUDGET_MAX, BRIEF_BUDGET_MIN, BriefClient, COMMENT_DELIVERY_MAX } from "./brief.ts";
import { MEMORY_TEXT_MAX } from "./memory.ts";

/**
 * The Notebook (N1): living task and project pages. Pages are mostly views over tasks, checkpoints, runs and memory,
 * plus these records: blocks (summary, plan steps, notes, architecture), decisions, comments and events. Shared by
 * the API (REST, MCP) and the web app.
 */

export const PageKind = z.enum(["task", "project"]);
export type PageKind = z.infer<typeof PageKind>;

/** Where a block sits on its page. */
export const BlockSection = z.enum(["summary", "plan", "note", "architecture", "overview", "handoff"]);
export type BlockSection = z.infer<typeof BlockSection>;

/** What a block is: text, a heading, a to-do (a person's), a plan step (an agent's or a person's), a link. */
export const BlockKind = z.enum(["text", "heading", "todo", "step", "link"]);
export type BlockKind = z.infer<typeof BlockKind>;

export const StepStateEnum = z.enum(["todo", "doing", "done", "skipped"]);

export const BLOCK_TEXT_MAX = 4000;
const http = z
  .string()
  .max(2000)
  .refine((u) => {
    try {
      const p = new URL(u);
      return (p.protocol === "http:" || p.protocol === "https:") && p.hostname.length > 0;
    } catch {
      return false;
    }
  }, "must be an http(s) URL");

/** A block's content. `state` is for steps and to-dos; `url` for links; `commit` and `paths` for architecture notes. */
export const BlockBody = z
  .object({
    text: z.string().trim().min(1).max(BLOCK_TEXT_MAX),
    state: StepStateEnum.optional(),
    url: http.optional(),
    commit: z.string().trim().regex(/^[0-9a-f]{7,40}$/i).optional(),
    paths: z.array(z.string().trim().min(1).max(300)).max(20).optional(),
    /** Set by the repo import on the blocks it writes (a re-import updates them in place). */
    source: z.enum(["import"]).optional(),
  })
  .strict();
export type BlockBody = z.infer<typeof BlockBody>;

export const BlockCreate = z
  .object({ section: BlockSection, kind: BlockKind.default("text"), body: BlockBody, position: z.number().finite().optional() })
  .strict();
export const BlockPatch = z
  .object({ body: BlockBody.optional(), section: BlockSection.optional(), position: z.number().finite().optional(), version: z.number().int().min(1) })
  .strict()
  .refine((b) => b.body !== undefined || b.section !== undefined || b.position !== undefined, { message: "nothing to change" });

export const DECISION_STATEMENT_MAX = MEMORY_TEXT_MAX;
export const DECISION_WHY_MAX = 2000;
export const DecisionCreate = z
  .object({
    statement: z.string().trim().min(1).max(DECISION_STATEMENT_MAX),
    why: z.string().trim().max(DECISION_WHY_MAX).optional(),
    step: z.number().int().min(1).max(500).optional(),
  })
  .strict();
export const DecisionPatch = z
  .object({
    statement: z.string().trim().min(1).max(DECISION_STATEMENT_MAX).optional(),
    why: z.string().trim().max(DECISION_WHY_MAX).nullable().optional(),
    step: z.number().int().min(1).max(500).nullable().optional(),
    version: z.number().int().min(1),
  })
  .strict()
  .refine((b) => b.statement !== undefined || b.why !== undefined || b.step !== undefined, { message: "nothing to change" });

/** A comment's anchor: the section, the plan step, or a short quote of the text it is about. */
export const CommentAnchor = z
  .object({ section: BlockSection.optional(), step: z.number().int().min(1).max(500).optional(), quote: z.string().trim().max(300).optional() })
  .strict();
export const CommentBodyText = z.string().trim().min(1).max(COMMENT_DELIVERY_MAX);

/** Events agents (the plugin) post: progress lines, files touched with diff stats, failures, presence. */
export const NotebookEventKind = z.enum(["progress", "files", "failure", "presence"]);
export type NotebookEventKind = z.infer<typeof NotebookEventKind>;
export const EventFile = z
  .object({ path: z.string().trim().min(1).max(300), added: z.number().int().min(0).max(1e7).optional(), removed: z.number().int().min(0).max(1e7).optional() })
  .strict();
export const NotebookEvent = z
  .object({
    kind: NotebookEventKind,
    text: z.string().trim().min(1).max(500).optional(),
    files: z.array(EventFile).max(100).optional(),
    at: z.iso.datetime({ offset: true }).optional(),
  })
  .strict()
  .refine((e) => (e.kind === "files" ? !!e.files?.length : e.kind === "presence" ? true : !!e.text), { message: "progress and failure need text; files needs files" });
export type NotebookEvent = z.infer<typeof NotebookEvent>;

/** How long events are kept: presence a day, the rest 30 days (failures feed the brief for 14). */
export const EVENT_RETENTION_DAYS = 30;
export const PRESENCE_RETENTION_HOURS = 24;

/** GET /v1/brief's query (the plugin's contract): task or project, changed files, budget, client. */
export const BriefQuery = z
  .object({
    task: z.string().trim().max(40).optional(),
    project: z.string().trim().max(40).optional(),
    /** Up to 200 paths, comma separated, each at most 300 characters (longer ones are refused). */
    files: z
      .string()
      .max(62_000)
      .refine((v) => v.split(",").length <= 200 && v.split(",").every((f) => f.trim().length <= 300), "at most 200 paths of at most 300 characters")
      .optional(),
    budget: z.coerce.number().int().min(BRIEF_BUDGET_MIN).max(BRIEF_BUDGET_MAX).optional(),
    client: BriefClient.optional(),
    /** CLAUDE.md line hashes (claudeMdLineHash), comma separated. */
    claudeMd: z.string().max(80_000).regex(/^[0-9a-f]{1,16}(,[0-9a-f]{1,16})*$/).optional(),
    /** The client's session id (the plugin's Claude Code session), recorded with the delivery. */
    session: z.string().trim().max(120).optional(),
  })
  .strict()
  .refine((q) => !!q.task || !!q.project, { message: "give task or project", path: ["task"] });

/** Splits a comma list (files, hashes) into trimmed, non-empty, unique items. */
export const commaList = (s: string | undefined, max: number): string[] => [...new Set((s ?? "").split(",").map((x) => x.trim()).filter(Boolean))].slice(0, max);

/**
 * Whether a person's answer to an agent's question is worth keeping as a decision: not when it is shorter than 8
 * characters, or a "not sure" (the list is kept tiny on purpose; everything else becomes a decision).
 */
export function answerIsDecision(answer: string): boolean {
  const a = answer.replace(/\s+/g, " ").trim();
  if (a.length < 8) return false;
  return !/^(not sure|i'?m not sure|unsure|no idea|i don'?t know|dunno|don'?t know yet|ask me later|later|not yet)[.!?…]*$/i.test(a);
}
