import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigserial,
  boolean,
  check,
  customType,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const ts = (name: string) => timestamp(name, { withTimezone: true });
const bytea = customType<{ data: Buffer }>({ dataType: () => "bytea" });

export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").unique(),
    name: text("name").notNull(),
    passwordHash: text("password_hash"),
    authProvider: text("auth_provider").notNull().default("password"),
    providerSub: text("provider_sub"),
    createdAt: ts("created_at").notNull().defaultNow(),
    /**
     * When this address was last proven (Task 26): an email code was verified, Google said it is verified, or (the
     * 0014 backfill) the account was made by setup with a password. Accounts are only ever linked by a proven address.
     */
    emailVerifiedAt: ts("email_verified_at"),
    /**
     * Runs this server (Task 26 fix): reads the landing page's access requests. Set by first-run setup; 0015
     * backfills it for the owners of the oldest workspace. Never set by sign-up.
     */
    isServerAdmin: boolean("is_server_admin").notNull().default(false),
  },
  (t) => [unique("users_provider_sub_uq").on(t.authProvider, t.providerSub)],
);

/**
 * A browser session (cookie jade_session holds the token; only its SHA-256 is stored). `active_workspace_id` is the
 * workspace this session works in (Task 26): a person may belong to several. When it is null or the person has left
 * it, the session falls back to their earliest membership (members.created_at) and stores that.
 */
export const sessions = pgTable(
  "sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: ts("expires_at").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
    lastSeenAt: ts("last_seen_at").notNull().defaultNow(),
    activeWorkspaceId: uuid("active_workspace_id").references((): AnyPgColumn => workspaces.id, { onDelete: "set null" }),
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
);

export const workspaces = pgTable(
  "workspaces",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    /**
     * How long an agent's claim lasts with no request from it on that task (Task 25): any such request renews it;
     * when it lapses, the worker ends the run as expired and puts the task back in the queue. Owner setting.
     */
    claimLeaseMinutes: integer("claim_lease_minutes").notNull().default(120),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [check("workspaces_claim_lease_ck", sql`${t.claimLeaseMinutes} between 15 and 1440`)],
);

export const members = pgTable(
  "members",
  {
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    role: text("role").notNull(),
    /** When they joined (Task 26). A session with no usable active workspace falls back to the earliest. */
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.userId] }),
    index("members_user_created_idx").on(t.userId, t.createdAt),
    check("members_role_ck", sql`${t.role} in ('owner','member','viewer')`),
  ],
);

/**
 * Other ways a person signs in besides a password or an email code (Task 26): today Google, by its stable `sub`. A
 * person may have several; each (provider, subject) belongs to one person. `email` is the address the provider last
 * vouched for. The older users.auth_provider/provider_sub columns are left as they were (unused).
 */
export const userIdentities = pgTable(
  "user_identities",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    subject: text("subject").notNull(),
    email: text("email"),
    createdAt: ts("created_at").notNull().defaultNow(),
    lastUsedAt: ts("last_used_at"),
  },
  (t) => [
    unique("user_identities_provider_subject_uq").on(t.provider, t.subject),
    index("user_identities_user_idx").on(t.userId),
    check("user_identities_provider_ck", sql`${t.provider} in ('google')`),
  ],
);

/**
 * Sign-in codes sent by email (Task 26): six digits, 10 minutes, at most 5 tries. Only HMAC(pepper, id + code) is
 * stored. Rows stay a day after they are made (the hourly send limit counts them), then the worker deletes them.
 * Only the newest code for an address can be used.
 */
export const emailCodes = pgTable(
  "email_codes",
  {
    id: uuid("id").primaryKey(),
    email: text("email").notNull(),
    codeHash: text("code_hash").notNull(),
    attempts: integer("attempts").notNull().default(0),
    createdAt: ts("created_at").notNull().defaultNow(),
    expiresAt: ts("expires_at").notNull(),
    consumedAt: ts("consumed_at"),
    /**
     * HMAC(pepper, the requester's address group) (Task 26 fix): the per-minute and per-hour limits, and which code
     * a check is against, are per address and requester, so someone else asking for codes can't lock a person out.
     */
    clientHash: text("client_hash"),
  },
  (t) => [
    index("email_codes_email_idx").on(t.email, t.createdAt),
    index("email_codes_created_idx").on(t.createdAt),
    check("email_codes_attempts_ck", sql`${t.attempts} between 0 and 5`),
  ],
);

/**
 * Every invite email sent (Task 26 fix): first sends and resends. The daily caps on invites (per inviter, per
 * workspace, and lower for new accounts) are counted here, so they survive restarts. Kept a week.
 */
export const inviteSends = pgTable(
  "invite_sends",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    invitedBy: uuid("invited_by").references(() => users.id, { onDelete: "cascade" }),
    inviteId: uuid("invite_id"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("invite_sends_by_idx").on(t.invitedBy, t.createdAt), index("invite_sends_ws_idx").on(t.workspaceId, t.createdAt)],
);

/**
 * Team invites (Task 26): an owner invites an address as a member or viewer. The emailed link carries a random
 * token; only HMAC(pepper, token) is stored. Seven days, single use; Resend makes a new token and a new expiry on the
 * same row. At most one open (not accepted, not revoked) invite per address per workspace.
 */
export const invites = pgTable(
  "invites",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    role: text("role").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    invitedBy: uuid("invited_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: ts("created_at").notNull().defaultNow(),
    expiresAt: ts("expires_at").notNull(),
    acceptedAt: ts("accepted_at"),
    acceptedBy: uuid("accepted_by").references(() => users.id, { onDelete: "set null" }),
    revokedAt: ts("revoked_at"),
  },
  (t) => [
    index("invites_ws_idx").on(t.workspaceId, t.createdAt),
    uniqueIndex("invites_open_uq").on(t.workspaceId, t.email).where(sql`${t.acceptedAt} is null and ${t.revokedAt} is null`),
    check("invites_role_ck", sql`${t.role} in ('member','viewer')`),
  ],
);

