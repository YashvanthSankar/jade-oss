import {
  type Actor,
  BlockCreate,
  BlockPatch,
  BlockSection,
  BRIEF_BUDGET_MAX,
  BRIEF_BUDGET_MIN,
  BRIEF_MAX_FILES,
  BriefClient,
  BriefQuery,
  commaList,
  CommentAnchor,
  CommentBodyText,
  DecisionCreate,
  DecisionPatch,
  NotebookEvent,
  StepStateEnum,
} from "@jade/core";
import type { Context } from "hono";
import { Hono } from "hono";
import { z } from "zod";
import { requireActor } from "../auth/middleware.js";
import type { AppDeps, AppEnv } from "../auth/types.js";
import { getBrief } from "../ops/brief.js";
import {
  createBlock,
  createComment,
  createDecision,
  deleteBlock,
  deleteComment,
  deleteDecision,
  deliverComments,
  editComment,
  entityHistory,
  gateFor,
  gateRecord,
  pageHistory,
  postEvents,
  promoteDecision,
  resolveComment,
  restoreBlock,
  restoreDecision,
  setPlan,
  type Target,
  updateBlock,
  updateDecision,
  writeNote,
} from "../ops/notebook.js";
import { projectPage, taskPage } from "../ops/pages.js";
import { parseBody, parseQuery } from "./http.js";

/**
 * The Notebook over REST (N1, N2): composed task and project pages, blocks, decisions, comments, page history, agent
 * events and the session brief. People and agent keys alike (agents see only their projects; viewers only read). An
 * agent's call about a task renews its claim and is refused while its run is paused. Agent writes on a task answer
 * with `comments`: people's comments it hasn't seen yet, quoted (delivered once; that is the "Read by" receipt).
 * An agent may name its session with the X-Jade-Session header (kept with what it writes).
 */

export const BlockCreateBody = BlockCreate;
export const BlockPatchBody = BlockPatch;
export const DecisionCreateBody = DecisionCreate;
export const DecisionPatchBody = DecisionPatch;
export const RestoreBody = z.object({ version: z.number().int().min(1) }).strict();
export const CommentCreateBody = z
  .object({ body: CommentBodyText, blockId: z.uuid().optional(), parentId: z.uuid().optional(), anchor: CommentAnchor.optional() })
  .strict();
export const CommentPatchBody = z.object({ body: CommentBodyText }).strict();
export const ResolveBody = z.object({ resolved: z.boolean().optional() }).strict();
export const PlanBody = z
  .object({
    steps: z.array(z.string().trim().min(1).max(500)).max(50).optional(),
    step: z.number().int().min(1).max(500).optional(),
    state: StepStateEnum.optional(),
    advance: z.boolean().optional(),
  })
  .strict()
  .refine((b) => b.steps !== undefined || b.step !== undefined || b.advance === true, { message: "give steps, step (and state), or advance" });
export const NoteBlockBody = z
  .object({ text: z.string().trim().min(1).max(4000), section: BlockSection.exclude(["plan"]).optional() })
  .strict();
export const EventsBody = z
  .object({
    task: z.string().trim().max(40).optional(),
    project: z.string().trim().max(40).optional(),
    client: z.string().trim().max(60).optional(),
    events: z.array(NotebookEvent).min(1).max(50),
  })
  .strict()
  .refine((b) => !!b.task || !!b.project, { message: "give task or project", path: ["task"] });
export { BriefQuery };
/** POST /v1/brief: the same as GET's query, as JSON (for long file and CLAUDE.md lists). */
export const BriefBody = z
  .object({
    task: z.string().trim().max(40).optional(),
    project: z.string().trim().max(40).optional(),
    files: z.array(z.string().trim().min(1).max(300)).max(BRIEF_MAX_FILES).optional(),
    budget: z.number().int().min(BRIEF_BUDGET_MIN).max(BRIEF_BUDGET_MAX).optional(),
    client: BriefClient.optional(),
    claudeMd: z.array(z.string().regex(/^[0-9a-f]{1,16}$/)).max(5000).optional(),
    session: z.string().trim().max(120).optional(),
  })
  .strict()
  .refine((q) => !!q.task || !!q.project, { message: "give task or project", path: ["task"] });
export const HistoryQuery = z.object({ limit: z.coerce.number().int().min(1).max(500).optional() });

const sessionOf = (c: Context<AppEnv>) => {
  const s = c.req.header("x-jade-session")?.trim();
  return s ? s.slice(0, 120) : null;
};

