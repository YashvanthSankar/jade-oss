import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { asc, eq, sql } from "drizzle-orm";
import { expect } from "vitest";
import type { DbHandle } from "./client.js";
import { activity, agentKeys, projects, taskNotes, tasks, workspaces } from "./schema.js";

/**
 * The check for migration 0011 (Task 24), shared by the PGlite test and the real-Postgres one: seeds old-style
 * descriptions (and the activity rows the old add_note wrote), runs the migration's SQL again in one transaction
 * as the migrator does, and checks the notes, the descriptions, the backup table and a second run.
 */
export const MOVE = readFileSync(fileURLToPath(new URL("../../drizzle/0011_move_notes_to_timeline.sql", import.meta.url)), "utf8");
const runMove = (h: DbHandle) =>
  h.db.transaction(async (tx) => {
  for (const stmt of MOVE.split("--> statement-breakpoint")) if (stmt.trim()) await tx.execute(sql.raw(stmt));
  });
const rowsOf = <T>(res: unknown): T[] => (Array.isArray(res) ? res : (res as { rows: T[] }).rows) as T[];

export async function checkNotesMove(h: DbHandle): Promise<void> {
  const [ws] = await h.db.insert(workspaces).values({ name: "W" }).returning();
  const [p] = await h.db.insert(projects).values({ workspaceId: ws!.id, key: "ORB", name: "Orbit", color: "#000000" }).returning();
  const key = (keyId: string, name: string) => ({ keyId, workspaceId: ws!.id, name, secretHash: "x", projectIds: [], scopes: [] });
  await h.db.insert(agentKeys).values([key("k1aaaaaaaaaaaaaa", "Claude · orbit-app"), key("k2aaaaaaaaaaaaaa", "Twin"), key("k3aaaaaaaaaaaaaa", "Twin")]);
  const updatedAt = new Date("2026-12-08T12:00:00.000Z");
  const task = async (number: number, description: string) =>
    (await h.db.insert(tasks).values({ workspaceId: ws!.id, projectId: p!.id, number, title: `t${number}`, description, updatedAt }).returning())[0]!;
  const a = await task(
    1,
    "Human text here.\n\nSecond paragraph.\n\n— Claude · orbit-app, 2026-12-09T10:24:00.000Z: Fixed the redirect; PR #482.\n\n— Twin, 2026-12-09T11:00:00.000Z: two\nlines, with: commas",
  );
  const b = await task(2, "— Gone key, 2026-12-08T09:00:00.000Z: only a note");
  const c = await task(3, "Plain — no notes, 2026 here.\n\n— not a stamp: text");
  // The agent appended a note; then a person typed under it. The old add_note activity row shows what the agent wrote.
  const agentWrote = "Ship the login fix.\n\n— Claude · orbit-app, 2026-12-09T09:00:00.000Z: Started; the callback reads ?next.";
  const d = await task(4, `${agentWrote}\n\nSam: please keep the old param for one release.`);
  const actRow = (taskId: string, actorType: string, description: string, undoneAt: Date | null = null) => ({
    workspaceId: ws!.id,
    groupId: crypto.randomUUID(),
    actorType,
    actorId: actorType === "agent" ? "k1aaaaaaaaaaaaaa" : null,
    entityType: "task",
    entityId: taskId,
    action: "update",
    before: { description: "" },
    after: { description },
    undoneAt,
  });
  await h.db.insert(activity).values([
    actRow(d.id, "agent", "Ship the login fix."), // an older agent write
    actRow(d.id, "agent", agentWrote),
    actRow(d.id, "user", `${agentWrote}\n\nSam: please keep the old param for one release.`),
  ]);
  // A tail that can't be told apart (the agent's last write isn't a prefix any more): it moves with the note.
  const e = await task(5, "Edited head.\n\n— Claude · orbit-app, 2026-12-09T09:30:00.000Z: Note.\n\nPerson text after.");
  await h.db.insert(activity).values(actRow(e.id, "agent", "Old head.\n\n— Claude · orbit-app, 2026-12-09T09:30:00.000Z: Note."));
  // A stamp-shaped line with an impossible time: the migration goes on, the note keeps the task's updated_at.
  const f = await task(6, "Head.\n\n— Claude · orbit-app, 2026-02-31T10:00:00.000Z: impossible day\n\n— Claude · orbit-app, 2026-13-01T25:00:00.000Z: impossible month");

  await runMove(h);
  const desc = async (id: string) => (await h.db.select({ d: tasks.description }).from(tasks).where(eq(tasks.id, id)))[0]!.d;
  expect(await desc(a.id)).toBe("Human text here.\n\nSecond paragraph.");
  expect(await desc(b.id)).toBe("");
  expect(await desc(c.id)).toBe("Plain — no notes, 2026 here.\n\n— not a stamp: text");
  expect(await desc(d.id)).toBe("Ship the login fix.\n\nSam: please keep the old param for one release.");
  expect(await desc(e.id)).toBe("Edited head.");
  expect(await desc(f.id)).toBe("Head.");

  const notes = await h.db.select().from(taskNotes).orderBy(asc(taskNotes.createdAt), asc(taskNotes.body));
  expect(notes.map((n) => [n.taskId, n.kind, n.authorType, n.authorName, n.authorAgentKeyId, n.body, n.createdAt.toISOString()])).toEqual([
    [b.id, "note", "agent", "Gone key", null, "only a note", "2026-12-08T09:00:00.000Z"],
    [f.id, "note", "agent", "Claude · orbit-app", "k1aaaaaaaaaaaaaa", "impossible day", updatedAt.toISOString()],
    [f.id, "note", "agent", "Claude · orbit-app", "k1aaaaaaaaaaaaaa", "impossible month", updatedAt.toISOString()],
    [d.id, "note", "agent", "Claude · orbit-app", "k1aaaaaaaaaaaaaa", "Started; the callback reads ?next.", "2026-12-09T09:00:00.000Z"],
    [e.id, "note", "agent", "Claude · orbit-app", "k1aaaaaaaaaaaaaa", "Note.\n\nPerson text after.", "2026-12-09T09:30:00.000Z"],
    [a.id, "note", "agent", "Claude · orbit-app", "k1aaaaaaaaaaaaaa", "Fixed the redirect; PR #482.", "2026-12-09T10:24:00.000Z"],
    // Two keys share the name "Twin": the note keeps the name and links no key.
    [a.id, "note", "agent", "Twin", null, "two\nlines, with: commas", "2026-12-09T11:00:00.000Z"],
  ]);

  // Every changed description was backed up, as it was; untouched ones weren't.
  const backup = async () => rowsOf<{ task_id: string; description: string }>(await h.db.execute(sql`select task_id, description from task_descriptions_pre_0011 order by description`));
  const saved = await backup();
  expect(saved.map((r) => r.task_id).sort()).toEqual([a.id, b.id, d.id, e.id, f.id].sort());
  expect(saved.find((r) => r.task_id === d.id)!.description).toBe(`${agentWrote}\n\nSam: please keep the old param for one release.`);

  // Running it again moves nothing and changes nothing.
  await runMove(h);
  expect(await h.db.select().from(taskNotes)).toHaveLength(7);
  expect(await desc(a.id)).toBe("Human text here.\n\nSecond paragraph.");
  expect(await desc(d.id)).toBe("Ship the login fix.\n\nSam: please keep the old param for one release.");
  expect(await backup()).toHaveLength(5);
}
