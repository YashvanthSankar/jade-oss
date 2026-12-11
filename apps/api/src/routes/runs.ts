import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { requireActor } from "../auth/middleware.js";
import type { AppDeps, AppEnv } from "../auth/types.js";
import { workspaces } from "../db/schema.js";
import { forbidden } from "../ops/errors.js";
import { answerRun, clearLoopFlag, handOff, pauseRun, resumeRun, takeBack, undoRun } from "../ops/runActions.js";
import { getRun, listRuns, runStats } from "../ops/runQueries.js";
import { historyCutoff } from "../billing/gate.js";
import { notFound } from "../ops/errors.js";
import { FREE_LIMITS } from "../billing/config.js";
import { leaseMinutes } from "../ops/runs.js";
import { AnswerBody, HandoffBody, TakeBackBody, UndoRunBody, WorkspaceSettingsBody } from "./bodies.js";
import { parseBody } from "./http.js";

/**
 * Mission control over REST (Task 25), people only (agent keys get 403): live runs and the last day's, a run with
 * its events, the 7-day stats, and what a person does to a run: pause, resume, answer, take back, hand off, undo the
 * run, clear a loop flag. Changes to tasks and notes are change groups (Undo with POST /v1/undo/:groupId).
 */
export function runRoutes(deps: AppDeps) {
  const { db } = deps;
  const now = deps.now ?? (() => new Date());
  const app = new Hono<AppEnv>();
  app.use("*", requireActor(deps, { userOnly: true }));

  app.get("/", async (c) => {
    const t = now();
    const list = await listRuns(db, c.var.actor, t);
    // Free keeps 7 days of run history in view (Task 27): older ended runs are hidden here, never deleted.
    const cutoff = await historyCutoff(db, c.var.actor.workspaceId, t);
    if (!cutoff) return c.json(list);
    return c.json({ ...list, recent: list.recent.filter((r) => new Date(r.endedAt ?? r.startedAt).getTime() >= cutoff.getTime()), historyDays: FREE_LIMITS.historyDays });
  });
  app.get("/stats", async (c) => c.json(await runStats(db, c.var.actor, now())));
  app.get("/:id", async (c) => {
    const run = await getRun(db, c.var.actor, c.req.param("id"));
    // Free (Task 27): a run that ended more than 7 days ago is hidden (kept, and shown again on a paid plan).
    const cutoff = await historyCutoff(db, c.var.actor.workspaceId, now());
    const ended = run.run.endedAt;
    if (cutoff && ended && new Date(ended).getTime() < cutoff.getTime()) throw notFound("run");
    return c.json(run);
  });

  app.post("/:id/pause", async (c) => c.json({ run: await pauseRun(db, c.var.actor, c.req.param("id"), now()) }));
  app.post("/:id/resume", async (c) => c.json({ run: await resumeRun(db, c.var.actor, c.req.param("id"), now()) }));
  app.post("/:id/answer", async (c) => {
    const { text } = await parseBody(c, AnswerBody);
    return c.json(await answerRun(db, c.var.actor, c.req.param("id"), text, now()));
  });
  app.post("/:id/take-back", async (c) => {
    const { note } = await parseBody(c, TakeBackBody, { optional: true });
    return c.json(await takeBack(db, c.var.actor, c.req.param("id"), { note }, now()));
  });
  app.post("/:id/handoff", async (c) => {
    const { to, note } = await parseBody(c, HandoffBody);
    return c.json(await handOff(db, c.var.actor, c.req.param("id"), to, { note }, now()));
  });
  app.post("/:id/undo", async (c) => {
    const { force } = await parseBody(c, UndoRunBody, { optional: true });
    const r = await undoRun(db, c.var.actor, c.req.param("id"), { force: force === true });
    return c.json(r, r.ok ? 200 : 409);
  });
  app.post("/:id/clear-flag", async (c) => {
    const run = await clearLoopFlag(db, c.var.actor, c.req.param("id"), now());
    // The repeat-call count starts over: only a new window's worth of fresh repeats flags it again.
    deps.loops.reset(run.agent.keyId);
    return c.json({ run });
  });
  return app;
}

/** /v1/workspace/settings: the claim lease (Task 25). Everyone signed in reads it; only the owner changes it. */
export function workspaceRoutes(deps: AppDeps) {
  const { db } = deps;
  const app = new Hono<AppEnv>();
  app.use("*", requireActor(deps, { userOnly: true }));
  app.get("/settings", async (c) => c.json({ claimLeaseMinutes: await leaseMinutes(db, c.var.actor.workspaceId) }));
  app.patch("/settings", async (c) => {
    const actor = c.var.actor;
    if (actor.type !== "user" || actor.role !== "owner") throw forbidden("only the workspace owner can change this");
    const { claimLeaseMinutes } = await parseBody(c, WorkspaceSettingsBody);
    await db.update(workspaces).set({ claimLeaseMinutes }).where(eq(workspaces.id, actor.workspaceId));
    return c.json({ claimLeaseMinutes });
  });
  return app;
}
