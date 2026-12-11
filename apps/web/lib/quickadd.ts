import { parseQuickAddDraft, type Op, type Project, type QuickAddAssignee, type QuickAddResult, type Task } from "@jade/core";
import type { AssignableAgent } from "./api";
import { INBOX_KEY } from "./derive";

/** Who the line gives the task to: the parsed `@name`, or an agent that can't work in the target project. */
export type DraftAssignee = QuickAddAssignee | { kind: "elsewhere"; name: string; project: string };

export interface QuickAddDraft {
  parsed: QuickAddResult;
  /** Where the task will go: the "<project>:" prefix, else the page's project, else the Inbox. */
  project: Project | null;
  /** Null when the line has no `@name`: new tasks are unassigned (Ruling 45). */
  assignee: DraftAssignee | null;
}

/** Projects quick-add may name: everything visible and not archived. */
export const quickAddProjects = (projects: Record<string, Project>) => Object.values(projects).filter((p) => !p.archivedAt);

/** Reads the line as it is typed (the title may still be empty). */
export function readQuickAdd(
  text: string,
  projects: Record<string, Project>,
  today: Date,
  pageProjectId?: string | null,
  agents: AssignableAgent[] = [],
): QuickAddDraft {
  const list = quickAddProjects(projects);
  const parsed = parseQuickAddDraft(text, { projects: list, today, agents: agents.map((a) => ({ id: a.keyId, name: a.name })) });
  const inbox = list.find((p) => p.key === INBOX_KEY) ?? null;
  const page = pageProjectId ? (projects[pageProjectId] ?? null) : null;
  const project = (parsed.projectId ? projects[parsed.projectId] : null) ?? (page && !page.archivedAt ? page : null) ?? inbox;
  let assignee: DraftAssignee | null = parsed.assignee;
  // An agent that can't reach the target project would make the server refuse the whole task.
  if (assignee?.kind === "agent" && project) {
    const id = assignee.agentId;
    if (!agents.find((a) => a.keyId === id)?.projectIds.includes(project.id)) assignee = { kind: "elsewhere", name: assignee.name, project: project.name };
  }
  return { parsed, project, assignee };
}

/** The create op for a finished line, or null when there is no title (or nowhere to put it). Unassigned unless `@name` says. */
export function quickAddOp(d: QuickAddDraft, meId: string | null): Extract<Op, { op: "task.create" }> | null {
  if (!d.parsed.title || !d.project) return null;
  const a = d.assignee;
  return {
    op: "task.create",
    projectId: d.project.id,
    title: d.parsed.title,
    priority: d.parsed.priority,
    due: d.parsed.due,
    labels: d.parsed.labels,
    ...(a?.kind === "me" && meId ? { assigneeUserId: meId } : {}),
    ...(a?.kind === "agent" ? { assigneeAgentKeyId: a.agentId } : {}),
  };
}

/** The next ref the server will most likely give a new task in `project` (shown until the real one lands). */
export function provisionalNumber(tasks: Record<string, Task>, projectId: string): number {
  let max = 0;
  for (const t of Object.values(tasks)) if (t.projectId === projectId && t.number > max) max = t.number;
  return max + 1;
}

/** The task to show while its create is in flight. */
export function provisionalTask(
  op: Extract<Op, { op: "task.create" }>,
  ctx: { tempId: string; project: Project; number: number; workspaceId: string; meId: string | null; now: Date },
): Task {
  const at = ctx.now.toISOString();
  return {
    id: ctx.tempId,
    workspaceId: ctx.workspaceId,
    projectId: op.projectId,
    number: ctx.number,
    ref: `${ctx.project.key}-${ctx.number}`,
    kind: op.kind ?? "task",
    issueType: op.issueType ?? null,
    severity: op.severity ?? null,
    steps: op.steps ?? null,
    title: op.title,
    description: op.description ?? "",
    status: op.status ?? "todo",
    priority: op.priority ?? 0,
    due: op.due ?? null,
    start: op.start ?? null,
    estimateMinutes: op.estimateMinutes ?? null,
    labels: op.labels ?? [],
    links: op.links ?? [],
    assigneeUserId: op.assigneeUserId ?? null,
    assigneeAgentKeyId: op.assigneeAgentKeyId ?? null,
    parentId: op.parentId ?? null,
    sortOrder: 0,
    deletedAt: null,
    createdAt: at,
    updatedAt: at,
  };
}
