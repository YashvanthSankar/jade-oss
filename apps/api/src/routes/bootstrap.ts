import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { requireActor } from "../auth/middleware.js";
import type { AppDeps, AppEnv } from "../auth/types.js";
import { agentKeys, users, workspaces } from "../db/schema.js";
import { maxVisibleActivityId } from "../ops/changes.js";
import { listProjects, listTasks } from "../ops/queries.js";
import { notFound } from "../ops/errors.js";

/** Everything the web app needs to start, then it follows /v1/changes from lastActivityId. */
export function bootstrapRoutes(deps: AppDeps) {
  const { db } = deps;
  const app = new Hono<AppEnv>();
  app.use("*", requireActor(deps));

  app.get("/", async (c) => {
    const actor = c.var.actor;
    // Read the cursor first: data fetched after it can only be newer, and replaying a change is harmless.
    const lastActivityId = await maxVisibleActivityId(db, actor);
    const [ws] = await db.select({ id: workspaces.id, name: workspaces.name }).from(workspaces).where(eq(workspaces.id, actor.workspaceId));
    if (!ws) throw notFound("workspace");
    let me: { id: string; name: string; email: string | null };
    let role: string;
    if (actor.type === "agent") {
      const [k] = await db.select({ name: agentKeys.name }).from(agentKeys).where(eq(agentKeys.keyId, actor.keyId));
      me = { id: actor.keyId, name: k?.name ?? "agent", email: null };
      role = "agent";
    } else {
      const [u] = await db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(eq(users.id, actor.userId));
      if (!u) throw notFound("user");
      me = u;
      role = actor.role;
    }
    const [projects, tasks] = await Promise.all([listProjects(db, actor), listTasks(db, actor, { includeDone: true })]);
    return c.json({ me, workspace: ws, role, projects, tasks, lastActivityId });
  });
  return app;
}