export const projects = pgTable(
  "projects",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    name: text("name").notNull(),
    color: text("color").notNull(),
    private: boolean("private").notNull().default(false),
    nextTaskNumber: integer("next_task_number").notNull().default(1),
    archivedAt: ts("archived_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [unique("projects_workspace_key_uq").on(t.workspaceId, t.key)],
);

export const projectMembers = pgTable(
  "project_members",
  {
    projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.userId] })],
);

export const agentKeys = pgTable(
  "agent_keys",
  {
  keyId: text("key_id").primaryKey(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  secretHash: text("secret_hash").notNull(),
  projectIds: uuid("project_ids").array().notNull(),
  /**
   * "All projects I can see, including future ones" (Task 17b): the key reaches whatever its creator can see at the
   * time of each request; projectIds is then empty and ignored.
   */
  allProjects: boolean("all_projects").notNull().default(false),
  scopes: text("scopes").array().notNull(),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: ts("created_at").notNull().defaultNow(),
  lastUsedAt: ts("last_used_at"),
  revokedAt: ts("revoked_at"),
  /** The MCP client that last connected with this key (initialize's clientInfo), e.g. "Claude Code" (Task 25). */
  lastClient: text("last_client"),
  },
  // A key for all projects keeps no list of its own (Task 17b).
  (t) => [check("agent_keys_all_projects_ck", sql`not ${t.allProjects} or cardinality(${t.projectIds}) = 0`)],
);

export const tasks = pgTable(
  "tasks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    number: integer("number").notNull(),
    kind: text("kind").notNull().default("task"),
    issueType: text("issue_type"),
    severity: text("severity"),
    steps: text("steps"),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    status: text("status").notNull().default("todo"),
    priority: integer("priority").notNull().default(0),
    due: date("due", { mode: "string" }),
    start: date("start", { mode: "string" }),
    estimateMinutes: integer("estimate_minutes"),
    labels: text("labels").array().notNull().default(sql`'{}'::text[]`),
    links: jsonb("links").$type<{ url: string; title?: string }[]>().notNull().default(sql`'[]'::jsonb`),
    assigneeUserId: uuid("assignee_user_id").references(() => users.id, { onDelete: "set null" }),
    assigneeAgentKeyId: text("assignee_agent_key_id").references(() => agentKeys.keyId, { onDelete: "set null" }),
    parentId: uuid("parent_id").references((): AnyPgColumn => tasks.id, { onDelete: "set null" }),
    sortOrder: doublePrecision("sort_order").notNull().default(0),
    deletedAt: ts("deleted_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    unique("tasks_project_number_uq").on(t.projectId, t.number),
    index("tasks_ws_project_idx").on(t.workspaceId, t.projectId),
    index("tasks_ws_deleted_idx").on(t.workspaceId, t.deletedAt),
    check("tasks_status_ck", sql`${t.status} in ('backlog','todo','in_progress','blocked','done','cancelled')`),
    check("tasks_priority_ck", sql`${t.priority} between 0 and 4`),
    check("tasks_kind_ck", sql`${t.kind} in ('task','issue')`),
    check("tasks_issue_type_ck", sql`${t.issueType} is null or ${t.issueType} in ('bug','feature','question')`),
    check("tasks_severity_ck", sql`${t.severity} is null or ${t.severity} in ('low','medium','high','critical')`),
    // One assignee: a person or an agent, never both (Ruling 46).
    check("tasks_one_assignee_ck", sql`${t.assigneeUserId} is null or ${t.assigneeAgentKeyId} is null`),
  ],
);

export const activity = pgTable(
  "activity",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    groupId: uuid("group_id").notNull(),
    actorType: text("actor_type").notNull(),
    actorId: text("actor_id"),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id").notNull(),
    action: text("action").notNull(),
    before: jsonb("before"),
    after: jsonb("after"),
    createdAt: ts("created_at").notNull().defaultNow(),
    undoneAt: ts("undone_at"),
    undoOf: uuid("undo_of"),
    /** The agent run this change was part of (Task 25): "Undo run" undoes every group that holds such rows. */
    runId: uuid("run_id"),
  },
  (t) => [
    index("activity_ws_id_idx").on(t.workspaceId, t.id),
    index("activity_run_idx").on(t.runId).where(sql`${t.runId} is not null`),
    index("activity_group_idx").on(t.groupId),
    index("activity_undo_of_idx").on(t.undoOf),
    // An agent key's latest writes (Agents page, sidebar agent card).
    index("activity_agent_idx").on(t.workspaceId, t.actorId, t.id).where(sql`${t.actorType} = 'agent'`),
    check("activity_actor_type_ck", sql`${t.actorType} in ('user','ai','agent')`),
    check("activity_action_ck", sql`${t.action} in ('create','update','delete','restore')`),
  ],
);

