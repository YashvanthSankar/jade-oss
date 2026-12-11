import { isDeepStrictEqual } from "node:util";
import type { MemoryKind, MemoryStatus, NoteKind, Priority, Project, Status, Task } from "@jade/core";
import type { memoryEntries, projects, taskNotes, tasks } from "../db/schema.js";

export type TaskRow = typeof tasks.$inferSelect;
export type ProjectRow = typeof projects.$inferSelect;
/** A task as stored in activity JSON: the API shape without the derived `ref`. */
export type TaskJson = Omit<Task, "ref">;
export type MemoryRow = typeof memoryEntries.$inferSelect;
export type NoteRow = typeof taskNotes.$inferSelect;

/** Who wrote a memory entry or a note: a person, Ask Jade (for a person), an agent key (with its name then), or Jade. */
export interface Author {
  type: "user" | "ai" | "agent" | "system";
  /** The user id or key id, when there is one. */
  id: string | null;
  name: string;
}

/** A project memory entry (Task 24) as the API, the change feed and the activity log carry it. */
export interface MemoryEntry {
  id: string;
  workspaceId: string;
  projectId: string;
  kind: MemoryKind;
  text: string;
  status: MemoryStatus;
  statusReason: string | null;
  source: Author;
  evidence: { taskId?: string; urls?: string[] };
  createdAt: string;
  updatedAt: string;
  confirmedAt: string | null;
  reviewAfter: string | null;
  supersededBy: string | null;
  /** Path globs the entry is about (Notebook); empty = the whole project. */
  paths: string[];
}

/** One line of a task's timeline: a note, a checkpoint (fields in `data`) or a system line. */
export interface TaskNote {
  id: string;
  workspaceId: string;
  taskId: string;
  kind: NoteKind;
  body: string;
  data: Record<string, unknown> | null;
  author: Author;
  createdAt: string;
  deletedAt: string | null;
}

/** What applyOps returns per op: the resulting task (with `ref`), project, memory entry or note. */
export type Entity = Task | Project | MemoryEntry | TaskNote;

const iso = (d: Date | null) => (d ? d.toISOString() : null);

export function taskJson(r: TaskRow): TaskJson {
  return {
    id: r.id,
    workspaceId: r.workspaceId,
    projectId: r.projectId,
    number: r.number,
    kind: r.kind as Task["kind"],
    issueType: r.issueType as Task["issueType"],
    severity: r.severity as Task["severity"],
    steps: r.steps,
    title: r.title,
    description: r.description,
    status: r.status as Status,
    priority: r.priority as Priority,
    due: r.due,
    start: r.start,
    estimateMinutes: r.estimateMinutes,
    labels: r.labels,
    links: r.links,
    assigneeUserId: r.assigneeUserId,
    assigneeAgentKeyId: r.assigneeAgentKeyId,
    parentId: r.parentId,
    sortOrder: r.sortOrder,
    deletedAt: iso(r.deletedAt),
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

export const toTask = (r: TaskRow, projectKey: string): Task => ({ ...taskJson(r), ref: `${projectKey}-${r.number}` });

export function toProject(r: ProjectRow): Project {
  return {
    id: r.id,
    workspaceId: r.workspaceId,
    key: r.key,
    name: r.name,
    color: r.color,
    private: r.private,
    archivedAt: iso(r.archivedAt),
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

export function memoryJson(r: MemoryRow): MemoryEntry {
  return {
    id: r.id,
    workspaceId: r.workspaceId,
    projectId: r.projectId,
    kind: r.kind as MemoryKind,
    text: r.text,
    status: r.status as MemoryStatus,
    statusReason: r.statusReason,
    source: { type: r.sourceType as Author["type"], id: r.sourceType === "agent" ? r.sourceAgentKeyId : r.sourceUserId, name: r.sourceName },
    evidence: r.evidence ?? {},
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    confirmedAt: iso(r.confirmedAt),
    reviewAfter: iso(r.reviewAfter),
    supersededBy: r.supersededBy,
    paths: r.paths ?? [],
  };
}

export function noteJson(r: NoteRow): TaskNote {
  return {
    id: r.id,
    workspaceId: r.workspaceId,
    taskId: r.taskId,
    kind: r.kind as NoteKind,
    body: r.body,
    data: r.data ?? null,
    author: { type: r.authorType as Author["type"], id: r.authorType === "agent" ? r.authorAgentKeyId : r.authorUserId, name: r.authorName },
    createdAt: r.createdAt.toISOString(),
    deletedAt: iso(r.deletedAt),
  };
}

const toTs = (v: unknown) => (v == null ? null : new Date(String(v)));
/** Timestamp columns take Dates; due/start are `date` columns kept as YYYY-MM-DD strings throughout. */
const columnFrom: Record<string, (v: unknown) => unknown> = {
  deletedAt: toTs,
  archivedAt: toTs,
  confirmedAt: toTs,
  reviewAfter: toTs,
};

/** Converts JSON-shaped field values (as in ops and activity) to column values for an UPDATE/INSERT. */
export function toColumns(fields: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields)) out[k] = columnFrom[k] ? columnFrom[k](v) : v;
  return out;
}

/** The fields of `next` that differ from `current`, ignoring undefined and updatedAt. */
export function changedFields(current: Record<string, unknown>, next: Record<string, unknown>): string[] {
  return Object.keys(next).filter((k) => k !== "updatedAt" && next[k] !== undefined && !isDeepStrictEqual(current[k], next[k]));
}

export function pick(obj: Record<string, unknown>, keys: string[]): Record<string, unknown> {
  return Object.fromEntries(keys.map((k) => [k, obj[k]]));
}

export const sameValue = isDeepStrictEqual;
