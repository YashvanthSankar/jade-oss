import type { Actor } from "@jade/core";
import { and, eq } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { activity, members, projectMembers, users, workspaces } from "../db/schema.js";
import { applyOps } from "./engine.js";

type Role = "owner" | "member" | "viewer";
export type UserActor = Extract<Actor, { type: "user" }>;

/** A fresh workspace with an owner, a member and a viewer, plus helpers. Shared by PGlite and pg tests. */
export async function seed(db: Db) {
  const tag = Math.random().toString(36).slice(2);
  const [ws] = await db.insert(workspaces).values({ name: `W-${tag}` }).returning();
  const workspaceId = ws!.id;
  const mkUser = async (name: string, role: Role): Promise<UserActor> => {
    const [u] = await db.insert(users).values({ name, email: `${name}-${tag}@x.co` }).returning();
    await db.insert(members).values({ workspaceId, userId: u!.id, role });
    return { type: "user", userId: u!.id, workspaceId, role };
  };
  const owner = await mkUser("owner", "owner");
  const member = await mkUser("member", "member");
  const viewer = await mkUser("viewer", "viewer");
  const ai: Actor = { ...owner, type: "ai" };
  const agent = (projectIds: string[], scopes: ("tasks:read" | "tasks:write" | "docs:write")[] = ["tasks:read", "tasks:write"]): Actor => ({
    type: "agent",
    keyId: `key_${Math.random().toString(36).slice(2, 10)}`,
    workspaceId,
    projectIds,
    scopes,
  });
  const project = async (key: string, extra: { private?: boolean } = {}, by: Actor = owner) => {
    const { results } = await applyOps(db, by, [{ op: "project.create", key, name: key, ...extra }]);
    return results[0] as { id: string; key: string };
  };
  const task = async (projectId: string, title = "A task", by: Actor = owner, extra: Record<string, unknown> = {}) => {
    const { results, groupId } = await applyOps(db, by, [{ op: "task.create", projectId, title, ...extra }]);
    return { ...(results[0] as { id: string; ref: string; number: number }), groupId };
  };
  const addProjectMember = (projectId: string, userId: string) => db.insert(projectMembers).values({ projectId, userId });
  const rows = (groupId?: string) =>
    db
      .select()
      .from(activity)
      .where(groupId ? and(eq(activity.workspaceId, workspaceId), eq(activity.groupId, groupId)) : eq(activity.workspaceId, workspaceId))
      .orderBy(activity.id);
  return { workspaceId, owner, member, viewer, ai, agent, project, task, addProjectMember, rows };
}
export type Seed = Awaited<ReturnType<typeof seed>>;
