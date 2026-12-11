import { type Actor, type MemoryEvidence, type MemoryKind, type Op, reviewAfterFor, secretKind } from "@jade/core";
import { and, eq } from "drizzle-orm";
import { memoryEntries } from "../db/schema.js";
import { actorView } from "../webhooks/outbox.js";
import { assertMayWrite, requireProject, requireTask } from "./access.js";
import { type Ctx, logChange, MemoryRevertSet } from "./context.js";
import { conflict, forbidden, notFound, OpsError, secretRejected } from "./errors.js";
import { changedFields, type MemoryEntry, memoryJson, type MemoryRow, pick, toColumns } from "./serialize.js";

/**
 * Project memory writes (Task 24, spec Part A). Every write is an op: one activity row per entry change, so the
 * change feed, receipts and Undo work as for tasks. The rules:
 * - memory follows project access: reading needs the project visible, writing needs task-write rights there
 *   (people who aren't viewers; agent keys with tasks:write and the project in reach);
 * - a rule binds every agent, so only a person makes one: an agent's rule lands as needs_review, and agents can't
 *   edit, archive or supersede rules;
 * - agents correct memory by superseding or archiving ("forget"), never by editing in place;
 * - text that looks like a key or token is refused (the secret guard).
 */

type OpOf<K extends Op["op"]> = Extract<Op, { op: K }>;
const isPerson = (a: Actor) => a.type !== "agent";

/** Refuses text that looks like a key or token. */
export function guardSecret(field: string, ...texts: (string | undefined | null)[]): void {
  for (const t of texts) {
    const kind = t ? secretKind(t) : null;
    if (kind) throw secretRejected(field, kind);
  }
}

/** The entry, if its project is visible to the actor (else not_found), with write rights checked. */
async function loadWritable(ctx: Ctx, id: string): Promise<MemoryRow> {
  const { tx, actor } = ctx;
  assertMayWrite(actor, "tasks");
  const [row] = await tx.select().from(memoryEntries).where(and(eq(memoryEntries.id, id), eq(memoryEntries.workspaceId, actor.workspaceId)));
  if (!row) throw notFound("memory entry");
  try {
    await requireProject(tx, actor, row.projectId, "tasks");
  } catch (err) {
    if (err instanceof OpsError && err.code === "not_found") throw notFound("memory entry");
    throw err;
  }
  return row;
}

/** Evidence must name a task the actor can see; links are kept as given (already checked to be http(s)). */
async function checkEvidence(ctx: Ctx, evidence: MemoryEvidence | undefined): Promise<MemoryEvidence> {
  if (!evidence) return {};
  const out: MemoryEvidence = {};
  if (evidence.taskId) {
    await requireTask(ctx.tx, ctx.actor, evidence.taskId, "read");
    out.taskId = evidence.taskId;
  }
  if (evidence.urls?.length) {
    guardSecret("evidence", ...evidence.urls);
    out.urls = [...new Set(evidence.urls)];
  }
  return out;
}

/** Writes `set` on an entry and logs only what changed. No write and no log when nothing changes. */
async function changeEntry(ctx: Ctx, row: MemoryRow, set: Record<string, unknown>): Promise<MemoryEntry> {
  const cur = memoryJson(row);
  const changed = changedFields(cur as unknown as Record<string, unknown>, set);
  if (!changed.length) return cur;
  const [updated] = await ctx.tx
    .update(memoryEntries)
    .set({ ...(toColumns(pick(set, changed)) as Partial<typeof memoryEntries.$inferInsert>), updatedAt: ctx.now })
    .where(eq(memoryEntries.id, row.id))
    .returning();
  const after = memoryJson(updated!);
  await logChange(ctx, "memory", row.id, "update", pick(cur as unknown as Record<string, unknown>, changed), pick(after as unknown as Record<string, unknown>, changed));
  return after;
}