export function notebookRoutes(deps: AppDeps) {
  const { db } = deps;
  const now = deps.now ?? (() => new Date());
  const auth = requireActor(deps);

  /** An agent's reply on a task page carries the people's comments it hasn't seen (quoted, once). */
  const withComments = async (actor: Actor, target: Target, payload: Record<string, unknown>) => {
    if (actor.type !== "agent" || !target.task) return payload;
    const { comments, text } = await deliverComments(db, actor, target.task.id, "rest", now());
    return comments.length ? { ...payload, comments, commentsText: text } : payload;
  };

  /* ---------- /v1/pages ---------- */
  const pages = new Hono<AppEnv>();
  pages.use("*", auth);
  // The agent gate (renew the claim, refuse while paused) for every call about a task page.
  pages.use("/task/:ref", async (c, next) => {
    await gateFor(db, c.var.actor, { task: c.req.param("ref") }, now());
    await next();
  });
  pages.use("/task/:ref/*", async (c, next) => {
    await gateFor(db, c.var.actor, { task: c.req.param("ref") }, now());
    await next();
  });

  pages.get("/task/:ref", async (c) => c.json(await taskPage(db, c.var.actor, c.req.param("ref"), now())));
  pages.get("/project/:key", async (c) => c.json(await projectPage(db, c.var.actor, c.req.param("key"), now())));

  for (const kind of ["task", "project"] as const) {
    const param = kind === "task" ? "ref" : "key";
    const page = (c: Context<AppEnv>) => (kind === "task" ? { task: c.req.param(param) } : { project: c.req.param(param) });

    pages.get(`/${kind}/:${param}/history`, async (c) => {
      const { limit } = parseQuery(c, HistoryQuery);
      const { versions } = await pageHistory(db, c.var.actor, page(c), limit);
      return c.json({ versions });
    });
    pages.post(`/${kind}/:${param}/blocks`, async (c) => {
      const body = await parseBody(c, BlockCreateBody);
      const block = await createBlock(db, c.var.actor, page(c), body, { sessionId: sessionOf(c), now: now() });
      return c.json({ block }, 201);
    });
    pages.post(`/${kind}/:${param}/note`, async (c) => {
      const { text, section } = await parseBody(c, NoteBlockBody);
      const r = await writeNote(db, c.var.actor, page(c), text, section ?? "note", { sessionId: sessionOf(c), now: now() });
      return c.json(await withComments(c.var.actor, r.target, { block: r.block }), 201);
    });
    pages.post(`/${kind}/:${param}/decisions`, async (c) => {
      const body = await parseBody(c, DecisionCreateBody);
      const r = await createDecision(db, c.var.actor, page(c), body, { sessionId: sessionOf(c), now: now() });
      return c.json(await withComments(c.var.actor, r.target, { decision: r.decision }), 201);
    });
    pages.post(`/${kind}/:${param}/comments`, async (c) => {
      const body = await parseBody(c, CommentCreateBody);
      const r = await createComment(db, c.var.actor, page(c), body, { now: now() });
      return c.json({ comment: r.comment }, 201);
    });
  }

  pages.post("/task/:ref/plan", async (c) => {
    const body = await parseBody(c, PlanBody);
    const r = await setPlan(db, c.var.actor, c.req.param("ref"), body, { sessionId: sessionOf(c), now: now() });
    return c.json(await withComments(c.var.actor, r.target, { plan: r.plan }));
  });

  /* ---------- /v1/blocks ---------- */
  const blocks = new Hono<AppEnv>();
  blocks.use("*", auth);
  blocks.use("/:id/*", async (c, next) => {
    await gateRecord(db, c.var.actor, "block", c.req.param("id") ?? "", now());
    await next();
  });
  blocks.use("/:id", async (c, next) => {
    await gateRecord(db, c.var.actor, "block", c.req.param("id") ?? "", now());
    await next();
  });
  blocks.patch("/:id", async (c) => {
    const body = await parseBody(c, BlockPatchBody);
    return c.json({ block: await updateBlock(db, c.var.actor, c.req.param("id"), body, { sessionId: sessionOf(c), now: now() }) });
  });
  blocks.delete("/:id", async (c) => c.json({ block: await deleteBlock(db, c.var.actor, c.req.param("id"), { sessionId: sessionOf(c), now: now() }) }));
  blocks.get("/:id/history", async (c) => c.json({ versions: await entityHistory(db, c.var.actor, "block", c.req.param("id")) }));
  blocks.post("/:id/restore", async (c) => {
    const { version } = await parseBody(c, RestoreBody);
    return c.json({ block: await restoreBlock(db, c.var.actor, c.req.param("id"), version, { sessionId: sessionOf(c), now: now() }) });
  });

  /* ---------- /v1/decisions ---------- */
  const decisions = new Hono<AppEnv>();
  decisions.use("*", auth);
  decisions.use("/:id/*", async (c, next) => {
    await gateRecord(db, c.var.actor, "decision", c.req.param("id") ?? "", now());
    await next();
  });
  decisions.use("/:id", async (c, next) => {
    await gateRecord(db, c.var.actor, "decision", c.req.param("id") ?? "", now());
    await next();
  });
  decisions.patch("/:id", async (c) => {
    const body = await parseBody(c, DecisionPatchBody);
    return c.json({ decision: await updateDecision(db, c.var.actor, c.req.param("id"), body, { sessionId: sessionOf(c), now: now() }) });
  });
  decisions.delete("/:id", async (c) => c.json({ decision: await deleteDecision(db, c.var.actor, c.req.param("id"), { sessionId: sessionOf(c), now: now() }) }));
  decisions.get("/:id/history", async (c) => c.json({ versions: await entityHistory(db, c.var.actor, "decision", c.req.param("id")) }));
  decisions.post("/:id/restore", async (c) => {
    const { version } = await parseBody(c, RestoreBody);
    return c.json({ decision: await restoreDecision(db, c.var.actor, c.req.param("id"), version, { sessionId: sessionOf(c), now: now() }) });
  });
  /** Make the decision a project rule (a person's is live; an agent's waits for a person, like any agent rule). */
  decisions.post("/:id/promote", async (c) => c.json(await promoteDecision(db, c.var.actor, c.req.param("id")), 201));

  /* ---------- /v1/comments ---------- */
  const comments = new Hono<AppEnv>();
  comments.use("*", auth);
  comments.use("/:id/*", async (c, next) => {
    await gateRecord(db, c.var.actor, "comment", c.req.param("id") ?? "", now());
    await next();
  });
  comments.use("/:id", async (c, next) => {
    await gateRecord(db, c.var.actor, "comment", c.req.param("id") ?? "", now());
    await next();
  });
  comments.patch("/:id", async (c) => {
    const { body } = await parseBody(c, CommentPatchBody);
    return c.json({ comment: await editComment(db, c.var.actor, c.req.param("id"), body) });
  });
  comments.delete("/:id", async (c) => c.json(await deleteComment(db, c.var.actor, c.req.param("id"))));
  comments.post("/:id/resolve", async (c) => {
    const { resolved } = await parseBody(c, ResolveBody, { optional: true });
    return c.json({ comment: await resolveComment(db, c.var.actor, c.req.param("id"), resolved !== false) });
  });

  /* ---------- /v1/brief ---------- */
  const brief = new Hono<AppEnv>();
  brief.use("*", auth);
  brief.get("/", async (c) => {
    const q = parseQuery(c, BriefQuery);
    return c.json(
      await getBrief(db, c.var.actor, { task: q.task, project: q.project, files: commaList(q.files, BRIEF_MAX_FILES), claudeMd: commaList(q.claudeMd, 5000), budget: q.budget, client: q.client, session: q.session ?? sessionOf(c) ?? undefined }, now()),
    );
  });
  brief.post("/", async (c) => {
    // A read, sent as POST for long lists: it needs the read scope like GET.
    const actor = c.var.actor;
    if (actor.type === "agent" && !actor.scopes.includes("tasks:read")) return c.json({ error: "forbidden" }, 403);
    const b = await parseBody(c, BriefBody);
    return c.json(await getBrief(db, c.var.actor, { task: b.task, project: b.project, files: b.files ?? [], claudeMd: b.claudeMd ?? [], budget: b.budget, client: b.client, session: b.session ?? sessionOf(c) ?? undefined }, now()));
  });

  /* ---------- /v1/events ---------- */
  const events = new Hono<AppEnv>();
  events.use("*", auth);
  events.post("/", async (c) => {
    const b = await parseBody(c, EventsBody);
    const page = b.task ? { task: b.task } : { project: b.project };
    await gateFor(db, c.var.actor, page, now());
    // No comments here: the plugin posts events from an async hook whose output the agent never reads.
    const r = await postEvents(db, c.var.actor, { page, sessionId: sessionOf(c), client: b.client, events: b.events }, now());
    return c.json({ accepted: r.accepted, dropped: r.dropped }, 201);
  });

  return { pages, blocks, decisions, comments, brief, events };
}