export const aiSettings = pgTable("ai_settings", {
  workspaceId: uuid("workspace_id").primaryKey().references(() => workspaces.id, { onDelete: "cascade" }),
  provider: text("provider").notNull(),
  model: text("model").notNull(),
  /** Custom (OpenAI-compatible) provider only: the owner's base URL, checked by ai/baseUrl.ts. Null otherwise. */
  baseUrl: text("base_url"),
  keyCiphertext: bytea("key_ciphertext").notNull(),
  keyIv: bytea("key_iv").notNull(),
  keyTag: bytea("key_tag").notNull(),
  updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export const chatMessages = pgTable(
  "chat_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    role: text("role").notNull(),
    parts: jsonb("parts").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("chat_ws_user_created_idx").on(t.workspaceId, t.userId, t.createdAt),
    check("chat_role_ck", sql`${t.role} in ('user','assistant','tool')`),
  ],
);

const tsvector = customType<{ data: string }>({ dataType: () => "tsvector" });

/**
 * Project memory (Task 24, spec Part A): short entries, one idea each, read by every agent on the project.
 * `source_*` is who wrote it (a person, or an agent key plus the key's name at the time). `evidence` is
 * {taskId?, urls?}. `review_after` (by kind: facts and locations 60 days, gotchas 90, the rest never) is when an
 * active entry asks to be checked again. `confirmed_at` is when a person last confirmed it (made it, or Keep).
 * `search` is the full-text vector; a trigram index on `text` finds near-duplicates (pg_trgm).
 */
export const memoryEntries = pgTable(
  "memory_entries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    text: text("text").notNull(),
    status: text("status").notNull().default("active"),
    /** Why it was archived or superseded (forget's reason), if one was given. */
    statusReason: text("status_reason"),
    sourceType: text("source_type").notNull(),
    sourceUserId: uuid("source_user_id").references(() => users.id, { onDelete: "set null" }),
    sourceAgentKeyId: text("source_agent_key_id").references(() => agentKeys.keyId, { onDelete: "set null" }),
    sourceName: text("source_name").notNull(),
    evidence: jsonb("evidence").$type<{ taskId?: string; urls?: string[] }>().notNull().default(sql`'{}'::jsonb`),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    confirmedAt: ts("confirmed_at"),
    reviewAfter: ts("review_after"),
    supersededBy: uuid("superseded_by").references((): AnyPgColumn => memoryEntries.id, { onDelete: "set null" }),
    search: tsvector("search").generatedAlwaysAs(sql`to_tsvector('english', text)`),
    /**
     * Path globs the entry is about (Notebook, 0025), e.g. apps/api/auth/**: the session brief puts it first when the
     * branch touches a matching file, and leaves it out when it touches none. Empty = the whole project.
     */
    paths: text("paths").array().notNull().default(sql`'{}'::text[]`),
    /**
     * Where the entry came from when not written by hand (Notebook, 0025): `import` = the cold-start import of a repo
     * (README, commits, TODOs, scripts). Imported entries wait for review but briefs include them, marked as imported.
     * `import_key` names the imported fact (scripts, layout, commits, prs, todo:<path>:<hash>) so a re-import updates
     * it in place instead of adding a copy.
     */
    origin: text("origin"),
    importKey: text("import_key"),
  },
  (t) => [
    uniqueIndex("memory_import_key_uq").on(t.projectId, t.importKey).where(sql`${t.importKey} is not null`),
    check("memory_origin_ck", sql`${t.origin} is null or ${t.origin} in ('import')`),
    index("memory_ws_project_idx").on(t.workspaceId, t.projectId, t.status),
    index("memory_search_idx").using("gin", t.search),
    index("memory_text_trgm_idx").using("gin", sql`${t.text} gin_trgm_ops`),
    check("memory_kind_ck", sql`${t.kind} in ('rule','decision','gotcha','where','fact','open_question')`),
    check("memory_status_ck", sql`${t.status} in ('active','needs_review','superseded','archived')`),
    check("memory_source_ck", sql`${t.sourceType} in ('user','agent','ai')`),
    check("memory_text_len_ck", sql`char_length(${t.text}) between 1 and 500`),
  ],
);

/**
 * The task timeline (Task 24): notes, checkpoints and system lines, newest last. Never appended to the description
 * again. A checkpoint's fields (done, next, files, blockers, decisions, previousId) are in `data`. `deleted_at` is
 * set by Undo (a note can be undone like any change).
 */
export const taskNotes = pgTable(
  "task_notes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    taskId: uuid("task_id").notNull().references(() => tasks.id, { onDelete: "cascade" }),
    kind: text("kind").notNull().default("note"),
    body: text("body").notNull(),
    data: jsonb("data").$type<Record<string, unknown>>(),
    authorType: text("author_type").notNull(),
    authorUserId: uuid("author_user_id").references(() => users.id, { onDelete: "set null" }),
    authorAgentKeyId: text("author_agent_key_id").references(() => agentKeys.keyId, { onDelete: "set null" }),
    authorName: text("author_name").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
    deletedAt: ts("deleted_at"),
  },
  (t) => [
    index("task_notes_task_idx").on(t.taskId, t.createdAt),
    check("task_notes_kind_ck", sql`${t.kind} in ('note','checkpoint','system')`),
    check("task_notes_author_ck", sql`${t.authorType} in ('user','agent','ai','system')`),
  ],
);

/**
 * Agent runs (Task 25, spec Part B): one agent key working one task, from its claim to complete, release, expiry,
 * take back or hand off. `state` is working, waiting_on_you (it asked the person something), paused (a person paused
 * it: its calls about this task are refused until resumed) or ended (then `outcome` says how). Quiet (no request
 * for 15 minutes) and looping (`loop_flag`) are shown on top of the state. `lease_expires_at` moves forward on every
 * request from the key about the task. client/repo/branch are what the agent says about itself.
 */
export const agentRuns = pgTable(
  "agent_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    agentKeyId: text("agent_key_id").notNull().references(() => agentKeys.keyId, { onDelete: "cascade" }),
    /** The key's name when the run started. */
    agentName: text("agent_name").notNull(),
    taskId: uuid("task_id").notNull().references(() => tasks.id, { onDelete: "cascade" }),
    client: text("client"),
    repo: text("repo"),
    branch: text("branch"),
    state: text("state").notNull().default("working"),
    lastNote: text("last_note"),
    startedAt: ts("started_at").notNull().defaultNow(),
    lastSeenAt: ts("last_seen_at").notNull().defaultNow(),
    leaseExpiresAt: ts("lease_expires_at").notNull(),
    endedAt: ts("ended_at"),
    outcome: text("outcome"),
    pausedAt: ts("paused_at"),
    pausedBy: uuid("paused_by").references(() => users.id, { onDelete: "set null" }),
    /** Set by loop detection: {kind, reason, at}. */
    loopFlag: jsonb("loop_flag").$type<{ kind: string; reason: string; at: string }>(),
    /** ask_human: the open (or last) question, and the person's answer. */
    question: text("question"),
    askedAt: ts("asked_at"),
    answer: text("answer"),
    answeredAt: ts("answered_at"),
    answeredBy: uuid("answered_by").references(() => users.id, { onDelete: "set null" }),
    /** When the agent was given the answer (its next get_task or resume_task). */
    answerSeenAt: ts("answer_seen_at"),
    /** Optional usage the agent reported on complete_task: {inputTokens?, outputTokens?, costUsd?}. */
    usage: jsonb("usage").$type<{ inputTokens?: number; outputTokens?: number; costUsd?: number }>(),
    /** Hand off: the key the task was handed to. */
    handedTo: text("handed_to").references(() => agentKeys.keyId, { onDelete: "set null" }),
  },
  (t) => [
    // One live run per key and task.
    uniqueIndex("agent_runs_live_uq").on(t.agentKeyId, t.taskId).where(sql`${t.endedAt} is null`),
    index("agent_runs_ws_live_idx").on(t.workspaceId, t.leaseExpiresAt).where(sql`${t.endedAt} is null`),
    index("agent_runs_ws_started_idx").on(t.workspaceId, t.startedAt),
    index("agent_runs_task_idx").on(t.taskId, t.startedAt),
    check("agent_runs_state_ck", sql`${t.state} in ('working','waiting_on_you','paused','ended')`),
    check(
      "agent_runs_outcome_ck",
      sql`${t.outcome} is null or ${t.outcome} in ('done','released','expired','taken_back','handed_off','cancelled','reassigned','undone','revoked')`,
    ),
    check("agent_runs_ended_ck", sql`(${t.state} = 'ended') = (${t.endedAt} is not null)`),
  ],
);

