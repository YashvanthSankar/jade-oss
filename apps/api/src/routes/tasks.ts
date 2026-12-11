import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { requireActor } from "../auth/middleware.js";
import type { AppDeps, AppEnv } from "../auth/types.js";
import { projects as projectsTable } from "../db/schema.js";
import { eq } from "drizzle-orm";
import { visibleProjectIds } from "../ops/access.js";
import { asAgent, claimTask, completeTask, releaseTask } from "../ops/agentTasks.js";
import { answerForAgent, askHuman, gateAgent, reportProgress, taskForGate } from "../ops/runActions.js";
import { taskRuns } from "../ops/runQueries.js";
import { applyOps } from "../ops/engine.js";
import { notFound } from "../ops/errors.js";
import { addNote, checkpointTask } from "../ops/memoryActions.js";
import { deliverComments } from "../ops/notebook.js";
import type { Actor } from "@jade/core";
import { memoryPack, projectFor, resumePacket, taskTimeline } from "../ops/memoryQueries.js";
import { getTask, listTasks, resolveTaskId, taskActivity } from "../ops/queries.js";
import {
  AskBody,
  CheckpointBody,
  ClaimBody,
  CompleteBody,
  NoteBody,
  ProgressBody,
  ReleaseBody,
  TaskActivityQuery,
  TaskCreateBody,
  TaskGetQuery,
  TaskMoveBody,
  TaskPatchBody,
  TasksQuery,
} from "./bodies.js";
import { parseBody, parseQuery } from "./http.js";

