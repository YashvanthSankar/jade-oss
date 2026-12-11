import type { MemoryChange, TaskChange } from "../ops/context.js";
import { WEBHOOK_EVENTS } from "../db/schema.js";

/**
 * Webhook events (Ruling 43) and how a logged task change maps to them. Every change to an existing task is
 * `task.updated` (a restore from the Trash too); on top of that, a change that moves a task to done is also
 * `task.completed`, and one that gives it to an agent is also `task.assigned_to_agent`. A hook subscribes to
 * the ones it wants, so it never gets both unless it asked for both. A note, checkpoint or release reason added
 * to a task's timeline (Task 24) is `task.note_added`, with the note in the payload; it doesn't change the task.
 *
 * Project memory (Task 28) follows the same shape: a new entry is `memory.created`; every change to an existing entry
 * is `memory.updated` (an Undo too), and one that changes its status (approved, kept, archived, superseded, brought
 * back) is also `memory.status_changed`. Superseding an entry is two changes: the new entry's `memory.created` and
 * the old one's `memory.updated` and `memory.status_changed`.
 */

export { WEBHOOK_EVENTS };
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];
/** The event "Send test" delivers. Not subscribable. */
export const TEST_EVENT = "webhook.test";

export function eventsFor(c: Pick<TaskChange, "action" | "before" | "after">): WebhookEvent[] {
  const after = c.after;
  const toAgent = typeof after.assigneeAgentKeyId === "string";
  if (c.action === "create") return toAgent ? ["task.created", "task.assigned_to_agent"] : ["task.created"];
  if (c.action === "delete") return ["task.deleted"];
  const out: WebhookEvent[] = ["task.updated"];
  if (after.status === "done" && c.before?.status !== "done") out.push("task.completed");
  if (toAgent) out.push("task.assigned_to_agent");
  return out;
}

export function memoryEventsFor(c: Pick<MemoryChange, "action" | "before" | "after">): WebhookEvent[] {
  if (c.action === "create") return ["memory.created"];
  const out: WebhookEvent[] = ["memory.updated"];
  if ("status" in c.after && c.before?.status !== c.after.status) out.push("memory.status_changed");
  return out;
}

/** A memory entry as a hook sees it: the entry as it stands after the change, with its project. */
export type WebhookMemory = Record<string, unknown> & { id: string; status: string; project: { id: string; key: string; name: string } };

/** The JSON a hook receives. `changes` (only the fields that changed) comes with every event of an update. */
export interface WebhookPayload {
  id: string;
  event: WebhookEvent | typeof TEST_EVENT;
  createdAt: string;
  workspace: { id: string; name: string };
  actor: { type: "user" | "ai" | "agent"; id: string | null; name: string };
  /** The task, for task.* events; null for memory.* events. */
  task: (Record<string, unknown> & { ref: string; project: { id: string; key: string; name: string } }) | null;
  /** memory.* events: the entry. */
  memory?: WebhookMemory;
  changes?: { before: Record<string, unknown>; after: Record<string, unknown> };
  /** task.note_added: the line added to the task's timeline. */
  note?: { id: string; kind: "note" | "checkpoint" | "system"; body: string; author: { type: string; id: string | null; name: string }; createdAt: string };
}