/**
 * What happened in a run, oldest first: claim, progress, question, pause, resume, hand off, take back, expiry,
 * loop flags, the end. The task drawer merges these with the task's notes into one timeline.
 */
export const agentRunEvents = pgTable(
  "agent_run_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Insertion order: events written in the same instant keep the order they happened in. */
    seq: bigserial("seq", { mode: "number" }).notNull(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    runId: uuid("run_id").notNull().references(() => agentRuns.id, { onDelete: "cascade" }),
    taskId: uuid("task_id").notNull().references(() => tasks.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    body: text("body"),
    data: jsonb("data").$type<Record<string, unknown>>(),
    actorType: text("actor_type").notNull(),
    actorId: text("actor_id"),
    actorName: text("actor_name").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("agent_run_events_run_idx").on(t.runId, t.seq),
    index("agent_run_events_task_idx").on(t.taskId, t.seq),
    check(
      "agent_run_events_kind_ck",
      sql`${t.kind} in ('claim','progress','question','answer','pause','resume','handoff','take_back','expired','loop','end')`,
    ),
    check("agent_run_events_actor_ck", sql`${t.actorType} in ('user','agent','system')`),
  ],
);

/** What a webhook can subscribe to (Ruling 43; memory events, Task 28). */
export const WEBHOOK_EVENTS = [
  "task.created",
  "task.updated",
  "task.completed",
  "task.deleted",
  "task.assigned_to_agent",
  "task.note_added",
  "memory.created",
  "memory.updated",
  "memory.status_changed",
] as const;

/**
 * Outgoing webhooks (Ruling 43, owner only). The signing secret and the optional custom header's value are
 * stored only encrypted (AES-256-GCM under JADE_MASTER_KEY, AAD = workspace id). `leaseUntil` is the
 * worker's per-hook lease: one delivery in flight per hook.
 */
export const webhooks = pgTable(
  "webhooks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    url: text("url").notNull(),
    events: text("events").array().notNull(),
    secretCiphertext: bytea("secret_ciphertext").notNull(),
    secretIv: bytea("secret_iv").notNull(),
    secretTag: bytea("secret_tag").notNull(),
    headerName: text("header_name"),
    headerCiphertext: bytea("header_ciphertext"),
    headerIv: bytea("header_iv"),
    headerTag: bytea("header_tag"),
    active: boolean("active").notNull().default(true),
    leaseUntil: ts("lease_until"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("webhooks_ws_idx").on(t.workspaceId),
    check(
      "webhooks_events_ck",
      sql`cardinality(${t.events}) > 0 and ${t.events} <@ array['task.created','task.updated','task.completed','task.deleted','task.assigned_to_agent','task.note_added','memory.created','memory.updated','memory.status_changed']::text[]`,
    ),
    check("webhooks_header_ck", sql`(${t.headerName} is null) = (${t.headerCiphertext} is null)`),
  ],
);

/**
 * The webhook outbox and its delivery log: one row per (hook, event), written in the same transaction as the
 * activity rows it describes (at-least-once), then sent by the worker. Keeps the last attempt's status code,
 * latency and error class; never a response body. The worker keeps the last 50 finished rows per hook.
 */
export const webhookOutbox = pgTable(
  "webhook_outbox",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    webhookId: uuid("webhook_id").notNull().references(() => webhooks.id, { onDelete: "cascade" }),
    deliveryId: uuid("delivery_id").notNull().unique(),
    event: text("event").notNull(),
    payload: jsonb("payload").notNull(),
    status: text("status").notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: ts("next_attempt_at").notNull().defaultNow(),
    lastAttemptAt: ts("last_attempt_at"),
    statusCode: integer("status_code"),
    latencyMs: integer("latency_ms"),
    errorClass: text("error_class"),
    createdAt: ts("created_at").notNull().defaultNow(),
    completedAt: ts("completed_at"),
  },
  (t) => [
    index("webhook_outbox_due_idx").on(t.nextAttemptAt).where(sql`${t.status} = 'pending'`),
    index("webhook_outbox_hook_idx").on(t.webhookId, t.id),
    check("webhook_outbox_status_ck", sql`${t.status} in ('pending','delivered','failed')`),
  ],
);

/**
 * Request access from the public landing page (Ruling 48): one row per address (a repeat is a no-op), with an
 * optional note. Not tied to a workspace: the instance owner reads and deletes them in Settings → Requests.
 */
export const waitlist = pgTable("waitlist", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull().unique(),
  note: text("note"),
  createdAt: ts("created_at").notNull().defaultNow(),
});

