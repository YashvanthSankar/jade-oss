import { type Actor, IssueType, type Op, type Project, type Receipt, Severity, Status, type Task, TaskKind, type TaskPatch } from "@jade/core";
import { createHash } from "node:crypto";
import { type ToolSet, tool } from "ai";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client.js";
import { activity, projects, tasks } from "../db/schema.js";
import { applyOps, type Entity } from "../ops/engine.js";
import { requireProject, requireTask } from "../ops/access.js";
import { notFound, OpsError } from "../ops/errors.js";
import { getTask, listProjects, listTasks } from "../ops/queries.js";
import { undoGroup } from "../ops/undo.js";
import { issuePaths } from "../routes/http.js";
import type { UserConfirmations } from "./confirmations.js";

/**
 * The tools Ask Jade uses. Reads go through the same queries as REST; every write tool is exactly one
 * applyOps group (one transaction: all or nothing) and returns a Receipt the UI shows with Undo.
 * Tools never throw: failures come back as { error, message } so the model can explain them.
 *
 * Confirmation is enforced here, not by the model (Rulings 28 and 29). A gated call returns
 * { needsConfirmation, confirmationKey, summary } and writes nothing. Gated calls: any delete; an undo whose
 * inverse deletes or archives anything or touches more than BULK_LIMIT entities; any force undo; and any
 * write that would take the tasks changed in this chat turn (all its steps together) past BULK_LIMIT.
 * The same call (same tool, same targets, same change) runs with confirmed: true only if this user pressed
 * Confirm on that key in the panel (POST /v1/chat/confirm), within the last 10 minutes, and the agreement
 * has not been used. Typed "yes" or anything the model writes can't unlock it.
 */

export type AiActor = Extract<Actor, { type: "ai" }>;
export const BULK_LIMIT = 10;
export const READ_TOOLS = ["search_tasks", "get_task"] as const;

const REF = "Task ref like UNS-12 (project key, dash, number).";
const ref = z.string().trim().min(1).max(20).describe(REF);
const refs = z.array(ref).min(1).max(200).describe("One or more task refs, e.g. [\"UNS-12\"].");
const priority = z.number().int().min(0).max(4).describe("0 none, 1 low, 2 medium, 3 high, 4 urgent.");
const date = z.iso.date().describe("YYYY-MM-DD.");
const title = z.string().trim().min(1).max(500);
const labels = z.array(z.string().trim().min(1).max(50)).max(20).describe("Replaces all labels.");
const confirmed = z
  .boolean()
  .optional()
  .describe("Set true only when repeating a call that returned needsConfirmation, after the user pressed Confirm. It has no effect otherwise.");

export interface NeedsConfirmation {
  needsConfirmation: true;
  /** Identifies the exact call (tool, targets, change); the person's Confirm records an agreement to it. */
  confirmationKey: string;
  summary: string;
  message: string;
}
/** A receipt from a call that ran on the user's agreement; its key is used up. */
export type ToolReceipt = Receipt & { confirmedKey?: string };
export interface ToolError {
  error: string;
  message: string;
}

const PRIORITY = ["none", "low", "medium", "high", "urgent"];
const STATUS: Record<Status, string> = { backlog: "Backlog", todo: "To do", in_progress: "In progress", blocked: "Blocked", done: "Done", cancelled: "Cancelled" };

function toolError(err: unknown): ToolError {
  if (err instanceof OpsError) {
    switch (err.code) {
      case "not_found":
        return { error: "not_found", message: `${err.message}. It may not exist or this user cannot see it.` };
      case "forbidden":
        return { error: "forbidden", message: "This user is not allowed to make that change." };
      case "validation": {
        const fields = issuePaths(err.details).filter(Boolean);
        return { error: "validation", message: `Invalid input${fields.length ? `: ${fields.join(", ")}` : ""}.` };
      }
      case "conflict": {
        const code = (err.details as { code?: unknown } | undefined)?.code;
        return { error: "conflict", message: `${err.message}${typeof code === "string" ? ` (${code})` : ""}.` };
      }
      case "already_undone":
        return { error: "already_undone", message: "That change was already undone." };
      case "payment_required":
        // Billing (Task 27): a Free limit (its own words), or this person is read-only on Free.
        if ((err.details as { kind?: string } | undefined)?.kind === "plan_limit") return { error: "plan_limit", message: `${err.message} Nothing was changed. The owner can upgrade in Settings → Billing.` };
        return { error: "payment_required", message: "This workspace is on Free, where only one person can make changes, so nothing was changed. The owner can upgrade in Settings → Billing." };
    }
  }
  const c = (err as { code?: unknown } | null)?.code;
  console.error(`ai tool error name=${(err as Error | null)?.name ?? "-"} code=${typeof c === "string" ? c : "-"}`);
  return { error: "internal_error", message: "Something went wrong on the server." };
}

