import type { Op, Project, Task } from "@jade/core";

/** Everything the browser sends goes to its own origin; Next (dev) or Caddy (prod) forwards /api to the API. */
export const API_BASE = "/api/v1";

/** A failed API call. `code` is the API's `error` string, or "network" when the request never landed. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  /** Seconds, from Retry-After (rate limits). */
  readonly retryAfter: number | null;
  /** Field paths for validation errors. */
  readonly issues: string[];
  /** The parsed response body, when there was one. */
  readonly body: unknown;

  constructor(status: number, code: string, opts: { retryAfter?: number | null; issues?: string[]; body?: unknown } = {}) {
    super(`${status} ${code}`);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.retryAfter = opts.retryAfter ?? null;
    this.issues = opts.issues ?? [];
    this.body = opts.body ?? null;
  }
}

type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

/**
 * The workspace this page shows (Task 26), sent as X-Jade-Workspace once the workspace is loaded: if the session has
 * moved to another workspace meanwhile (a switch in another tab, or removal), the API answers 409 workspace_changed
 * instead of mixing two workspaces, and the page reloads.
 */
let shownWorkspace: string | null = null;
let onWorkspaceChanged: (() => void) | null = null;
export function setShownWorkspace(id: string | null): void {
  shownWorkspace = id;
}
/** What to do when any call answers 409 workspace_changed (the app layout reloads). */
export function setWorkspaceChangedHandler(fn: (() => void) | null): void {
  onWorkspaceChanged = fn;
}
/** Billing (Task 27): what to do when any call answers 402 (the app layout refreshes the plan, so the banner is right). */
let onPaymentRequired: (() => void) | null = null;
export function setPaymentRequiredHandler(fn: (() => void) | null): void {
  onPaymentRequired = fn;
}

async function request<T>(method: Method, path: string, body?: unknown, init?: { signal?: AbortSignal }): Promise<T> {
  let res: Response;
  const headers: Record<string, string> = body === undefined ? { accept: "application/json" } : { accept: "application/json", "content-type": "application/json" };
  if (shownWorkspace) headers["x-jade-workspace"] = shownWorkspace;
  try {
    res = await fetch(API_BASE + path, {
      method,
      credentials: "same-origin",
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: init?.signal,
      cache: "no-store",
    });
  } catch (e) {
    // A write's own timeout (AbortSignal.timeout) reads as "can't reach"; a caller's abort stays an abort.
    if ((e as Error).name === "TimeoutError") throw new ApiError(0, "timeout");
    if ((e as Error).name === "AbortError") throw e;
    throw new ApiError(0, "network");
  }
  if (res.status === 204) return undefined as T;
  const data: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const d = (data ?? {}) as { error?: unknown; issues?: unknown };
    if (res.status === 409 && d.error === "workspace_changed") onWorkspaceChanged?.();
    if (res.status === 402) onPaymentRequired?.();
    const ra = Number(res.headers.get("retry-after"));
    throw new ApiError(res.status, typeof d.error === "string" ? d.error : `http_${res.status}`, {
      retryAfter: Number.isFinite(ra) && ra > 0 ? ra : null,
      issues: Array.isArray(d.issues) ? d.issues.filter((i): i is string => typeof i === "string") : [],
      body: data,
    });
  }
  return data as T;
}

export const api = {
  get: <T>(path: string, init?: { signal?: AbortSignal }) => request<T>("GET", path, undefined, init),
  post: <T>(path: string, body?: unknown, init?: { signal?: AbortSignal }) => request<T>("POST", path, body ?? {}, init),
  patch: <T>(path: string, body: unknown) => request<T>("PATCH", path, body),
  put: <T>(path: string, body: unknown) => request<T>("PUT", path, body),
  del: <T>(path: string) => request<T>("DELETE", path),
};

/* ---------- response shapes ---------- */

export interface Me {
  id: string;
  name: string;
  email: string | null;
}
export interface Workspace {
  id: string;
  name: string;
}
export type Role = "owner" | "member" | "viewer" | "agent";

export interface Bootstrap {
  me: Me;
  workspace: Workspace;
  role: Role;
  projects: Project[];
  tasks: Task[];
  lastActivityId: number;
}

