import { Hono } from "hono";
import { and, eq } from "drizzle-orm";
import { requireActor } from "../auth/middleware.js";
import type { AppDeps, AppEnv } from "../auth/types.js";
import { memoryEntries } from "../db/schema.js";
import { OpsError, notFound } from "../ops/errors.js";
import { remember, runOps } from "../ops/memoryActions.js";
import { listMemory, memoryMarkdown, projectFor, reviewList } from "../ops/memoryQueries.js";
import { resolveTaskId } from "../ops/queries.js";
import { MemoryArchiveBody, MemoryPatchBody, MemoryQuery, RememberBody, SupersedeBody } from "./bodies.js";
import { parseBody, parseQuery } from "./http.js";
import { RepoImport } from "@jade/core";
import { importRepo } from "../ops/import.js";

/**
 * Project memory over REST (Task 24): the same rules as the MCP tools (memory follows project access; an agent's
 * rule waits for review; near-duplicates come back instead of being saved; secrets are refused). Every write is
 * one change group: undo it with POST /v1/undo/:groupId.
 */

/** Under /v1/projects: a project's entries, remember, and the Markdown export. `:key` is a project key or id. */
export function projectMemoryRoutes(deps: AppDeps) {
  const { db } = deps;
  const now = deps.now ?? (() => new Date());
  const app = new Hono<AppEnv>();
  // Only these paths: projectRoutes (mounted at /projects too) runs its own auth, and a second run would count an
  // agent's request twice against its rate limit.
  const auth = requireActor(deps);
  app.use("/:key/memory", auth);
  app.use("/:key/memory.md", auth);
  app.use("/:key/import", auth);

  app.get("/:key/memory", async (c) => {
    const { q, status } = parseQuery(c, MemoryQuery);
    const project = await projectFor(db, c.var.actor, c.req.param("key"));
    const entries = await listMemory(db, c.var.actor, project, { q, filter: status ?? "current", now: now() });
    return c.json({ project: { id: project.id, key: project.key, name: project.name }, entries });
  });

  app.post("/:key/memory", async (c) => {
    const body = await parseBody(c, RememberBody);
    const r = await remember(db, c.var.actor, {
      project: c.req.param("key"),
      kind: body.kind,
      text: body.text,
      evidence: { task: body.task, urls: body.links },
      allowSimilar: body.allowSimilar,
      paths: body.paths,
    });
    return c.json(r, r.saved ? 201 : 200);
  });

  /**
   * The cold-start import (Notebook): repo facts the client gathered become the project's Overview and Architecture
   * notes, imported memory facts (waiting for review, but in briefs) and the CLAUDE.md dedupe list. Idempotent.
   */
  app.post("/:key/import", async (c) => {
    const body = await parseBody(c, RepoImport);
    const r = await importRepo(db, c.var.actor, c.req.param("key"), body, now());
    return c.json(r, r.dryRun ? 200 : 201);
  });

  /** The project's active memory as Markdown, laid out for a CLAUDE.md or AGENTS.md. */
  app.get("/:key/memory.md", async (c) => {
    const project = await projectFor(db, c.var.actor, c.req.param("key"));
    const md = await memoryMarkdown(db, c.var.actor, project, now());
    return c.body(md, 200, { "content-type": "text/markdown; charset=utf-8", "cache-control": "no-store" });
  });
  return app;
}

/** /v1/memory: what waits for review, and changes to one entry by id. */
export function memoryRoutes(deps: AppDeps) {
  const { db } = deps;
  const now = deps.now ?? (() => new Date());
  const app = new Hono<AppEnv>();
  app.use("*", requireActor(deps));

  /** Agent rules waiting for approval, entries past their review date, and possible duplicates. */
  app.get("/review", async (c) => {
    const items = await reviewList(db, c.var.actor, now());
    return c.json({ items, count: items.length });
  });

  /** People only: edit an entry's text, kind or evidence (task ref, links). Agents supersede instead. */
  app.patch("/:id", async (c) => {
    const actor = c.var.actor;
    const body = await parseBody(c, MemoryPatchBody);
    const id = c.req.param("id");
    const patch: Record<string, unknown> = {};
    if (body.text !== undefined) patch.text = body.text;
    if (body.kind !== undefined) patch.kind = body.kind;
    if (body.paths !== undefined) patch.paths = body.paths;
    if (body.task !== undefined || body.links !== undefined) {
      const [row] = await db
        .select({ evidence: memoryEntries.evidence })
        .from(memoryEntries)
        .where(and(eq(memoryEntries.id, id), eq(memoryEntries.workspaceId, actor.workspaceId)));
      if (!row) throw notFound("memory entry");
      const evidence = { ...row.evidence };
      if (body.task === null) delete evidence.taskId;
      else if (body.task !== undefined) {
        try {
          evidence.taskId = await resolveTaskId(db, actor, body.task);
        } catch (err) {
          if (err instanceof OpsError && err.code === "not_found") throw new OpsError("validation", "evidence task not found", [{ path: ["task"] }]);
          throw err;
        }
      }
      if (body.links !== undefined) {
        if (body.links.length) evidence.urls = body.links;
        else delete evidence.urls;
      }
      patch.evidence = evidence;
    }
    return c.json(await runOps(db, actor, [{ op: "memory.update", id, patch }]));
  });

  /** People only ("Keep"): approve a waiting entry, confirm one past its review date, or bring an archived one back. */
  app.post("/:id/keep", async (c) => c.json(await runOps(db, c.var.actor, [{ op: "memory.keep", id: c.req.param("id") }])));

  /** Archive ("forget"), with an optional reason. Agents can't archive rules. */
  app.post("/:id/archive", async (c) => {
    const { reason } = await parseBody(c, MemoryArchiveBody, { optional: true });
    return c.json(await runOps(db, c.var.actor, [{ op: "memory.archive", id: c.req.param("id"), reason }]));
  });

  /** Replace an entry with a corrected one; the old one is kept as superseded. */
  app.post("/:id/supersede", async (c) => {
    const body = await parseBody(c, SupersedeBody);
    return c.json(await runOps(db, c.var.actor, [{ op: "memory.supersede", id: c.req.param("id"), ...body }]), 201);
  });
  return app;
}