const safe =
  <A, R>(fn: (args: A) => Promise<R>) =>
  async (args: A): Promise<R | ToolError> => {
    try {
      return await fn(args);
    } catch (err) {
      return toolError(err);
    }
  };

const isTask = (e: Entity): e is Task => "ref" in e;
const entitiesOf = (results: Entity[]): Receipt["entities"] => {
  const seen = new Set<string>();
  const out: Receipt["entities"] = [];
  for (const e of results) {
    if (seen.has(e.id)) continue;
    seen.add(e.id);
    out.push(isTask(e) ? { type: "task", id: e.id, ref: e.ref } : { type: "project", id: e.id });
  }
  return out;
};
const quote = (s: string) => `“${s.length > 60 ? `${s.slice(0, 57)}…` : s}”`;
/** " (UNS-1, UNS-2, …)" for a confirmation summary of more than one task, so the person sees which. */
const REFS_LISTED = 30;
const listed = (ts: { ref: string }[]) =>
  ts.length > 1 ? ` (${ts.slice(0, REFS_LISTED).map((t) => t.ref).join(", ")}${ts.length > REFS_LISTED ? `, +${ts.length - REFS_LISTED} more` : ""})` : "";
const many = (ts: { ref: string; title: string }[]) => (ts.length === 1 ? `${ts[0]!.ref} ${quote(ts[0]!.title)}` : `${ts.length} tasks`);
const confirm = (summary: string, confirmationKey: string): NeedsConfirmation => ({
  needsConfirmation: true,
  confirmationKey,
  summary,
  message:
    "Nothing was changed. Tell the user exactly this in a sentence. The panel shows them Confirm and Cancel buttons under it; only Confirm unlocks it. After they confirm, repeat this exact call with confirmed: true.",
});

/** A stable key for one call: tool + sorted targets + the change. */
function callKey(toolName: string, targets: string[], change: unknown): string {
  const canon = JSON.stringify([toolName, [...targets].sort(), change ?? null]);
  return createHash("sha256").update(canon).digest("hex").slice(0, 32);
}

/**
 * The confirmation keys a user may still agree to: needsConfirmation outputs in their stored history that
 * no receipt has used yet. POST /v1/chat/confirm accepts only these.
 */
export function pendingConfirmationKeys(history: { role: string; parts: unknown[] }[]): Set<string> {
  const keys = new Set<string>();
  for (const m of history) {
    if (m.role !== "assistant") continue;
    for (const part of m.parts as { type?: string; state?: string; output?: Record<string, unknown> }[]) {
      if (!part.type?.startsWith("tool-") || part.state !== "output-available" || !part.output) continue;
      const o = part.output;
      if (o.needsConfirmation === true && typeof o.confirmationKey === "string") keys.add(o.confirmationKey);
      if (typeof o.confirmedKey === "string") keys.delete(o.confirmedKey);
    }
  }
  return keys;
}

const NO_CONFIRMATIONS: UserConfirmations = { consume: () => false, release: () => {} };

/** A compact task for lists (descriptions are left out; use get_task for one in full). */
const brief = (t: Task) => ({
  ref: t.ref,
  title: t.title,
  status: t.status,
  priority: t.priority,
  due: t.due,
  labels: t.labels,
  kind: t.kind,
});