export interface Change {
  activityId: number;
  groupId: string;
  undoOf: string | null;
  actor: { type: "user" | "ai" | "agent"; id: string | null };
  entityType: "task" | "project" | "memory" | "note" | "run";
  entityId: string;
  action: "create" | "update" | "delete" | "restore";
  /** The entity's current state, or null when it left the reader's view. */
  entity: Task | Project | MemoryEntry | TaskNote | RunView | null;
  gone?: true;
  resync?: true;
  createdAt: string;
}

export interface ChangesPage {
  changes: Change[];
  lastActivityId: number;
  hasMore: boolean;
}

/* ---------- typed calls ---------- */

export const setupStatus = () => api.get<{ needed: boolean; tokenRequired?: boolean }>("/setup");
export const runSetup = (b: { name: string; email: string; password: string; workspaceName?: string; token?: string }) =>
  api.post<{ user: Me; workspace: Workspace }>("/setup", b);
export const login = (b: { email: string; password: string }) => api.post<void>("/auth/login", b);
export const logout = () => api.post<void>("/auth/logout");
export const bootstrap = () => api.get<Bootstrap>("/bootstrap");
/** The change-feed rows this app understands beyond tasks and projects (Tasks 24, 25); older tabs don't ask, so never get them. */
export const FEED_INCLUDE = ["memory", "notes", "runs"] as const;
export const changesSince = (since: number, limit = 200, signal?: AbortSignal) =>
  api.get<ChangesPage>(`/changes?since=${since}&limit=${limit}&include=${FEED_INCLUDE.join(",")}`, { signal });
export const tasksForProject = (projectKey: string) =>
  api.get<{ tasks: Task[] }>(`/tasks?projectKey=${encodeURIComponent(projectKey)}&includeDone=true`);

/* ---------- writes ---------- */

export interface OpsResult {
  groupId: string;
  /** One entity per op, in op order, as it is after the op. */
  results: (Task | Project)[];
}
/** How long a write may take before the UI gives up, puts the change back and says so. */
export const WRITE_TIMEOUT_MS = 15_000;
export const applyOps = (ops: Op[], timeoutMs = WRITE_TIMEOUT_MS) => api.post<OpsResult>("/ops", { ops }, { signal: AbortSignal.timeout(timeoutMs) });

export interface UndoConflict {
  entityId: string;
  field: string;
  current: unknown;
  expected: unknown;
}
export type UndoResult = { ok: true; groupId: string } | { ok: false; conflicts: UndoConflict[] };

