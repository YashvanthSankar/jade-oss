import {
  AnswerText,
  CheckpointInput,
  LeaseMinutes,
  MemoryKind,
  MemoryPaths,
  MemoryText,
  NoteText,
  Op,
  ProgressText,
  ProjectPatch,
  QuestionText,
  ReportedUsage,
  RunMeta,
  Status,
  TaskPatch,
} from "@jade/core";
import { z } from "zod";

/** Request bodies, derived from the core Op schema so routes and ops can't drift. */
const [projectCreate, , , taskCreate] = Op.options;
if (projectCreate.shape.op.value !== "project.create" || taskCreate.shape.op.value !== "task.create") {
  throw new Error("core Op option order changed; update routes/bodies.ts");
}

export const ProjectCreateBody = projectCreate.omit({ op: true });
export const ProjectPatchBody = ProjectPatch;
export const TaskCreateBody = taskCreate
  .omit({ op: true, projectId: true })
  .extend({ projectId: z.uuid().optional(), projectKey: z.string().optional() })
  .refine((b) => b.projectId || b.projectKey, { message: "projectId or projectKey is required", path: ["projectId"] });
export const TaskPatchBody = TaskPatch;
export const TaskMoveBody = z.object({ status: Status.optional(), sortOrder: z.number().optional(), projectId: z.uuid().optional() });
export const OpsBody = z.object({ ops: z.array(Op).min(1).max(200) });
export const UndoBody = z.object({ force: z.boolean().optional() });
export const ChangesQuery = z.object({
  since: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(500).default(200),
  /** Also send memory entries, timeline notes and agent runs: `include=memory,notes,runs` (Tasks 24, 25). */
  include: z.string().max(100).optional(),
});
export const TasksQuery = z.object({
  projectKey: z.string().optional(),
  status: Status.optional(),
  includeDone: z.enum(["true", "false"]).optional(),
});
export const TaskActivityQuery = z.object({ limit: z.coerce.number().int().min(1).max(100).default(20) });
export const ReleaseBody = z.object({ note: z.string().max(4000).optional() });
export const NextTaskQuery = z.object({ includeUnassigned: z.enum(["true", "false"]).optional() });

/* ---------- project memory and the task timeline (Task 24) ---------- */

/** POST /v1/projects/:key/memory (remember): the same arguments as the MCP tool. */
export const RememberBody = z
  .object({
    kind: MemoryKind,
    text: MemoryText,
    task: z.string().max(40).optional(),
    links: z.array(z.string().max(2000)).max(5).optional(),
    allowSimilar: z.boolean().optional(),
    paths: MemoryPaths.optional(),
  })
  .strict();
export const MemoryQuery = z.object({
  q: z.string().max(200).optional(),
  status: z.enum(["current", "active", "review", "archived", "all"]).optional(),
});
export const MemoryPatchBody = z
  .object({ kind: MemoryKind.optional(), text: MemoryText.optional(), task: z.string().max(40).nullable().optional(), links: z.array(z.string().max(2000)).max(5).optional(), paths: MemoryPaths.optional() })
  .strict()
  .refine((b) => Object.values(b).some((v) => v !== undefined), { message: "nothing to change" });
export const MemoryArchiveBody = z.object({ reason: z.string().trim().max(500).optional() }).strict();
export const SupersedeBody = z.object({ text: MemoryText, kind: MemoryKind.optional(), reason: z.string().trim().max(500).optional() }).strict();
export const NoteBody = z.object({ text: NoteText }).strict();
export const CheckpointBody = CheckpointInput;
export const TaskGetQuery = z.object({ include: z.enum(["memory"]).optional() });

/* ---------- agent runs and mission control (Task 25) ---------- */

/** POST /v1/tasks/:ref/claim: what the agent says about itself (all optional). */
export const ClaimBody = RunMeta;
/** POST /v1/tasks/:ref/progress (MCP report_progress). */
export const ProgressBody = RunMeta.extend({ note: ProgressText }).strict();
/** POST /v1/tasks/:ref/ask (MCP ask_human). */
export const AskBody = z.object({ question: QuestionText }).strict();
/** POST /v1/tasks/:ref/complete (MCP complete_task). */
export const CompleteBody = z.object({ usage: ReportedUsage.optional() }).strict();
export const AnswerBody = z.object({ text: AnswerText }).strict();
export const TakeBackBody = z.object({ note: z.string().trim().max(1000).optional() }).strict();
export const HandoffBody = z.object({ to: z.string().min(1).max(64), note: z.string().trim().max(1000).optional() }).strict();
export const UndoRunBody = z.object({ force: z.boolean().optional() }).strict();
export const WorkspaceSettingsBody = z.object({ claimLeaseMinutes: LeaseMinutes }).strict();
