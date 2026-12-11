import { expect } from "vitest";
import { eq } from "drizzle-orm";
import type { Db } from "./client.js";
import { nextTaskNumber } from "./client.js";
import { activity, members, projects, sessions, tasks, users, workspaces } from "./schema.js";

/** Shared by the PGlite and real-Postgres tests: task numbers count per project. */
export async function checkTaskNumbering(db: Db) {
  const [ws] = await db.insert(workspaces).values({ name: "W" }).returning();
  const mk = async (key: string) =>
    (await db.insert(projects).values({ workspaceId: ws!.id, key, name: key, color: "#000" }).returning())[0]!;
  const a = await mk("AAA");
  const b = await mk("BBB");
  const add = (projectId: string, workspaceId: string) =>
    db.transaction(async (tx) => {
      const number = await nextTaskNumber(tx, projectId);
      await tx.insert(tasks).values({ workspaceId, projectId, number, title: `t${number}` });
      return number;
    });
  expect(await add(a.id, ws!.id)).toBe(1);
  expect(await add(a.id, ws!.id)).toBe(2);
  expect(await add(b.id, ws!.id)).toBe(1);
  // concurrent callers never collide
  const nums = await Promise.all([add(a.id, ws!.id), add(a.id, ws!.id), add(a.id, ws!.id)]);
  expect([...nums].sort((a, b) => a - b)).toEqual([3, 4, 5]);
  const own = await db.select().from(tasks).where(eq(tasks.workspaceId, ws!.id));
  expect(own).toHaveLength(6);
}

/** Cascade and constraint behaviour; shared by PGlite and real Postgres. */
export async function checkCascades(db: Db) {
  const tag = Math.random().toString(36).slice(2);
  const [ws] = await db.insert(workspaces).values({ name: "C" }).returning();
  const [u] = await db.insert(users).values({ name: "U", email: `${tag}@x.co` }).returning();
  const [p] = await db.insert(projects).values({ workspaceId: ws!.id, key: "CAS", name: "c", color: "#000" }).returning();
  const base = { workspaceId: ws!.id, projectId: p!.id, title: "t" };
  const [t] = await db.insert(tasks).values({ ...base, number: 1, assigneeUserId: u!.id }).returning();
  await db.insert(sessions).values({ userId: u!.id, tokenHash: `h${tag}`, expiresAt: new Date(Date.now() + 1e6) });
  await db.insert(members).values({ workspaceId: ws!.id, userId: u!.id, role: "member" });
  await db.insert(activity).values({
    workspaceId: ws!.id, groupId: crypto.randomUUID(), actorType: "user", entityType: "task", entityId: t!.id, action: "create",
  });

  await expect(db.insert(tasks).values({ ...base, number: 2, kind: "epic" })).rejects.toThrow();
  await expect(db.insert(tasks).values({ ...base, number: 3, severity: "extreme" })).rejects.toThrow();

  await db.delete(users).where(eq(users.id, u!.id));
  expect(await db.select().from(sessions).where(eq(sessions.userId, u!.id))).toHaveLength(0);
  expect(await db.select().from(members).where(eq(members.userId, u!.id))).toHaveLength(0);
  const [after] = await db.select().from(tasks).where(eq(tasks.id, t!.id));
  expect(after?.assigneeUserId).toBeNull();

  await db.delete(workspaces).where(eq(workspaces.id, ws!.id));
  expect(await db.select().from(projects).where(eq(projects.workspaceId, ws!.id))).toHaveLength(0);
  expect(await db.select().from(tasks).where(eq(tasks.workspaceId, ws!.id))).toHaveLength(0);
  expect(await db.select().from(activity).where(eq(activity.workspaceId, ws!.id))).toHaveLength(0);
}