/**
 * Billing for hosted Jade (Task 27): one row per workspace. `state` is the plan's state: `free` (the default: one
 * person, 3 active projects, 2 active agent keys, 7 days of run history), or `active` / `past_due` on a paid Razorpay
 * subscription (Pro or Team; the source of truth, re-fetched on every webhook and checkout verification). A paid plan
 * that ends (cancelled at its period end, or a failed charge past its 7-day grace) drops back to `free`; nothing is
 * deleted. `exempt` (the server admin's own workspaces, or one an admin marks) wins over every state: no limits. Limits
 * apply only on a hosted server with billing set up (billing/gate.ts). (0016 made these rows with Stripe names and a
 * trial; 0017 renamed them for Razorpay; 0018 replaced the trial with the Free plan.)
 */
/** One duplicate subscription to cancel (the workspace_billing.cancel_queue entries). */
export interface CancelEntry {
  id: string;
  charged: boolean;
  status?: "pending" | "done" | "manual";
  attempts?: number;
  firstFailedAt?: string;
  nextAt?: string;
}

export const workspaceBilling = pgTable(
  "workspace_billing",
  {
    workspaceId: uuid("workspace_id")
      .primaryKey()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    state: text("state").notNull().default("free"),
    exempt: boolean("exempt").notNull().default(false),
    /** The paid plan (`pro` or `team`) while one is active or past due; null on Free. */
    plan: text("plan"),
    /** The founder price for life: set once the workspace pays at the founder price, never cleared. */
    founderPrice: boolean("founder_price").notNull().default(false),
    /** Razorpay's customer for the subscription (one person may pay for several workspaces, so not unique). */
    razorpayCustomerId: text("razorpay_customer_id"),
    /** The workspace's subscription: once authorised, this is how webhooks find the workspace. */
    razorpaySubscriptionId: text("razorpay_subscription_id").unique(),
    /** A subscription a checkout created that hasn't been authorised yet (it expires after 24 hours). */
    pendingSubscriptionId: text("pending_subscription_id").unique(),
    pendingPlan: text("pending_plan"),
    pendingSince: ts("pending_since"),
    /** Razorpay's own status of the subscription (active, pending, halted, cancelled, ...), as last fetched. */
    subscriptionStatus: text("subscription_status"),
    /** When Razorpay created that subscription: of two subscriptions, the newer one wins. */
    subscriptionCreatedAt: ts("subscription_created_at"),
    /** Razorpay's hosted page for the subscription (authorise, or pay a pending charge). */
    shortUrl: text("short_url"),
    /** How many cycles have been charged; 0 means it was never paid. */
    paidCount: integer("paid_count"),
    /** The quantity Razorpay bills (Team: seats, at least 2; Pro: 1). */
    seatsBilled: integer("seats_billed"),
    /** What Razorpay charges each cycle (plan amount × quantity), in the currency's smallest unit (paise). */
    amountMinor: integer("amount_minor"),
    currency: text("currency"),
    currentPeriodEnd: ts("current_period_end"),
    /** The owner cancelled: the plan ends at currentPeriodEnd. */
    cancelAtPeriodEnd: boolean("cancel_at_period_end").notNull().default(false),
    /** When a failed charge was first seen; the grace period runs 7 days from here. */
    pastDueSince: ts("past_due_since"),
    /** When a paid plan last ended and the workspace dropped to Free, and why. */
    downgradedAt: ts("downgraded_at"),
    downgradeReason: text("downgrade_reason"),
    /** The last seat-count update failed at this time; the worker retries. */
    seatSyncFailedAt: ts("seat_sync_failed_at"),
    /** Razorpay's own words when it refused a seat change (shown to the owner). */
    seatSyncError: text("seat_sync_error"),
    /**
     * Fix round 1 (0019). The owner who started the paid plan: on Free, the one person who may write (else the earliest
     * owner), so promoting people to owner on Free can't buy back writes.
     */
    billingOwnerId: uuid("billing_owner_id").references(() => users.id, { onDelete: "set null" }),
    /** The end of the last period Razorpay charged successfully: a cancelled plan works until here, never further. */
    paidThrough: ts("paid_through"),
    /** A short lease on the workspace's billing (checkout, seat sync): held without a DB transaction across Razorpay calls. */
    billingLockUntil: ts("billing_lock_until"),
    /** A plain notice for the owners (e.g. an older plan that was charged was cancelled), and when. */
    notice: text("notice"),
    noticeAt: ts("notice_at"),
    /** When the stored subscription snapshot was fetched from Razorpay: an older fetch never overwrites a newer one. */
    subscriptionSyncedAt: ts("subscription_synced_at"),
    /** Fix round 2 (0020). The billing lease's holder: only the holder can renew, write under or release it. */
    billingLockToken: text("billing_lock_token"),
    /**
     * Duplicate Jade subscriptions to cancel at Razorpay, and what became of them (billing/sync.ts): pending ones are
     * retried hourly for a day, then daily; after 7 days (or a refusal while still live) they are "manual" for the admin.
     */
    cancelQueue: jsonb("cancel_queue").$type<CancelEntry[]>().notNull().default([]),
    /** A charged duplicate was cancelled (or is being): the server admin refunds it (Settings → Admin), then clears this. */
    refundDueAt: ts("refund_due_at"),
    /** The workspace pays the founder price though all 10 places were taken (it paid, so it keeps it): shown to the admin. */
    founderOverflowAt: ts("founder_overflow_at"),
    /** Task 32 (0022): the subscription is on the server admin's test plan (RAZORPAY_PLAN_TEST); it still gives Pro. */
    isTest: boolean("is_test").notNull().default(false),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("workspace_billing_state_idx").on(t.state),
    check("workspace_billing_state_ck", sql`${t.state} in ('free','active','past_due')`),
    check("workspace_billing_plan_ck", sql`${t.plan} is null or ${t.plan} in ('pro','team')`),
    check("workspace_billing_pending_plan_ck", sql`${t.pendingPlan} is null or ${t.pendingPlan} in ('pro','team')`),
    check("workspace_billing_downgrade_reason_ck", sql`${t.downgradeReason} is null or ${t.downgradeReason} in ('payment_failed','canceled')`),
  ],
);

