import { z } from "zod";
import { CheckpointInput, MemoryEvidence, MemoryKind, MemoryPaths, MemoryText, NoteText } from "./memory.ts";

export const Status = z.enum(["backlog", "todo", "in_progress", "blocked", "done", "cancelled"]);
export type Status = z.infer<typeof Status>;

/** 0 none, 1 low, 2 medium, 3 high, 4 urgent */
export const Priority = z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3), z.literal(4)]);
export type Priority = z.infer<typeof Priority>;

const Id = z.uuid();
const Timestamp = z.iso.datetime({ offset: true });
const DateOnly = z.iso.date();
const Color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const ProjectKey = z.string().regex(/^[A-Z][A-Z0-9]{1,4}$/);

export const Project = z.object({
  id: Id,
  workspaceId: Id,
  key: ProjectKey,
  name: z.string().min(1),
  color: Color,
  private: z.boolean(),
  archivedAt: Timestamp.nullable(),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type Project = z.infer<typeof Project>;

export const TaskKind = z.enum(["task", "issue"]);
export const IssueType = z.enum(["bug", "feature", "question"]);
export const Severity = z.enum(["low", "medium", "high", "critical"]);
/** An http(s) URL that parses (no javascript:, data:, file: or bare words). */
const HttpUrl = z.string().refine(
  (u) => {
    if (!/^https?:\/\//i.test(u)) return false;
    try {
      const p = new URL(u);
      return (p.protocol === "http:" || p.protocol === "https:") && p.hostname.length > 0;
    } catch {
      return false;
    }
  },
  { message: "must be an http(s) URL" },
);
export const TaskLink = z.object({ url: HttpUrl, title: z.string().optional() });

export const Task = z.object({
  id: Id,
  workspaceId: Id,
  projectId: Id,
  number: z.number().int().min(1),
  ref: z.string().regex(/^[A-Z][A-Z0-9]{1,4}-\d+$/),
  kind: TaskKind,
  issueType: IssueType.nullable(),
  severity: Severity.nullable(),
  steps: z.string().nullable(),
  title: z.string().trim().min(1).max(500),
  description: z.string(),
  status: Status,
  priority: Priority,
  due: DateOnly.nullable(),
  start: DateOnly.nullable(),
  estimateMinutes: z.number().int().min(0).nullable(),
  labels: z.array(z.string()),
  links: z.array(TaskLink),
  assigneeUserId: z.string().nullable(),
  assigneeAgentKeyId: z.string().nullable(),
  parentId: Id.nullable(),
  sortOrder: z.number(),
  deletedAt: Timestamp.nullable(),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type Task = z.infer<typeof Task>;

const Role = z.enum(["owner", "member", "viewer"]);
export const Scope = z.enum(["tasks:read", "tasks:write", "docs:write"]);

export const Actor = z.discriminatedUnion("type", [
  z.object({ type: z.literal("user"), userId: z.string(), workspaceId: Id, role: Role }),
  z.object({ type: z.literal("ai"), userId: z.string(), workspaceId: Id, role: Role }),
  z.object({
    type: z.literal("agent"),
    keyId: z.string(),
    workspaceId: Id,
    projectIds: z.array(Id),
    scopes: z.array(Scope),
  }),
]);
export type Actor = z.infer<typeof Actor>;

const taskFields = z.object({
  title: Task.shape.title,
  description: Task.shape.description,
  kind: Task.shape.kind,
  issueType: Task.shape.issueType,
  severity: Task.shape.severity,
  steps: Task.shape.steps,
  status: Task.shape.status,
  priority: Task.shape.priority,
  due: Task.shape.due,
  start: Task.shape.start,
  estimateMinutes: Task.shape.estimateMinutes,
  labels: Task.shape.labels,
  links: Task.shape.links,
  assigneeUserId: Task.shape.assigneeUserId,
  assigneeAgentKeyId: Task.shape.assigneeAgentKeyId,
  parentId: Task.shape.parentId,
});

export const TaskPatch = taskFields.partial();
export type TaskPatch = z.infer<typeof TaskPatch>;

export const ProjectPatch = z
  .object({ name: Project.shape.name, color: Project.shape.color, private: Project.shape.private })
  .partial();

export const Op = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("project.create"),
    key: ProjectKey,
    name: Project.shape.name,
    color: Color.optional(),
    private: z.boolean().optional(),
  }),
  z.object({ op: z.literal("project.update"), id: Id, patch: ProjectPatch }),
  z.object({ op: z.literal("project.archive"), id: Id }),
  z.object({
    op: z.literal("task.create"),
    projectId: Id,
    ...taskFields.partial().required({ title: true }).shape,
  }),
  z.object({ op: z.literal("task.update"), id: Id, patch: TaskPatch }),
  z.object({
    op: z.literal("task.move"),
    id: Id,
    status: Status.optional(),
    sortOrder: z.number().optional(),
    projectId: Id.optional(),
  }),
  z.object({ op: z.literal("task.delete"), id: Id }),
  z.object({ op: z.literal("task.restore"), id: Id }),
  /* Project memory (Task 24). An agent's rule lands as needs_review; everything else is active at once. */
  z.object({ op: z.literal("memory.create"), projectId: Id, kind: MemoryKind, text: MemoryText, evidence: MemoryEvidence.optional(), paths: MemoryPaths.optional() }),
  /** People only: change an entry's text, kind or evidence in place (agents supersede instead). */
  z.object({
    op: z.literal("memory.update"),
    id: Id,
    patch: z.object({ kind: MemoryKind, text: MemoryText, evidence: MemoryEvidence, paths: MemoryPaths }).partial().strict(),
  }),
  /** People only ("Keep"): the entry is active and checked now; its review date starts again. */
  z.object({ op: z.literal("memory.keep"), id: Id }),
  /** Archive ("forget"): out of the pack, kept for the record with the reason. */
  z.object({ op: z.literal("memory.archive"), id: Id, reason: z.string().trim().max(500).optional() }),
  /** Replace an entry with a corrected one: the old one becomes superseded and points at the new one. */
  z.object({ op: z.literal("memory.supersede"), id: Id, text: MemoryText, kind: MemoryKind.optional(), reason: z.string().trim().max(500).optional(), paths: MemoryPaths.optional() }),
  /* The task timeline (Task 24): notes and checkpoints, never appended to the description. */
  z.object({ op: z.literal("note.create"), taskId: Id, text: NoteText }),
  z.object({ op: z.literal("task.checkpoint"), taskId: Id, ...CheckpointInput.shape }),
]);
export type Op = z.infer<typeof Op>;

export const Receipt = z.object({
  groupId: Id,
  summary: z.string(),
  entities: z.array(
    z.object({ type: z.enum(["project", "task"]), id: Id, ref: z.string().optional() }),
  ),
});
export type Receipt = z.infer<typeof Receipt>;
