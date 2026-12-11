import type { Op, Project } from "@jade/core";
import { and, eq } from "drizzle-orm";
import { projectMembers, projects } from "../db/schema.js";
import { assertMayWrite, requireProject } from "./access.js";
import { type Ctx, logChange, ProjectRevertSet } from "./context.js";
import { conflict, forbidden, OpsError } from "./errors.js";
import { changedFields, pick, toColumns, toProject } from "./serialize.js";

type OpOf<K extends Op["op"]> = Extract<Op, { op: K }>;

/** The Inbox's muted grey; used when no colour is given. */
export const DEFAULT_PROJECT_COLOR = "#8a8984";

/** A non-owner who makes a project private stays able to see it. */
async function keepCreatorAccess(ctx: Ctx, projectId: string): Promise<void> {
  const a = ctx.actor;
  if (a.type === "agent" || a.role === "owner") return;
  await ctx.tx.insert(projectMembers).values({ projectId, userId: a.userId }).onConflictDoNothing();
}

export async function createProject(ctx: Ctx, op: OpOf<"project.create">): Promise<Project> {
  const { tx, actor } = ctx;
  assertMayWrite(actor, "project");
  const taken = await tx
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.workspaceId, actor.workspaceId), eq(projects.key, op.key)));
  if (taken.length) throw conflict("key_taken", "project key is already used");
  const [row] = await tx
    .insert(projects)
    .values({
      workspaceId: actor.workspaceId,
      key: op.key,
      name: op.name,
      color: op.color ?? DEFAULT_PROJECT_COLOR,
      private: op.private ?? false,
    })
    .returning();
  if (row!.private) await keepCreatorAccess(ctx, row!.id);
  const p = toProject(row!);
  await logChange(ctx, "project", p.id, "create", null, p);
  return p;
}

/** The one path for changing a project; logs only the fields that actually change. */
async function changeProject(ctx: Ctx, id: string, next: (cur: Project) => Record<string, unknown>): Promise<Project> {
  const { tx, actor } = ctx;
  assertMayWrite(actor, "project");
  const row = await requireProject(tx, actor, id, "project");
  const cur = toProject(row);
  const set = Object.fromEntries(Object.entries(next(cur)).filter(([, v]) => v !== undefined));
  const changed = changedFields(cur, set);
  if (!changed.length) return cur;
  if (changed.includes("private") && actor.type !== "agent" && actor.role !== "owner") {
    throw forbidden("only the workspace owner can change whether a project is private");
  }
  const [updated] = await tx
    .update(projects)
    .set({ ...(toColumns(pick(set, changed)) as Partial<typeof projects.$inferInsert>), updatedAt: ctx.now })
    .where(eq(projects.id, id))
    .returning();
  if (set.private === true) await keepCreatorAccess(ctx, id);
  const after = toProject(updated!);
  await logChange(ctx, "project", id, "update", pick(cur, changed), pick(after, changed));
  return after;
}

export const updateProject = (ctx: Ctx, op: OpOf<"project.update">) => changeProject(ctx, op.id, () => op.patch);

export const archiveProject = (ctx: Ctx, id: string) =>
  changeProject(ctx, id, (cur) => (cur.archivedAt ? {} : { archivedAt: ctx.now.toISOString() }));

/** Undo only: write logged `before` values back (e.g. un-archive). */
export function revertProject(ctx: Ctx, id: string, set: Record<string, unknown>): Promise<Project> {
  const parsed = ProjectRevertSet.safeParse(set);
  if (!parsed.success) throw new OpsError("validation", "cannot revert these fields", parsed.error.issues);
  return changeProject(ctx, id, () => parsed.data);
}