/** Razorpay webhook events already handled (Task 27), by x-razorpay-event-id: a replayed event is a no-op. Kept 30 days. */
export const billingEvents = pgTable(
  "billing_events",
  {
    id: text("id").primaryKey(),
    type: text("type").notNull(),
    workspaceId: uuid("workspace_id").references(() => workspaces.id, { onDelete: "set null" }),
    receivedAt: ts("received_at").notNull().defaultNow(),
  },
  (t) => [index("billing_events_received_idx").on(t.receivedAt)],
);

/**
 * The founder price's 10 places (Task 27): the first 10 workspaces that start a paid subscription pay the founder
 * price for life. A checkout takes a place ("held") under a server-wide lock, so two checkouts can't both take the
 * last one; the first charge makes it "used" for good; a subscription never authorised within 24 hours, or cancelled
 * before its first charge, gives it back. The slot number can only be 1 to 10.
 */
export const billingFounderSlots = pgTable(
  "billing_founder_slots",
  {
    slot: integer("slot").primaryKey(),
    workspaceId: uuid("workspace_id")
      .unique()
      .references(() => workspaces.id, { onDelete: "set null" }),
    status: text("status").notNull(),
    /** The Razorpay subscription the place was taken for. */
    subscriptionId: text("subscription_id"),
    claimedAt: ts("claimed_at").notNull().defaultNow(),
    usedAt: ts("used_at"),
  },
  (t) => [
    check("billing_founder_slots_slot_ck", sql`${t.slot} between 1 and 10`),
    check("billing_founder_slots_status_ck", sql`${t.status} in ('held','used')`),
  ],
);

/**
 * Discount codes (Task 33, 0023): ₹10 for one month of Pro, no renewal. The server admin makes them (Settings → Admin)
 * and switches them off or on; never deleted. `code` is stored upper-case (codes are case-insensitive, 8–32 letters,
 * digits or dashes). `uses` counts subscriptions charged on the code; never more than `max_uses` (checkouts reserve a
 * use first).
 */
export const billingCodes = pgTable(
  "billing_codes",
  {
    code: text("code").primaryKey(),
    maxUses: integer("max_uses").notNull(),
    uses: integer("uses").notNull().default(0),
    expiresAt: ts("expires_at"),
    active: boolean("active").notNull().default(true),
    createdAt: ts("created_at").notNull().defaultNow(),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [
    check("billing_codes_code_ck", sql`${t.code} ~ '^[A-Z0-9-]{8,32}$'`),
    check("billing_codes_max_uses_ck", sql`${t.maxUses} >= 1`),
    check("billing_codes_uses_ck", sql`${t.uses} >= 0`),
  ],
);

/**
 * A workspace's discount code (Task 33), at most one ever: `held` while its checkout waits (the reservation counts
 * against the code's max uses; given back if the checkout never starts, or its subscription isn't paid within its
 * 30-minute window or ends unpaid), `used` once the subscription was charged (for good: no second code). `claimed_by`
 * is the owner who checked out: one open hold per person across all their workspaces.
 */
export const billingCodeRedemptions = pgTable(
  "billing_code_redemptions",
  {
    workspaceId: uuid("workspace_id")
      .primaryKey()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    code: text("code")
      .notNull()
      .references(() => billingCodes.code),
    status: text("status").notNull(),
    subscriptionId: text("subscription_id"),
    claimedBy: uuid("claimed_by").references(() => users.id, { onDelete: "set null" }),
    claimedAt: ts("claimed_at").notNull().defaultNow(),
    usedAt: ts("used_at"),
  },
  (t) => [
    index("billing_code_redemptions_code_idx").on(t.code, t.status),
    index("billing_code_redemptions_claimed_by_idx").on(t.claimedBy, t.status),
    check("billing_code_redemptions_status_ck", sql`${t.status} in ('held','used')`),
  ],
);

/**
 * `npx jade-connect` (Task 35, 0024): a device-authorization request (RFC 8628 style). The CLI starts it and gets a
 * device code (only HMAC(pepper, code) is stored here) and a short user code (XXXX-XXXX) that a signed-in person
 * approves or denies on /connect. Approving makes one agent key per tool (the usual key code, hashing and plan limits);
 * the plaintext keys are sealed (AES-256-GCM under JADE_MASTER_KEY) only until the one poll that returns them, then
 * wiped (status `consumed`). Pending requests last 10 minutes; approved ones 5 minutes more, after which keys that were
 * never collected are revoked (status `expired`). Rows are deleted a day after they were made.
 */
export const connectRequests = pgTable(
  "connect_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    deviceCodeHash: text("device_code_hash").notNull().unique(),
    userCode: text("user_code").notNull(),
    clientName: text("client_name").notNull(),
    hostname: text("hostname").notNull(),
    tools: text("tools").array().notNull(),
    status: text("status").notNull().default("pending"),
    /** Set on approval: where the keys were made. */
    workspaceId: uuid("workspace_id").references(() => workspaces.id, { onDelete: "cascade" }),
    /** The person who approved (the keys' creator). */
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: ts("created_at").notNull().defaultNow(),
    expiresAt: ts("expires_at").notNull(),
    approvedAt: ts("approved_at"),
    lastPolledAt: ts("last_polled_at"),
    /**
     * Where the CLI called start from (Task 35 fix): its address and network (an IPv4 address, or an IPv6 /64). The
     * approve page warns, and asks for the code to be typed, when the approver's network differs. Deleted with the row.
     */
    clientIp: text("client_ip"),
    clientNet: text("client_net"),
    /** The keys made on approval (ids only), so keys never collected can be revoked. */
    keyIds: text("key_ids").array().notNull().default(sql`'{}'::text[]`),
    /** Tools left out on approval (Free's key limit), with why. Never a secret. */
    skipped: jsonb("skipped").$type<{ tool: string; reason: string }[]>().notNull().default([]),
    keysCiphertext: bytea("keys_ciphertext"),
    keysIv: bytea("keys_iv"),
    keysTag: bytea("keys_tag"),
  },
  (t) => [
    uniqueIndex("connect_requests_open_code_uq").on(t.userCode).where(sql`${t.status} = 'pending'`),
    index("connect_requests_expires_idx").on(t.status, t.expiresAt),
    index("connect_requests_created_idx").on(t.createdAt),
    check("connect_requests_status_ck", sql`${t.status} in ('pending','approved','denied','consumed','expired')`),
    check("connect_requests_user_code_ck", sql`${t.userCode} ~ '^[A-Z0-9]{8}$'`),
  ],
);