/** Describes a patch for a receipt: "due → 2026-12-14, priority → urgent". */
function describePatch(p: Record<string, unknown>): string {
  return Object.entries(p)
    .map(([k, v]) => {
      if (k === "priority") return `priority → ${PRIORITY[v as number] ?? v}`;
      if (k === "status") return `status → ${STATUS[v as Status] ?? v}`;
      if (k === "description" || k === "steps") return `${k} updated`;
      if (k === "title") return `title → ${quote(String(v))}`;
      if (v === null) return `${k} cleared`;
      if (Array.isArray(v)) return `${k} → ${v.join(", ") || "none"}`;
      return `${k} → ${String(v)}`;
    })
    .join(", ");
}

/** Resolves refs (deduped, in order) to visible tasks; an unknown ref names itself in the error. */
async function load(db: Db, actor: AiActor, list: string[]): Promise<Task[]> {
  const out: Task[] = [];
  const seen = new Set<string>();
  for (const r of list) {
    const key = r.trim().toUpperCase();
    if (seen.has(key)) continue;
    seen.add(key);
    try {
      out.push(await getTask(db, actor, key));
    } catch (err) {
      if (err instanceof OpsError && err.code === "not_found") throw new OpsError("not_found", `No task ${r}`);
      throw err;
    }
  }
  return out;
}

async function projectByKey(db: Db, actor: AiActor, key: string): Promise<Project> {
  const k = key.trim().toUpperCase();
  const p = (await listProjects(db, actor)).find((x) => x.key === k);
  if (!p) throw new OpsError("not_found", `No project ${k}`);
  return p;
}

/** Entities (with current refs) touched by a change group, for an undo receipt. */
async function groupEntities(db: Db, workspaceId: string, groupId: string): Promise<Receipt["entities"]> {
  const rows = await db
    .select({ type: activity.entityType, id: activity.entityId })
    .from(activity)
    .where(and(eq(activity.workspaceId, workspaceId), eq(activity.groupId, groupId)))
    .orderBy(activity.id);
  const taskIds = rows.filter((r) => r.type === "task").map((r) => r.id);
  const refs = new Map<string, string>();
  if (taskIds.length) {
    const ts = await db
      .select({ id: tasks.id, number: tasks.number, key: projects.key })
      .from(tasks)
      .innerJoin(projects, eq(projects.id, tasks.projectId))
      .where(inArray(tasks.id, taskIds));
    for (const t of ts) refs.set(t.id, `${t.key}-${t.number}`);
  }
  const seen = new Set<string>();
  const out: Receipt["entities"] = [];
  for (const r of rows) {
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    out.push(r.type === "task" ? { type: "task", id: r.id, ref: refs.get(r.id) } : { type: "project", id: r.id });
  }
  return out;
}