/** Undoes a change group. A 409 with conflicts comes back as {ok:false} (anything else throws). */
export async function undoGroup(groupId: string, force = false, timeoutMs = WRITE_TIMEOUT_MS): Promise<UndoResult> {
  try {
    return await api.post<UndoResult>(`/undo/${groupId}`, force ? { force: true } : {}, { signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    const body = e instanceof ApiError ? (e.body as { ok?: unknown; conflicts?: unknown } | null) : null;
    if (e instanceof ApiError && e.status === 409 && body?.ok === false && Array.isArray(body.conflicts)) {
      return { ok: false, conflicts: body.conflicts as UndoConflict[] };
    }
    throw e;
  }
}

export const getTask = (idOrRef: string) => api.get<{ task: Task }>(`/tasks/${encodeURIComponent(idOrRef)}`);

export interface ActivityLine {
  id: number;
  groupId: string;
  actor: { type: "user" | "ai" | "agent"; id: string | null; name: string | null };
  action: "create" | "update" | "delete" | "restore";
  fields: string[];
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  createdAt: string;
  undoneAt: string | null;
  undoOf: string | null;
}
export const taskActivity = (idOrRef: string, limit = 8) =>
  api.get<{ activity: ActivityLine[] }>(`/tasks/${encodeURIComponent(idOrRef)}/activity?limit=${limit}`);

export type Scope = "tasks:read" | "tasks:write" | "docs:read" | "docs:write";

/** One of an agent key's latest writes (GET /v1/agents); ref and title only for tasks the reader can see. */
export interface AgentAction {
  at: string;
  action: "create" | "update" | "delete" | "restore";
  entityType: "task" | "project";
  fields: string[];
  status: string | null;
  ref: string | null;
  title: string | null;
}

/** What an agent key looks like to the app. Never the key, its secret or its hash. */
export interface AgentKeyView {
  keyId: string;
  name: string;
  projectIds: string[];
  /** How many of the key's projects this reader can't see (projectIds lists only the visible ones). */
  hiddenProjectCount: number;
  /** Every project its creator can see, including future ones (Task 17b); projectIds is then empty. */
  allProjects: boolean;
  /** What the key reaches right now (Ruling 47): its projects narrowed by its creator's access, with keys. */
  canSee: { id: string; key: string }[];
  scopes: Scope[];
  createdBy: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  recent: AgentAction[];
}
export const listAgents = () => api.get<{ agents: AgentKeyView[] }>("/agents");
/** Creates a key. The response holds the full key: show it once, never store or log it. */
export const createAgent = (b: { name: string; projectIds?: string[]; allProjects?: boolean; scopes?: Scope[] }) =>
  api.post<{ key: string; agent: AgentKeyView }>("/agents", b);
/** Edits a key's name, projects or scopes (Ruling 47). Send only what changes. The key itself stays. */
export const updateAgent = (keyId: string, b: { name?: string; projectIds?: string[]; allProjects?: boolean; scopes?: Scope[] }) =>
  api.patch<{ agent: AgentKeyView }>(`/agents/${encodeURIComponent(keyId)}`, b);
export const revokeAgent = (keyId: string) => api.del<void>(`/agents/${encodeURIComponent(keyId)}`);
/** One field of a key edit, as GET /v1/agents/:keyId/history gives it (Task 28). */
export type KeyFieldChange =
  | { field: "name"; before: string; after: string }
  | { field: "allProjects"; before: boolean; after: boolean }
  | { field: "scopes"; before: Scope[]; after: Scope[] }
  | { field: "projects"; before: string[]; after: string[]; hiddenBefore: number; hiddenAfter: number };
export interface KeyHistory {
  keyId: string;
  created: { at: string; by: { type: "user"; id: string | null; name: string } | null };
  revokedAt: string | null;
  edits: { at: string; by: { type: "user"; id: string | null; name: string }; changes: KeyFieldChange[] }[];
}
/** A key's edit history: who changed its name, projects or scopes, and when (read-only). */
export const agentHistory = (keyId: string) => api.get<KeyHistory>(`/agents/${encodeURIComponent(keyId)}/history`);
/** An agent a task can be given to: an active key and the projects it can reach that this person can see. */
export interface AssignableAgent {
  keyId: string;
  name: string;
  projectIds: string[];
}
export const listAssignable = () => api.get<{ agents: AssignableAgent[] }>("/agents/assignable");

/* ---------- AI settings and Ask Jade ---------- */

export type AiProvider = "anthropic" | "openai" | "google" | "openrouter" | "custom";
export interface AiSettings {
  provider: AiProvider | null;
  model: string | null;
  hasKey: boolean;
  keyHint?: string;
  /** Custom only: the owner gets the full URL, members only the host. Null otherwise. */
  baseUrl?: string | null;
}
export interface AiConfigBody {
  provider: AiProvider;
  model: string;
  apiKey?: string;
  baseUrl?: string;
}
export const getAiSettings = () => api.get<AiSettings>("/ai");
/** Owner only. apiKey may be left out to change only the model (same provider and base URL). */
export const saveAiSettings = (b: AiConfigBody) => api.put<AiSettings>("/ai", b);
export type AiTestResult = { ok: true; model: string } | { ok: false; error: string };
/** Owner only. With no body it tests what is saved; with a body, that config (not saved). */
export const testAiConnection = (b?: AiConfigBody) => api.post<AiTestResult>("/ai/test", b ?? {});
export const removeAiKey = () => api.del<void>("/ai/key");

export interface StoredChatMessage {
  id: string;
  role: "user" | "assistant";
  parts: unknown[];
  createdAt: string;
}
export const chatHistory = () => api.get<{ messages: StoredChatMessage[] }>("/chat/history");
export const clearChatHistory = () => api.del<void>("/chat/history");
/** Records the person's Confirm on a needsConfirmation card (10 minutes, used once). */
export const confirmChat = (confirmKey: string) => api.post<{ ok: true; expiresAt: string }>("/chat/confirm", { confirmKey });

/* ---------- webhooks (Ruling 43, owner only) ---------- */

export type WebhookEvent =
  | "task.created"
  | "task.updated"
  | "task.completed"
  | "task.deleted"
  | "task.assigned_to_agent"
  | "task.note_added"
  | "memory.created"
  | "memory.updated"
  | "memory.status_changed";
export type DeliveryStatus = "pending" | "delivered" | "failed";
export interface WebhookView {
  id: string;
  url: string;
  host: string | null;
  events: WebhookEvent[];
  active: boolean;
  headerName: string | null;
  createdAt: string;
  updatedAt: string;
  lastDelivery: { status: DeliveryStatus; statusCode: number | null; errorClass: string | null; at: string; event: string } | null;
}
export interface WebhookDelivery {
  id: string;
  event: string;
  status: DeliveryStatus;
  attempts: number;
  statusCode: number | null;
  latencyMs: number | null;
  errorClass: string | null;
  createdAt: string;
  lastAttemptAt: string | null;
  nextAttemptAt: string | null;
}
export interface WebhookBody {
  url: string;
  events: WebhookEvent[];
  header?: { name: string; value: string } | null;
}
export const listWebhooks = () => api.get<{ webhooks: WebhookView[] }>("/webhooks");
/** The secret comes back here (and from rotate) and never again. */
export const createWebhook = (b: WebhookBody) => api.post<{ webhook: WebhookView; secret: string }>("/webhooks", b);
export const updateWebhook = (id: string, b: Partial<WebhookBody> & { active?: boolean }) => api.patch<{ webhook: WebhookView }>(`/webhooks/${encodeURIComponent(id)}`, b);
export const rotateWebhookSecret = (id: string) => api.post<{ webhook: WebhookView; secret: string }>(`/webhooks/${encodeURIComponent(id)}/rotate`);
export const deleteWebhook = (id: string) => api.del<void>(`/webhooks/${encodeURIComponent(id)}`);
export const testWebhook = (id: string) => api.post<{ delivery: WebhookDelivery }>(`/webhooks/${encodeURIComponent(id)}/test`);
export const webhookDeliveries = (id: string) => api.get<{ deliveries: WebhookDelivery[] }>(`/webhooks/${encodeURIComponent(id)}/deliveries`);

/* ---------- request access (Ruling 48) ---------- */
export interface AccessRequest {
  id: string;
  email: string;
  note: string | null;
  createdAt: string;
}
export const listAccessRequests = () => api.get<{ requests: AccessRequest[] }>("/waitlist");
export const deleteAccessRequest = (id: string) => api.del<void>(`/waitlist/${encodeURIComponent(id)}`);

/* ---------- project memory and the task timeline (Task 24) ---------- */

export type MemoryKind = "rule" | "decision" | "gotcha" | "where" | "fact" | "open_question";
export type MemoryStatus = "active" | "needs_review" | "superseded" | "archived";
export interface Author {
  type: "user" | "ai" | "agent" | "system";
  id: string | null;
  name: string;
}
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
}
/** An entry as lists show it: its evidence task's ref, whether it is past its review date, and its look-alikes. */
export interface MemoryView extends MemoryEntry {
  taskRef: string | null;
  stale: boolean;
  similar: string[];
}
export interface TaskNote {
  id: string;
  workspaceId: string;
  taskId: string;
  kind: "note" | "checkpoint" | "system";
  body: string;
  data: { done?: string; next?: string; files?: string[]; blockers?: string; decisions?: string[]; previousId?: string | null } | null;
  author: Author;
  createdAt: string;
  deletedAt: string | null;
}
export type ReviewReason = "agent_rule" | "needs_review" | "expired" | "duplicate";
export interface ReviewItem {
  entry: MemoryView;
  project: { id: string; key: string; name: string };
  reasons: ReviewReason[];
  similarTo: { id: string; text: string; kind: MemoryKind }[];
}
export type MemoryFilter = "current" | "active" | "review" | "archived" | "all";
/** A memory write's result: its change group (for Undo) and the entries as they are after it. */
export interface MemoryOpsResult {
  groupId: string;
  results: MemoryEntry[];
}

export const listMemory = (projectKey: string, opts: { q?: string; status?: MemoryFilter } = {}, signal?: AbortSignal) => {
  const qs = new URLSearchParams();
  if (opts.q) qs.set("q", opts.q);
  if (opts.status && opts.status !== "current") qs.set("status", opts.status);
  const tail = qs.toString();
  return api.get<{ project: { id: string; key: string; name: string }; entries: MemoryView[] }>(`/projects/${encodeURIComponent(projectKey)}/memory${tail ? `?${tail}` : ""}`, { signal });
};
export const memoryReview = () => api.get<{ items: ReviewItem[]; count: number }>("/memory/review");
/** The project's memory as CLAUDE.md-ready Markdown (text, not JSON). */
export async function memoryMarkdown(projectKey: string): Promise<string> {
  const res = await fetch(`${API_BASE}/projects/${encodeURIComponent(projectKey)}/memory.md`, { credentials: "same-origin", cache: "no-store" });
  if (!res.ok) throw new ApiError(res.status, `http_${res.status}`);
  return res.text();
}
export const updateMemory = (id: string, b: { text?: string; kind?: MemoryKind }) => api.patch<MemoryOpsResult>(`/memory/${encodeURIComponent(id)}`, b);
export const keepMemory = (id: string) => api.post<MemoryOpsResult>(`/memory/${encodeURIComponent(id)}/keep`);
export const archiveMemory = (id: string, reason?: string) => api.post<MemoryOpsResult>(`/memory/${encodeURIComponent(id)}/archive`, reason ? { reason } : {});
/** Remember one entry (as a person: a rule is active at once). A similar live entry means nothing is saved. */
export type RememberResult =
  | { saved: true; entry: MemoryEntry; groupId: string; similar: (MemoryEntry & { score: number })[] }
  | { saved: false; entry: null; groupId: null; similar: (MemoryEntry & { score: number })[] };
export const rememberEntry = (projectKey: string, b: { kind: MemoryKind; text: string; allowSimilar?: boolean }) =>
  api.post<RememberResult>(`/projects/${encodeURIComponent(projectKey)}/memory`, b);
/** Memory ops in one change group (one Undo): "Save and keep" in Needs review. */
export const memoryOps = (ops: Op[]) => api.post<MemoryOpsResult>("/ops", { ops });
/** Several entries at once (Import, a new entry): memory.create ops in one change group, one Undo. */
export const createMemory = (projectId: string, entries: { kind: MemoryKind; text: string }[]) =>
  api.post<MemoryOpsResult>("/ops", { ops: entries.map((e) => ({ op: "memory.create", projectId, kind: e.kind, text: e.text })) });

export const taskNotes = (idOrRef: string) => api.get<{ notes: TaskNote[]; checkpoint: TaskNote | null }>(`/tasks/${encodeURIComponent(idOrRef)}/notes`);
export const addTaskNote = (idOrRef: string, text: string) => api.post<{ note: TaskNote; groupId: string }>(`/tasks/${encodeURIComponent(idOrRef)}/notes`, { text });
export const resumePrompt = (idOrRef: string) => api.get<{ prompt: string; checkpoint: TaskNote | null }>(`/tasks/${encodeURIComponent(idOrRef)}/resume`);

/* ---------- agent runs and mission control (Task 25) ---------- */

export type RunState = "working" | "waiting_on_you" | "paused" | "ended";
export type RunOutcome = "done" | "released" | "expired" | "taken_back" | "handed_off" | "cancelled" | "reassigned" | "undone" | "revoked";
/** One agent key working one task, from its claim to its end. */
export interface RunView {
  id: string;
  workspaceId: string;
  agent: { keyId: string; name: string };
  task: { id: string; ref: string; title: string; status: string; projectId: string };
  client: string | null;
  repo: string | null;
  branch: string | null;
  state: RunState;
  outcome: RunOutcome | null;
  lastNote: string | null;
  startedAt: string;
  lastSeenAt: string;
  leaseExpiresAt: string;
  endedAt: string | null;
  pausedAt: string | null;
  pausedBy: { id: string; name: string } | null;
  loopFlag: { kind: string; reason: string; at: string } | null;
  question: string | null;
  askedAt: string | null;
  answer: string | null;
  answeredAt: string | null;
  answeredBy: { id: string; name: string } | null;
  usage: { inputTokens?: number; outputTokens?: number; costUsd?: number } | null;
  handedTo: { keyId: string; name: string } | null;
}
export interface RunEvent {
  id: string;
  runId: string;
  taskId: string;
  kind: "claim" | "progress" | "question" | "answer" | "pause" | "resume" | "handoff" | "take_back" | "expired" | "loop" | "end";
  body: string | null;
  data: Record<string, unknown> | null;
  actor: { type: "user" | "agent" | "system"; id: string | null; name: string };
  createdAt: string;
}
export interface AgentStats {
  keyId: string;
  name: string;
  runs: number;
  done: number;
  medianToDoneMinutes: number | null;
  handoffs: number;
  expired: number;
  usage: { inputTokens: number; outputTokens: number; costUsd: number; runs: number } | null;
}
export const listRuns = () => api.get<{ live: RunView[]; recent: RunView[]; leaseMinutes: number }>("/runs");
export const runStats = () => api.get<{ since: string; agents: AgentStats[] }>("/runs/stats");
/** One run with its events, oldest first (the run page, the Inbox's claim details). */
export const getRun = (id: string) => api.get<{ run: RunView; events: RunEvent[] }>(`/runs/${encodeURIComponent(id)}`);
/** A memory entry a run wrote (the run timeline shows it). */
export interface RunMemory {
  runId: string;
  id: string;
  kind: MemoryKind;
  text: string;
  status: MemoryStatus;
  createdAt: string;
}
export const taskRuns = (idOrRef: string) => api.get<{ runs: RunView[]; events: RunEvent[]; memory: RunMemory[] }>(`/tasks/${encodeURIComponent(idOrRef)}/runs`);
const run = (id: string, action: string, body?: unknown) => api.post<{ run: RunView }>(`/runs/${encodeURIComponent(id)}/${action}`, body);
export const pauseRun = (id: string) => run(id, "pause");
export const resumeRun = (id: string) => run(id, "resume");
export const clearRunFlag = (id: string) => run(id, "clear-flag");
export const answerRun = (id: string, text: string) => api.post<{ run: RunView; note: TaskNote; groupId: string }>(`/runs/${encodeURIComponent(id)}/answer`, { text });
export const takeBackRun = (id: string, note?: string) => api.post<{ run: RunView; task: Task; groupId: string }>(`/runs/${encodeURIComponent(id)}/take-back`, note ? { note } : {});
export const handOffRun = (id: string, to: string, note?: string) =>
  api.post<{ run: RunView; task: Task; groupId: string; note: TaskNote }>(`/runs/${encodeURIComponent(id)}/handoff`, note ? { to, note } : { to });
export type UndoRunResult = { ok: true; groupIds: string[]; undone: number } | { ok: false; conflicts: UndoConflict[] };
/** Undoes everything a run changed. A 409 with conflicts comes back as {ok:false} (anything else throws). */
export async function undoRun(id: string, force = false): Promise<UndoRunResult> {
  try {
    return await api.post<UndoRunResult>(`/runs/${encodeURIComponent(id)}/undo`, force ? { force: true } : {});
  } catch (e) {
    const body = e instanceof ApiError ? (e.body as { ok?: unknown; conflicts?: unknown } | null) : null;
    if (e instanceof ApiError && e.status === 409 && body?.ok === false && Array.isArray(body.conflicts)) return { ok: false, conflicts: body.conflicts as UndoConflict[] };
    throw e;
  }
}
export const workspaceSettings = () => api.get<{ claimLeaseMinutes: number }>("/workspace/settings");
export const saveWorkspaceSettings = (b: { claimLeaseMinutes: number }) => api.patch<{ claimLeaseMinutes: number }>("/workspace/settings", b);

/* ---------- accounts, workspaces and invites (Task 26) ---------- */

export interface AuthConfig {
  hosted: boolean;
  methods: { password: boolean; email: boolean; google: boolean };
}
export interface WorkspaceRef {
  id: string;
  name: string;
  role: "owner" | "member" | "viewer";
}
export interface Account {
  user: { id: string; name: string; email: string | null; emailVerified: boolean };
  workspace: { id: string; name: string } | null;
  role: "owner" | "member" | "viewer" | null;
  workspaces: WorkspaceRef[];
  signIn: { password: boolean; google: (string | null)[]; email: boolean };
  hosted: boolean;
  /** Runs this server (Task 27: Settings → Admin). */
  serverAdmin?: boolean;
}
export interface Seats {
  owners: number;
  members: number;
  viewers: number;
  billable: number;
}
export interface Member {
  userId: string;
  name: string;
  email: string | null;
  role: "owner" | "member" | "viewer";
  joinedAt: string;
  you: boolean;
}
export interface Invite {
  id: string;
  email: string;
  role: "member" | "viewer";
  invitedBy: string | null;
  createdAt: string;
  expiresAt: string;
  state: "open" | "expired" | "revoked" | "used";
}
export interface InviteLink {
  email: string;
  role: "member" | "viewer";
  workspace: { name: string };
  inviter: string | null;
  expiresAt: string;
}
export interface VerifyResult {
  created: boolean;
  invite: "accepted" | "invalid" | "wrong_email" | null;
  next: string;
}

export const authConfig = () => api.get<AuthConfig>("/auth/config");
export const account = () => api.get<Account>("/auth/me");
export const renameMe = (name: string) => api.patch<{ user: Me }>("/auth/me", { name });
export const emailStart = (email: string, invite?: string) => api.post<void>("/auth/email/start", { email, ...(invite ? { invite } : {}) });
export const emailVerify = (email: string, code: string, invite?: string) => api.post<VerifyResult>("/auth/email/verify", { email, code, ...(invite ? { invite } : {}) });
export const switchWorkspace = (workspaceId: string) => api.post<{ workspace: Workspace; role: string }>("/auth/workspace", { workspaceId });
export const logoutEverywhere = () => api.post<void>("/auth/logout-all");
export const createWorkspace = (name?: string) => api.post<{ workspace: Workspace; role: "owner" }>("/workspaces", name ? { name } : {});
export const currentWorkspace = () =>
  api.get<{ id: string; name: string; createdAt: string; role: WorkspaceRef["role"]; seats: Seats; owners: Me[]; hosted: boolean }>("/workspaces/current");
export const renameWorkspace = (name: string) => api.patch<{ id: string; name: string }>("/workspaces/current", { name });
export const listMembers = () => api.get<{ members: Member[]; seats: Seats }>("/workspaces/current/members");
export const setMemberRole = (userId: string, role: Member["role"]) => api.patch<{ userId: string; role: string }>(`/workspaces/current/members/${userId}`, { role });
export const removeMember = (userId: string) => api.del<void>(`/workspaces/current/members/${userId}`);
export const leaveWorkspace = () => api.post<void>("/workspaces/current/leave");
export const listInvites = () => api.get<{ invites: Invite[] }>("/workspaces/current/invites");
export const createInvite = (email: string, role: Invite["role"]) => api.post<{ invite: Invite }>("/workspaces/current/invites", { email, role });
export const resendInvite = (id: string) => api.post<{ invite: Invite }>(`/workspaces/current/invites/${id}/resend`);
export const revokeInvite = (id: string) => api.del<void>(`/workspaces/current/invites/${id}`);
export const getInvite = (token: string) => api.get<InviteLink>(`/invites/${encodeURIComponent(token)}`);
export const acceptInvite = (token: string) => api.post<{ workspace: Workspace }>(`/invites/${encodeURIComponent(token)}/accept`);
/** Where "Continue with Google" goes (a full-page navigation, not a fetch). */
export const googleStartUrl = (o: { invite?: string; hint?: string } = {}) => {
  const q = new URLSearchParams();
  if (o.invite) q.set("invite", o.invite);
  if (o.hint) q.set("hint", o.hint);
  const qs = q.toString();
  return `${API_BASE}/auth/google/start${qs ? `?${qs}` : ""}`;
};

/* ---------- the Trash (Task 28) ---------- */

export interface TrashData {
  /** How long deleted tasks are kept (30). */
  days: number;
  tasks: Task[];
  /** Archived projects; restoreGroupId is the change that archived it (undo it to bring the project back). */
  projects: (Project & { restoreGroupId: string | null })[];
  /** Archived memory: archivedAt is when (the 30 days count from it); restoreGroupId the change to undo to bring it back as it was. */
  memory: (MemoryEntry & { project: { id: string; key: string; name: string }; archivedAt: string; restoreGroupId: string | null })[];
}
export const getTrash = () => api.get<TrashData>("/trash");
/** Archives a project (op project.archive): it leaves the sidebar and waits in the Trash, with its tasks. */
export const archiveProject = (id: string) => api.post<OpsResult>(`/projects/${encodeURIComponent(id)}/archive`);
export const listProjects = () => api.get<{ projects: Project[] }>("/projects");
export const restoreTask = (idOrRef: string) => api.post<OpsResult>(`/tasks/${encodeURIComponent(idOrRef)}/restore`);
