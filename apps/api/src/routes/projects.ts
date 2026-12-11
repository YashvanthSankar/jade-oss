import { Hono } from "hono";
import { requireActor } from "../auth/middleware.js";
import type { AppDeps, AppEnv } from "../auth/types.js";
import { applyOps } from "../ops/engine.js";
import { listProjects } from "../ops/queries.js";
import { ProjectCreateBody, ProjectPatchBody } from "./bodies.js";
import { parseBody } from "./http.js";

export function projectRoutes(deps: AppDeps) {
  const { db } = deps;
  const app = new Hono<AppEnv>();
  app.use("*", requireActor(deps));

  app.get("/", async (c) => c.json({ projects: await listProjects(db, c.var.actor) }));

  app.post("/", async (c) => {
    const body = await parseBody(c, ProjectCreateBody);
    return c.json(await applyOps(db, c.var.actor, [{ op: "project.create", ...body }]), 201);
  });

  app.patch("/:id", async (c) => {
    const patch = await parseBody(c, ProjectPatchBody);
    return c.json(await applyOps(db, c.var.actor, [{ op: "project.update", id: c.req.param("id"), patch }]));
  });

  app.post("/:id/archive", async (c) =>
    c.json(await applyOps(db, c.var.actor, [{ op: "project.archive", id: c.req.param("id") }])),
  );
  return app;
}