export function buildTools(db: Db, actor: AiActor, opts: { confirmations?: UserConfirmations } = {}): ToolSet {
  const confirmations = opts.confirmations ?? NO_CONFIRMATIONS;
  /** Tasks changed (or created) by this turn's write calls so far, across all steps. */
  const turnTasks = new Set<string>();

  /**
   * Decides synchronously (no await between check and reserve, so parallel calls in one step can't both
   * slip under the limit) whether a call may run. Returns the gate's answer or the key it consumed.
   */
  const gate = (g: { tool: string; targets: string[]; change?: unknown; always?: boolean; confirmed?: boolean; summary: () => string }) => {
    const key = callKey(g.tool, g.targets.filter((t) => !t.startsWith("new:")), g.change);
    const after = new Set([...turnTasks, ...g.targets]).size;
    const over = after > BULK_LIMIT;
    const gated = g.always === true || over;
    // consume() is synchronous and single-use, so parallel or concurrent turns can't both spend one agreement.
    if (gated && !(g.confirmed === true && confirmations.consume(key))) {
      const why = over && !g.always ? ` This reply would change ${after} tasks in all (more than ${BULK_LIMIT}).` : "";
      return { ask: confirm(`${g.summary()}${why}`, key) };
    }
    for (const t of g.targets) turnTasks.add(t);
    return { usedKey: gated ? key : undefined };
  };

  const write = async (ops: Op[], summary: (results: Entity[]) => string, usedKey?: string): Promise<ToolReceipt> => {
    let applied;
    try {
      applied = await applyOps(db, actor, ops);
    } catch (err) {
      // Nothing was written (one transaction), so the agreement is not used up.
      if (usedKey) confirmations.release(usedKey);
      throw err;
    }
    const { groupId, results } = applied;
    const receipt: ToolReceipt = { groupId, summary: summary(results), entities: entitiesOf(results) };
    if (usedKey) receipt.confirmedKey = usedKey;
    return receipt;
  };

  const read = {
    search_tasks: tool({
      description:
        "Find tasks by words in the ref, title, description or labels, and/or by project and status. Open tasks only unless includeDone is true or a status is given. Returns compact tasks (no descriptions).",
      inputSchema: z.object({
        query: z.string().trim().max(200).optional().describe("Words to look for (case-insensitive). Omit to list."),
        projectKey: z.string().trim().max(5).optional().describe("Project key such as UNS."),
        status: Status.optional(),
        includeDone: z.boolean().optional().describe("Also include done and cancelled tasks."),
        limit: z.number().int().min(1).max(100).optional().describe("Default 30."),
      }),
      execute: safe(async ({ query, projectKey, status, includeDone, limit }) => {
        const all = await listTasks(db, actor, { projectKey, status, includeDone });
        const words = (query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
        const hits = all.filter((t) => {
          const hay = `${t.ref} ${t.title} ${t.description} ${t.labels.join(" ")}`.toLowerCase();
          return words.every((w) => hay.includes(w));
        });
        return { total: hits.length, tasks: hits.slice(0, limit ?? 30).map(brief) };
      }),
    }),
    get_task: tool({
      description: "Read one task in full (description, steps, labels, dates, status) by ref. Read a task before rewriting its description.",
      inputSchema: z.object({ ref }),
      execute: safe(async ({ ref: r }) => {
        const [task] = await load(db, actor, [r]);
        return { task: task!, inTrash: task!.deletedAt !== null };
      }),
    }),
  };
  if (actor.role === "viewer") return read;

  return {
    ...read,
    create_task: tool({
      description: "Create one task in a project. Check search_tasks first if it might already exist. Use kind \"issue\" with issueType/severity for bugs.",
      inputSchema: z.object({
        projectKey: z.string().trim().min(1).max(5).describe("Project key such as UNS."),
        title,
        description: z.string().max(20_000).optional(),
        status: Status.optional(),
        priority: priority.optional(),
        due: date.optional(),
        start: date.optional(),
        labels: labels.optional(),
        estimateMinutes: z.number().int().min(0).optional(),
        kind: TaskKind.optional(),
        issueType: IssueType.optional(),
        severity: Severity.optional(),
        steps: z.string().max(20_000).optional().describe("Steps to reproduce (issues)."),
        confirmed,
      }),
      execute: safe(async ({ projectKey, confirmed: ok, ...fields }) => {
        const p = await projectByKey(db, actor, projectKey);
        const g = gate({
          tool: "create_task",
          targets: [`new:${crypto.randomUUID()}`],
          change: { projectId: p.id, ...fields },
          confirmed: ok,
          summary: () => `Create ${p.key} task ${quote(fields.title)}.`,
        });
        if ("ask" in g) return g.ask;
        // priority is a plain 0-4 int for the model; the engine validates every op against core Op
        return write([{ op: "task.create", projectId: p.id, ...fields } as Op], (r) => `Created ${many(r as Task[])}`, g.usedKey);
      }),
    }),
    update_task: tool({
      description:
        "Change fields of one or more tasks (the same change for each). Send only the fields to change; null clears a field. Use complete_task to finish tasks and move_task to change project. Setting description replaces it.",
      inputSchema: z.object({
        refs,
        title: title.optional(),
        description: z.string().max(20_000).optional(),
        status: Status.optional(),
        priority: priority.optional(),
        due: date.nullable().optional(),
        start: date.nullable().optional(),
        labels: labels.optional(),
        estimateMinutes: z.number().int().min(0).nullable().optional(),
        kind: TaskKind.optional(),
        issueType: IssueType.nullable().optional(),
        severity: Severity.nullable().optional(),
        steps: z.string().max(20_000).nullable().optional(),
        confirmed,
      }),
      execute: safe(async ({ refs: rs, confirmed: ok, ...fields }) => {
        const patch = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)) as TaskPatch;
        if (!Object.keys(patch).length) return { error: "validation", message: "No fields to change." } satisfies ToolError;
        const ts = await load(db, actor, rs);
        const what = describePatch(patch as Record<string, unknown>);
        const g = gate({ tool: "update_task", targets: ts.map((t) => t.id), change: patch, confirmed: ok, summary: () => `Change ${many(ts)}${listed(ts)}: ${what}.` });
        if ("ask" in g) return g.ask;
        return write(
          ts.map((t) => ({ op: "task.update", id: t.id, patch })),
          (r) => `Updated ${many(r as Task[])}: ${what}`,
          g.usedKey,
        );
      }),
    }),
    complete_task: tool({
      description: "Mark one or more tasks done.",
      inputSchema: z.object({ refs, confirmed }),
      execute: safe(async ({ refs: rs, confirmed: ok }) => {
        const ts = await load(db, actor, rs);
        const g = gate({ tool: "complete_task", targets: ts.map((t) => t.id), confirmed: ok, summary: () => `Mark ${many(ts)}${listed(ts)} done.` });
        if ("ask" in g) return g.ask;
        return write(
          ts.map((t) => ({ op: "task.update", id: t.id, patch: { status: "done" } })),
          (r) => `Completed ${many(r as Task[])}`,
          g.usedKey,
        );
      }),
    }),
    move_task: tool({
      description: "Move one or more tasks to another status column and/or another project (moving project gives them new refs).",
      inputSchema: z.object({
        refs,
        status: Status.optional(),
        projectKey: z.string().trim().min(1).max(5).optional().describe("Target project key."),
        confirmed,
      }),
      execute: safe(async ({ refs: rs, status, projectKey, confirmed: ok }) => {
        if (!status && !projectKey) return { error: "validation", message: "Give a status and/or a projectKey." } satisfies ToolError;
        const target = projectKey ? await projectByKey(db, actor, projectKey) : undefined;
        const ts = await load(db, actor, rs);
        const where = [status ? STATUS[status] : null, target ? target.key : null].filter(Boolean).join(" in ");
        const g = gate({
          tool: "move_task",
          targets: ts.map((t) => t.id),
          change: { status: status ?? null, projectId: target?.id ?? null },
          confirmed: ok,
          summary: () => `Move ${many(ts)}${listed(ts)} to ${where}.`,
        });
        if ("ask" in g) return g.ask;
        return write(
          ts.map((t) => ({ op: "task.move", id: t.id, status, projectId: target?.id })),
          (r) => {
            const moved = r as Task[];
            const renamed = target ? moved.map((m, i) => (ts[i]!.ref !== m.ref ? `${ts[i]!.ref} is now ${m.ref}` : null)).filter(Boolean) : [];
            return `Moved ${many(ts)} to ${where}${renamed.length && renamed.length <= 3 ? ` (${renamed.join(", ")})` : ""}`;
          },
          g.usedKey,
        );
      }),
    }),
    delete_task: tool({
      description: "Move one or more tasks to Trash (kept 30 days, restorable). The first call always returns needsConfirmation; ask the user.",
      inputSchema: z.object({ refs, confirmed }),
      execute: safe(async ({ refs: rs, confirmed: ok }) => {
        const ts = await load(db, actor, rs);
        const g = gate({
          tool: "delete_task",
          targets: ts.map((t) => t.id),
          always: true,
          confirmed: ok,
          summary: () => `Delete ${many(ts)}${listed(ts)}. Deleted tasks stay in Trash for 30 days.`,
        });
        if ("ask" in g) return g.ask;
        return write(
          ts.map((t) => ({ op: "task.delete", id: t.id })),
          () => `Moved ${many(ts)} to Trash`,
          g.usedKey,
        );
      }),
    }),
    create_project: tool({
      description: "Create a project. The key is 2-5 letters/digits starting with a letter (e.g. UNS) and prefixes its task refs.",
      inputSchema: z.object({
        key: z.string().trim().regex(/^[A-Za-z][A-Za-z0-9]{1,4}$/),
        name: z.string().trim().min(1).max(100),
        private: z.boolean().optional().describe("Visible only to the owner and project members."),
      }),
      execute: safe(async ({ key, name, private: priv }) =>
        write([{ op: "project.create", key: key.toUpperCase(), name, private: priv }], () => `Created project ${key.toUpperCase()} ${quote(name)}`),
      ),
    }),
    undo_change: tool({
      description:
        "Undo one earlier change by the groupId from its receipt. An undo that deletes anything or touches more than 10 items first returns needsConfirmation. If fields were changed since, it returns the conflicts and changes nothing: ask the user whether to keep the current values or restore, and pass force: true only if they say restore (that also needs confirmation).",
      inputSchema: z.object({
        groupId: z.uuid().describe("The groupId from a receipt."),
        force: z.boolean().optional().describe("Overwrite later edits. Only after the user chose restore."),
        confirmed,
      }),
      execute: safe(async ({ groupId, force, confirmed: ok }) => {
        const plan = await undoPlan(db, actor, groupId);
        const g = gate({
          tool: "undo_change",
          targets: plan.taskIds,
          change: { groupId, force: force === true },
          always: force === true || plan.removes > 0 || plan.entityCount > BULK_LIMIT,
          confirmed: ok,
          summary: () =>
            `Undo that change: it touches ${plan.entityCount} item${plan.entityCount === 1 ? "" : "s"}` +
            `${plan.removes ? ` and deletes or archives ${plan.removes}` : ""}${force ? ", overwriting later edits" : ""}.`,
        });
        if ("ask" in g) return g.ask;
        let res;
        try {
          res = await undoGroup(db, actor, groupId, { force: force === true });
        } catch (err) {
          if (g.usedKey) confirmations.release(g.usedKey);
          throw err;
        }
        if (!res.ok) {
          // Nothing ran, so the agreement (if any) is not used up.
          if (g.usedKey) confirmations.release(g.usedKey);
          return {
            conflicts: res.conflicts.map((c) => ({ entityId: c.entityId, field: c.field, current: c.current, expected: c.expected })),
            message: "Nothing was changed: these fields were edited since. Ask the user: keep current, or restore?",
          };
        }
        const entities = await groupEntities(db, actor.workspaceId, res.groupId);
        const named = entities.filter((e) => e.ref).map((e) => e.ref);
        const receipt: ToolReceipt = {
          groupId: res.groupId,
          summary: `Undid the change${named.length && named.length <= 3 ? ` to ${named.join(", ")}` : ""}`,
          entities,
        };
        if (g.usedKey) receipt.confirmedKey = g.usedKey;
        return receipt;
      }),
    }),
  };
}

/**
 * What undoing a group would do, read before anything runs: the entities it touches (each must be
 * visible to the actor, else not_found), how many its inverse deletes or archives (undoing a create or a
 * restore), and the task ids for the turn count.
 */
async function undoPlan(db: Db, actor: AiActor, groupId: string) {
  const rows = await db
    .select({ type: activity.entityType, id: activity.entityId, action: activity.action })
    .from(activity)
    .where(and(eq(activity.workspaceId, actor.workspaceId), eq(activity.groupId, groupId)));
  if (!rows.length || rows.some((r) => r.type !== "task" && r.type !== "project")) throw notFound("change group");
  const kinds = new Map<string, string>();
  const removed = new Set<string>();
  for (const r of rows) {
    kinds.set(r.id, r.type);
    if (r.action === "create" || r.action === "restore") removed.add(r.id);
  }
  for (const [id, type] of kinds) {
    if (type === "task") await requireTask(db, actor, id, "read");
    else await requireProject(db, actor, id, "read");
  }
  const taskIds = [...kinds].filter(([, t]) => t === "task").map(([id]) => id);
  return { entityCount: kinds.size, removes: removed.size, taskIds };
}