/** Inserts an entry for the actor (source = the actor, with its name now) and logs the create. */
async function insertEntry(
  ctx: Ctx,
  projectId: string,
  kind: MemoryKind,
  text: string,
  evidence: MemoryEvidence,
  paths: string[] = [],
): Promise<MemoryEntry> {
  const { tx, actor, now } = ctx;
  const who = await actorView(tx, actor);
  const person = isPerson(actor);
  const [row] = await tx
    .insert(memoryEntries)
    .values({
      workspaceId: actor.workspaceId,
      projectId,
      kind,
      text,
      // Rules bind every agent, so only a person makes one: an agent's rule waits for review.
      status: !person && kind === "rule" ? "needs_review" : "active",
      sourceType: actor.type,
      sourceUserId: actor.type === "agent" ? null : actor.userId,
      sourceAgentKeyId: actor.type === "agent" ? actor.keyId : null,
      sourceName: who.name,
      evidence,
      paths: [...new Set(paths)],
      confirmedAt: person ? now : null,
      reviewAfter: reviewAfterFor(kind, now),
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  const entry = memoryJson(row!);
  await logChange(ctx, "memory", entry.id, "create", null, entry as unknown as Record<string, unknown>);
  return entry;
}

export async function createMemory(ctx: Ctx, op: OpOf<"memory.create">): Promise<MemoryEntry> {
  const { tx, actor } = ctx;
  assertMayWrite(actor, "tasks");
  const project = await requireProject(tx, actor, op.projectId, "tasks");
  if (project.archivedAt) throw conflict("archived", "project is archived");
  guardSecret("text", op.text);
  const evidence = await checkEvidence(ctx, op.evidence);
  return insertEntry(ctx, project.id, op.kind, op.text, evidence, op.paths ?? []);
}

/** People only: edit text, kind or evidence in place. A person editing an entry has checked it: its review starts again. */
export async function updateMemory(ctx: Ctx, op: OpOf<"memory.update">): Promise<MemoryEntry> {
  if (!isPerson(ctx.actor)) throw forbidden("agent keys can't edit memory in place; use supersede");
  const row = await loadWritable(ctx, op.id);
  if (row.status === "superseded") throw conflict("superseded", "this entry was replaced by a newer one");
  const p = op.patch;
  guardSecret("text", p.text);
  const set: Record<string, unknown> = {};
  if (p.text !== undefined) set.text = p.text;
  if (p.kind !== undefined) set.kind = p.kind;
  if (p.evidence !== undefined) set.evidence = await checkEvidence(ctx, p.evidence);
  if (p.paths !== undefined) set.paths = [...new Set(p.paths)];
  if (!changedFields(memoryJson(row) as unknown as Record<string, unknown>, set).length) return memoryJson(row);
  set.confirmedAt = ctx.now.toISOString();
  set.reviewAfter = reviewAfterFor((p.kind ?? row.kind) as MemoryKind, ctx.now)?.toISOString() ?? null;
  return changeEntry(ctx, row, set);
}

/** People only ("Keep"): active, checked now, review date restarted. Also brings an archived entry back. */
export async function keepMemory(ctx: Ctx, op: OpOf<"memory.keep">): Promise<MemoryEntry> {
  if (!isPerson(ctx.actor)) throw forbidden("only a person can approve memory");
  const row = await loadWritable(ctx, op.id);
  if (row.status === "superseded") throw conflict("superseded", "this entry was replaced by a newer one");
  return changeEntry(ctx, row, {
    status: "active",
    statusReason: null,
    confirmedAt: ctx.now.toISOString(),
    reviewAfter: reviewAfterFor(row.kind as MemoryKind, ctx.now)?.toISOString() ?? null,
  });
}

/** Archive ("forget"): out of the pack and the default lists; kept for the record with the reason. */
export async function archiveMemory(ctx: Ctx, op: OpOf<"memory.archive">): Promise<MemoryEntry> {
  const row = await loadWritable(ctx, op.id);
  if (!isPerson(ctx.actor) && row.kind === "rule") throw forbidden("rules are changed by people; ask the human");
  if (row.status === "archived" || row.status === "superseded") return memoryJson(row);
  guardSecret("reason", op.reason);
  return changeEntry(ctx, row, { status: "archived", statusReason: op.reason || null });
}

/**
 * Replace an entry with a corrected one: a new entry (same project, same kind unless given, the actor as source)
 * and the old one superseded, pointing at it. Two activity rows in the group, so one Undo reverses both.
 */
export async function supersedeMemory(ctx: Ctx, op: OpOf<"memory.supersede">): Promise<MemoryEntry> {
  const row = await loadWritable(ctx, op.id);
  const kind = op.kind ?? (row.kind as MemoryKind);
  if (!isPerson(ctx.actor) && (row.kind === "rule" || kind === "rule")) throw forbidden("rules are changed by people; propose one with remember");
  if (row.status !== "active" && row.status !== "needs_review") throw conflict("not_active", "only an active entry can be superseded");
  guardSecret("text", op.text);
  guardSecret("reason", op.reason);
  const next = await insertEntry(ctx, row.projectId, kind, op.text, {}, op.paths ?? row.paths ?? []);
  await changeEntry(ctx, row, { status: "superseded", supersededBy: next.id, statusReason: op.reason || null });
  return next;
}

/** Undo only: write logged `before` values back. */
export async function revertMemory(ctx: Ctx, id: string, set: Record<string, unknown>): Promise<MemoryEntry> {
  const parsed = MemoryRevertSet.safeParse(set);
  if (!parsed.success) throw new OpsError("validation", "cannot revert these fields", parsed.error.issues);
  const row = await loadWritable(ctx, id);
  return changeEntry(ctx, row, parsed.data);
}