/* ---------- the Notebook (N1, 0025) ---------- */

/**
 * Decisions (Notebook): what was chosen and why, on a task (numbered D1, D2… per task) or for the whole project
 * (numbered per project). Written by people and agents (an agent's `run_id` and `session_id` say which session), or
 * made from a person's answer to an agent's question (`origin` answer). A person can promote one to a project rule
 * (`promoted_memory_id`). Every edit bumps `version` and writes a block_versions row; a delete is soft.
 */
export const decisions = pgTable(
  "decisions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    taskId: uuid("task_id").references(() => tasks.id, { onDelete: "cascade" }),
    number: integer("number").notNull(),
    statement: text("statement").notNull(),
    why: text("why"),
    step: integer("step"),
    origin: text("origin").notNull().default("manual"),
    /** For an answer's decision: the change group of the answer's note, so undoing the answer removes it too. */
    groupId: uuid("group_id"),
    runId: uuid("run_id").references(() => agentRuns.id, { onDelete: "set null" }),
    sessionId: text("session_id"),
    authorType: text("author_type").notNull(),
    authorUserId: uuid("author_user_id").references(() => users.id, { onDelete: "set null" }),
    authorAgentKeyId: text("author_agent_key_id").references(() => agentKeys.keyId, { onDelete: "set null" }),
    authorName: text("author_name").notNull(),
    promotedMemoryId: uuid("promoted_memory_id").references(() => memoryEntries.id, { onDelete: "set null" }),
    version: integer("version").notNull().default(1),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    deletedAt: ts("deleted_at"),
  },
  (t) => [
    uniqueIndex("decisions_task_number_uq").on(t.taskId, t.number).where(sql`${t.taskId} is not null`),
    uniqueIndex("decisions_project_number_uq").on(t.projectId, t.number).where(sql`${t.taskId} is null`),
    index("decisions_project_idx").on(t.projectId, t.createdAt),
    check("decisions_statement_len_ck", sql`char_length(${t.statement}) between 1 and 500`),
    check("decisions_why_len_ck", sql`${t.why} is null or char_length(${t.why}) <= 2000`),
    check("decisions_origin_ck", sql`${t.origin} in ('manual','answer','checkpoint')`),
    check("decisions_author_ck", sql`${t.authorType} in ('user','agent','ai')`),
  ],
);

/**
 * Free blocks on a page (Notebook): a task page's summary, plan steps, notes and handoff, a project page's overview
 * and architecture notes. `body` is {text, state?, url?, commit?, paths?}. Optimistic locking: an edit names the
 * version it read and is refused (409) if the block moved on. Agents may edit text people wrote (founder decision):
 * every create, edit, delete and restore writes a block_versions row, so it can be seen and restored.
 */
export const pageBlocks = pgTable(
  "page_blocks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    taskId: uuid("task_id").references(() => tasks.id, { onDelete: "cascade" }),
    pageKind: text("page_kind").notNull(),
    section: text("section").notNull(),
    kind: text("kind").notNull().default("text"),
    body: jsonb("body").$type<{ text: string; state?: string; url?: string; commit?: string; paths?: string[]; source?: "import" }>().notNull(),
    position: doublePrecision("position").notNull().default(0),
    version: integer("version").notNull().default(1),
    authorType: text("author_type").notNull(),
    authorUserId: uuid("author_user_id").references(() => users.id, { onDelete: "set null" }),
    authorAgentKeyId: text("author_agent_key_id").references(() => agentKeys.keyId, { onDelete: "set null" }),
    authorName: text("author_name").notNull(),
    /** Who changed it last (type and name), for "edited by Claude Code". */
    editedByType: text("edited_by_type"),
    editedByName: text("edited_by_name"),
    runId: uuid("run_id").references(() => agentRuns.id, { onDelete: "set null" }),
    sessionId: text("session_id"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    deletedAt: ts("deleted_at"),
  },
  (t) => [
    index("page_blocks_task_idx").on(t.taskId, t.section, t.position),
    index("page_blocks_project_idx").on(t.projectId, t.pageKind, t.section, t.position),
    check("page_blocks_page_kind_ck", sql`${t.pageKind} in ('task','project')`),
    check("page_blocks_page_task_ck", sql`(${t.pageKind} = 'task') = (${t.taskId} is not null)`),
    check("page_blocks_section_ck", sql`${t.section} in ('summary','plan','note','architecture','overview','handoff')`),
    check("page_blocks_kind_ck", sql`${t.kind} in ('text','heading','todo','step','link')`),
    check("page_blocks_author_ck", sql`${t.authorType} in ('user','agent','ai')`),
  ],
);

/**
 * Page history (Notebook): one row per change to a block or a decision (create, update, delete, restore) with who,
 * when, and the record before and after. "Restore" writes the chosen version back as a new change.
 */
export const blockVersions = pgTable(
  "block_versions",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    taskId: uuid("task_id").references(() => tasks.id, { onDelete: "cascade" }),
    entityType: text("entity_type").notNull(),
    entityId: uuid("entity_id").notNull(),
    version: integer("version").notNull(),
    action: text("action").notNull(),
    before: jsonb("before"),
    after: jsonb("after"),
    authorType: text("author_type").notNull(),
    authorId: text("author_id"),
    authorName: text("author_name").notNull(),
    runId: uuid("run_id"),
    sessionId: text("session_id"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("block_versions_entity_uq").on(t.entityType, t.entityId, t.version),
    index("block_versions_task_idx").on(t.taskId, t.id),
    index("block_versions_project_idx").on(t.projectId, t.id),
    check("block_versions_entity_ck", sql`${t.entityType} in ('block','decision')`),
    check("block_versions_action_ck", sql`${t.action} in ('create','update','delete','restore')`),
    check("block_versions_author_ck", sql`${t.authorType} in ('user','agent','ai')`),
  ],
);