export function taskRoutes(deps: AppDeps) {
  const { db } = deps;
  const now = deps.now ?? (() => new Date());
  const app = new Hono<AppEnv>();
  app.use("*", requireActor(deps));
  // An agent's request about a task renews its claim's lease, and is refused while a person paused its run (Task 25).
  const gate = createMiddleware<AppEnv>(async (c, next) => {
    const actor = c.var.actor;
    if (actor.type === "agent") {
      const t = await taskForGate(db, actor, c.req.param("idOrRef") ?? "");
      if (t) await gateAgent(db, actor, t, now());
    }
    await next();
  });
  /** People's comments the agent hasn't seen (Notebook): quoted, given once, in its next call about the task. */
  const commentsFor = async (actor: Actor, taskId: string) => {
    const { comments, text } = await deliverComments(db, actor, taskId, "rest", now());
    return comments.length ? { comments, commentsText: text } : {};
  };
  app.use("/:idOrRef", gate);
  app.use("/:idOrRef/*", gate);

  app.get("/", async (c) => {
    const q = parseQuery(c, TasksQuery);
    return c.json({ tasks: await listTasks(db, c.var.actor, { projectKey: q.projectKey, status: q.status, includeDone: q.includeDone === "true" }) });
  });

  /**
   * One task. ?include=memory adds its latest checkpoint and the project's memory pack (what get_task gives agents).
   * For an agent key, the person's answer to its question comes back once as `answer` (Task 25).
   */
  app.get("/:idOrRef", async (c) => {
    const { include } = parseQuery(c, TaskGetQuery);
    const actor = c.var.actor;
    const task = await getTask(db, actor, c.req.param("idOrRef"));
    const answer = actor.type === "agent" ? { answer: await answerForAgent(db, actor, task.id, now()), ...(await commentsFor(actor, task.id)) } : {};
    if (include !== "memory") return c.json({ task, ...answer });
    const { checkpoint } = await taskTimeline(db, actor, task.id);
    const memory = await memoryPack(db, actor, await projectFor(db, actor, task.projectId), now());
    return c.json({ task, ...answer, checkpoint, memory });
  });

  /** The task's agent runs (newest first) and their events: the drawer's run timeline (Task 25). */
  app.get("/:idOrRef/runs", async (c) => c.json(await taskRuns(db, c.var.actor, c.req.param("idOrRef"))));

  /** report_progress: one line on what the agent is doing, shown live (agent keys with a live run on the task). */
  app.post("/:idOrRef/progress", async (c) => {
    const { note, ...meta } = await parseBody(c, ProgressBody);
    return c.json({ run: await reportProgress(db, asAgent(c.var.actor), c.req.param("idOrRef"), note, meta, now()) });
  });

  /** ask_human: the run waits on a person; the answer comes back on the agent's next GET of the task. */
  app.post("/:idOrRef/ask", async (c) => {
    const { question } = await parseBody(c, AskBody);
    return c.json({ run: await askHuman(db, asAgent(c.var.actor), c.req.param("idOrRef"), question, now()) });
  });

  /** complete_task: done; the agent's run ends, with the usage it reports (optional, shown as reported). */
  app.post("/:idOrRef/complete", async (c) => {
    const { usage } = await parseBody(c, CompleteBody, { optional: true });
    return c.json(await completeTask(db, c.var.actor, c.req.param("idOrRef"), { usage }));
  });

  /** The task's timeline (Task 24): notes, checkpoints and system lines, oldest first, and the latest checkpoint. */
  app.get("/:idOrRef/notes", async (c) => {
    const { notes, checkpoint } = await taskTimeline(db, c.var.actor, c.req.param("idOrRef"));
    return c.json({ notes, checkpoint });
  });

  app.post("/:idOrRef/notes", async (c) => {
    const { text } = await parseBody(c, NoteBody);
    return c.json(await addNote(db, c.var.actor, c.req.param("idOrRef"), text), 201);
  });

  /** Save a checkpoint (MCP checkpoint). Its decisions are offered to project memory. */
  app.post("/:idOrRef/checkpoint", async (c) => {
    const body = await parseBody(c, CheckpointBody);
    const r = await checkpointTask(db, c.var.actor, c.req.param("idOrRef"), body);
    return c.json({ checkpoint: r.note, previous: r.previous, groupId: r.groupId, remembered: r.remembered, skipped: r.skipped }, 201);
  });

  /** The resume packet (MCP resume_task): task, checkpoint, latest notes, memory pack, and a paste-ready prompt. */
  app.get("/:idOrRef/resume", async (c) => {
    const actor = c.var.actor;
    const p = await resumePacket(db, actor, c.req.param("idOrRef"), now());
    return c.json(actor.type === "agent" ? { ...p, answer: await answerForAgent(db, actor, p.task.id, now()), ...(await commentsFor(actor, p.task.id)) } : p);
  });

  app.get("/:idOrRef/activity", async (c) => {
    const { limit } = parseQuery(c, TaskActivityQuery);
    return c.json({ activity: await taskActivity(db, c.var.actor, c.req.param("idOrRef"), limit) });
  });

  app.post("/", async (c) => {
    const actor = c.var.actor;
    const { projectKey, projectId, ...fields } = await parseBody(c, TaskCreateBody);
    let pid = projectId;
    if (!pid) {
      const visible = await visibleProjectIds(db, actor);
      const rows = await db.select({ id: projectsTable.id, key: projectsTable.key }).from(projectsTable).where(eq(projectsTable.workspaceId, actor.workspaceId));
      pid = rows.find((r) => r.key === projectKey!.toUpperCase() && visible.includes(r.id))?.id;
      if (!pid) throw notFound("project");
    }
    return c.json(await applyOps(db, actor, [{ op: "task.create", ...fields, projectId: pid }]), 201);
  });

  app.patch("/:idOrRef", async (c) => {
    const patch = await parseBody(c, TaskPatchBody);
    const id = await resolveTaskId(db, c.var.actor, c.req.param("idOrRef"));
    return c.json(await applyOps(db, c.var.actor, [{ op: "task.update", id, patch }]));
  });

  app.post("/:idOrRef/move", async (c) => {
    const body = await parseBody(c, TaskMoveBody);
    const id = await resolveTaskId(db, c.var.actor, c.req.param("idOrRef"));
    return c.json(await applyOps(db, c.var.actor, [{ op: "task.move", id, ...body }]));
  });

  app.delete("/:idOrRef", async (c) => {
    const id = await resolveTaskId(db, c.var.actor, c.req.param("idOrRef"));
    return c.json(await applyOps(db, c.var.actor, [{ op: "task.delete", id }]));
  });

  // Agents take tasks (Ruling 42): agent keys only; a person assigns in the app instead.
  app.post("/:idOrRef/claim", async (c) => {
    const actor = asAgent(c.var.actor);
    const meta = await parseBody(c, ClaimBody, { optional: true });
    const { run, ...r } = await claimTask(db, actor, c.req.param("idOrRef"), { meta, now: now() });
    // Like MCP claim_task: the last checkpoint and the memory pack come with the claim.
    const { checkpoint } = await taskTimeline(db, actor, r.task.id);
    const memory = await memoryPack(db, actor, await projectFor(db, actor, r.task.projectId), now());
    return c.json({ ...r, runId: run?.id ?? null, checkpoint, memory, ...(await commentsFor(actor, r.task.id)) });
  });

  app.post("/:idOrRef/release", async (c) => {
    const actor = asAgent(c.var.actor);
    const { note } = await parseBody(c, ReleaseBody, { optional: true });
    return c.json(await releaseTask(db, actor, c.req.param("idOrRef"), { note }));
  });

  app.post("/:idOrRef/restore", async (c) => {
    const id = await resolveTaskId(db, c.var.actor, c.req.param("idOrRef"));
    return c.json(await applyOps(db, c.var.actor, [{ op: "task.restore", id }]));
  });
  return app;
}
