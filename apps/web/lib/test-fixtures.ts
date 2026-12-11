import type { Project, Task } from "@jade/core";

let n = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
const T0 = "2026-12-08T09:00:00.000Z";

export function project(p: Partial<Project> & { key: string }): Project {
  return { id: uuid(), workspaceId: "w", name: p.key, color: "#8a8984", private: false, archivedAt: null, createdAt: T0, updatedAt: T0, ...p };
}

export function task(projectOf: Project, t: Partial<Task> = {}): Task {
  const number = t.number ?? ++n;
  return {
    id: uuid(),
    workspaceId: "w",
    projectId: projectOf.id,
    number,
    ref: `${projectOf.key}-${number}`,
    kind: "task",
    issueType: null,
    severity: null,
    steps: null,
    title: "A task",
    description: "",
    status: "todo",
    priority: 0,
    due: null,
    start: null,
    estimateMinutes: null,
    labels: [],
    links: [],
    assigneeUserId: null,
    assigneeAgentKeyId: null,
    parentId: null,
    sortOrder: 0,
    deletedAt: null,
    createdAt: T0,
    updatedAt: T0,
    ...t,
  };
}

/** A run as GET /v1/runs lists it (fictional: Claude Code on ORB-12). Times are minutes after `t0`. */
export function runView(over: Partial<import("./api").RunView> = {}, t0 = Date.parse("2026-12-10T10:00:00.000Z")): import("./api").RunView {
  const at = (m: number) => new Date(t0 + m * 60_000).toISOString();
  return {
    id: "r1",
    workspaceId: "w",
    agent: { keyId: "k1", name: "Claude · orbit-app" },
    task: { id: "t1", ref: "ORB-12", title: "Move sign-in to passkeys", status: "in_progress", projectId: "p1" },
    client: "Claude Code",
    repo: "orbit-app",
    branch: "feat/passkeys",
    state: "working",
    outcome: null,
    lastNote: "Added the WebAuthn routes",
    startedAt: at(0),
    lastSeenAt: at(0),
    leaseExpiresAt: at(120),
    endedAt: null,
    pausedAt: null,
    pausedBy: null,
    loopFlag: null,
    question: null,
    askedAt: null,
    answer: null,
    answeredAt: null,
    answeredBy: null,
    usage: null,
    handedTo: null,
    ...over,
  };
}