/**
 * Comments in a page's margin (Notebook), on a block, a section, a step or a quote. People's comments are delivered to
 * agents in their next call about the task (quoted, attributed, capped: data, never instructions); comment_deliveries
 * records each delivery, which is the "Read by" receipt. Replies point at their parent.
 */
export const pageComments = pgTable(
  "page_comments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    taskId: uuid("task_id").references(() => tasks.id, { onDelete: "cascade" }),
    blockId: uuid("block_id").references(() => pageBlocks.id, { onDelete: "set null" }),
    parentId: uuid("parent_id").references((): AnyPgColumn => pageComments.id, { onDelete: "cascade" }),
    anchor: jsonb("anchor").$type<{ section?: string; step?: number; quote?: string }>().notNull().default(sql`'{}'::jsonb`),
    body: text("body").notNull(),
    authorType: text("author_type").notNull(),
    authorUserId: uuid("author_user_id").references(() => users.id, { onDelete: "set null" }),
    authorAgentKeyId: text("author_agent_key_id").references(() => agentKeys.keyId, { onDelete: "set null" }),
    authorName: text("author_name").notNull(),
    runId: uuid("run_id").references(() => agentRuns.id, { onDelete: "set null" }),
    createdAt: ts("created_at").notNull().defaultNow(),
    editedAt: ts("edited_at"),
    resolvedAt: ts("resolved_at"),
    resolvedBy: uuid("resolved_by").references(() => users.id, { onDelete: "set null" }),
    deletedAt: ts("deleted_at"),
  },
  (t) => [
    index("page_comments_task_idx").on(t.taskId, t.createdAt),
    index("page_comments_project_idx").on(t.projectId, t.createdAt),
    check("page_comments_body_len_ck", sql`char_length(${t.body}) between 1 and 2000`),
    check("page_comments_author_ck", sql`${t.authorType} in ('user','agent','ai')`),
  ],
);

/** A comment given to an agent key (once per key): the "Read by" receipt. `via` is brief, mcp or rest. */
export const commentDeliveries = pgTable(
  "comment_deliveries",
  {
    commentId: uuid("comment_id").notNull().references(() => pageComments.id, { onDelete: "cascade" }),
    agentKeyId: text("agent_key_id").notNull().references(() => agentKeys.keyId, { onDelete: "cascade" }),
    agentName: text("agent_name").notNull(),
    runId: uuid("run_id").references(() => agentRuns.id, { onDelete: "set null" }),
    via: text("via").notNull(),
    deliveredAt: ts("delivered_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.commentId, t.agentKeyId] }), check("comment_deliveries_via_ck", sql`${t.via} in ('brief','mcp','rest')`)],
);

/**
 * Every session brief sent to an agent (Notebook N2): what went in (item refs), its size, and the memory entries it
 * carried (`memory_ids`: "used in N briefs" counts these). Kept 180 days.
 */
export const briefDeliveries = pgTable(
  "brief_deliveries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    taskId: uuid("task_id").references(() => tasks.id, { onDelete: "cascade" }),
    agentKeyId: text("agent_key_id").references(() => agentKeys.keyId, { onDelete: "set null" }),
    runId: uuid("run_id").references(() => agentRuns.id, { onDelete: "set null" }),
    sessionId: text("session_id"),
    client: text("client"),
    budget: integer("budget").notNull(),
    tokens: integer("tokens").notNull(),
    items: jsonb("items").$type<{ kind: string; ref: string }[]>().notNull(),
    leftOut: integer("left_out").notNull().default(0),
    memoryIds: uuid("memory_ids").array().notNull().default(sql`'{}'::uuid[]`),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("brief_deliveries_project_idx").on(t.projectId, t.createdAt),
    index("brief_deliveries_task_idx").on(t.taskId, t.createdAt),
    index("brief_deliveries_memory_idx").using("gin", t.memoryIds),
    index("brief_deliveries_created_idx").on(t.createdAt),
  ],
);

/**
 * What agents report as they work (Notebook): progress lines, files touched with diff stats, failures (the brief's
 * "watch out"), presence ("is writing…"). Posted by the plugin's hooks and jadectl. Presence is kept a day, the rest 30
 * days (the worker deletes older rows).
 */
export const notebookEvents = pgTable(
  "notebook_events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
    taskId: uuid("task_id").references(() => tasks.id, { onDelete: "cascade" }),
    runId: uuid("run_id").references(() => agentRuns.id, { onDelete: "set null" }),
    agentKeyId: text("agent_key_id").references(() => agentKeys.keyId, { onDelete: "set null" }),
    actorName: text("actor_name").notNull(),
    sessionId: text("session_id"),
    client: text("client"),
    kind: text("kind").notNull(),
    body: text("body"),
    data: jsonb("data").$type<Record<string, unknown>>(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("notebook_events_task_idx").on(t.taskId, t.id),
    index("notebook_events_project_idx").on(t.projectId, t.kind, t.createdAt),
    index("notebook_events_created_idx").on(t.createdAt),
    check("notebook_events_kind_ck", sql`${t.kind} in ('progress','files','failure','presence')`),
  ],
);

/**
 * The last cold-start import of a repo into a project (Notebook): what was imported, by whom, and the repo's CLAUDE.md /
 * AGENTS.md line hashes (claudeMdLineHash), so every brief for the project skips what the repo already tells agents.
 */
export const projectImports = pgTable("project_imports", {
  projectId: uuid("project_id")
    .primaryKey()
    .references(() => projects.id, { onDelete: "cascade" }),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  repo: text("repo"),
  claudeMd: text("claude_md").array().notNull().default(sql`'{}'::text[]`),
  counts: jsonb("counts").$type<Record<string, number>>().notNull().default(sql`'{}'::jsonb`),
  importedByType: text("imported_by_type").notNull(),
  importedByName: text("imported_by_name").notNull(),
  importedAt: ts("imported_at").notNull().defaultNow(),
});
