import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import {
  type Actor,
  BlockSection,
  BRIEF_BUDGET_MAX,
  BRIEF_BUDGET_MIN,
  BriefClient,
  clientLabel,
  StepStateEnum,
  IssueType,
  MEMORY_FENCE,
  MEMORY_KIND_ONE,
  MemoryKind,
  minutesText,
  oneLine,
  PROGRESS_MAX,
  QUESTION_MAX,
  ReportedUsage,
  RunMeta,
  Severity,
  Status,
  type Task,
} from "@jade/core";
import { eq } from "drizzle-orm";
import { createHash } from "node:crypto";
import { Hono } from "hono";
import { getCookie } from "hono/cookie";
import { z } from "zod";
import { verifyAgentKey } from "../agents/keys.js";
import { COOKIE } from "../auth/sessions.js";
import type { AppDeps } from "../auth/types.js";
import { agentKeys } from "../db/schema.js";
import { claimTask, completeTask, myTasks, nextTask, releaseTask } from "../ops/agentTasks.js";
import { applyOps } from "../ops/engine.js";
import { assertWritable, billingUrl, paymentRequiredText } from "../billing/gate.js";
import { isSecretRejection, OpsError } from "../ops/errors.js";
import { addNote, checkpointTask, remember, runOps } from "../ops/memoryActions.js";
import { agoText, checkpointLines, listMemory, memoryPack, type MemoryView, projectFor, quotedDescription, resumePacket, sourceText, taskTimeline } from "../ops/memoryQueries.js";
import { getTask, listProjects, listTasks, resolveTaskId } from "../ops/queries.js";
import type { MemoryEntry, TaskNote } from "../ops/serialize.js";
import { answerForAgent, askHuman, flagLoop, gateAgent, reportProgress, runForLoop, taskForGate, touchAgent } from "../ops/runActions.js";
import { leaseMinutes } from "../ops/runs.js";
import { issuePaths } from "../routes/http.js";
import { serverCard } from "./serverCard.js";
import { getBrief } from "../ops/brief.js";
import { createDecision, deliverComments, setPlan, writeNote } from "../ops/notebook.js";

/**
 * The MCP endpoint, POST /mcp. Stateless streamable HTTP: every request gets a fresh server and
 * transport bound to the verified agent actor. Only agent keys are accepted (never a cookie).
 * Every tool goes through the same queries and ops engine as REST, so scoping, scopes and activity match.
 */

const REF = "A task reference like ORB-12 (project key, dash, number; any case).";
const priority = z.number().int().min(0).max(4).describe("0 = none, 1 = low, 2 = medium, 3 = high, 4 = urgent.");
const title = z.string().trim().min(1).max(500).describe("Short, specific title (1-500 characters).");
const label = z.string().trim().min(1).max(50);
const labels = z.array(label).max(20).describe("Up to 20 labels, each 1-50 characters.");
const due = z.iso.date().describe("Due date as YYYY-MM-DD.");

/** A short sentence of text plus the same data as structuredContent. */
const ok = (text: string, data: Record<string, unknown>): CallToolResult => ({ content: [{ type: "text", text }], structuredContent: data });

const conflictCode = (err: OpsError) => {
  const c = (err.details as { code?: unknown } | undefined)?.code;
  return typeof c === "string" ? c : "conflict";
};

/**
 * Tool errors name the code (not_found, forbidden, validation, ...) and never carry a stack or DB detail. `origin`
 * (WEB_ORIGIN) goes into the payment_required words, so the agent can tell its human where the owner chooses a plan.
 */
function fail(err: unknown, origin = ""): CallToolResult {
  if (err instanceof OpsError && err.code === "payment_required") {
    const d = err.details as { kind?: string; limit?: string } | undefined;
    if (d?.kind === "plan_limit") {
      return { isError: true, content: [{ type: "text", text: `${err.message} The workspace's owner can upgrade at ${billingUrl(origin)}.` }], structuredContent: { error: "plan_limit", limit: d.limit } };
    }
    return { isError: true, content: [{ type: "text", text: paymentRequiredText(origin) }], structuredContent: { error: "payment_required", readOnly: true } };
  }
  // A paused run (Task 25): the exact words, so the agent stops and checks back with get_task.
  if (err instanceof OpsError && err.code === "conflict" && conflictCode(err) === "paused") {
    return { isError: true, content: [{ type: "text", text: `paused: ${err.message}` }], structuredContent: { error: "paused", paused: true } };
  }
  let code = "internal_error";
  let message = "Something went wrong on the server.";
  let extra: Record<string, unknown> = {};
  if (err instanceof OpsError) {
    code = err.code;
    message =
      isSecretRejection(err)
        ? `Refused: ${err.message}. Jade never stores keys, tokens or passwords in memory, notes or checkpoints. Remove it (say where the secret lives instead, e.g. "the key is in .env as STRIPE_KEY") and try again.`
        : err.code === "validation"
        ? `Invalid input: ${issuePaths(err.details).filter(Boolean).join(", ") || "check the arguments"}.`
        : err.code === "not_found"
          ? err.message
          : err.code === "forbidden"
            ? "This key is not allowed to do that."
            : err.code === "conflict"
              ? `${conflictCode(err)} (${err.message}).`
              : err.code;
    if (err.code === "validation") extra = { fields: issuePaths(err.details).filter(Boolean), ...(isSecretRejection(err) ? { reason: "looks_like_secret" } : {}) };
    if (err.code === "conflict") extra = { code: conflictCode(err) };
  } else {
    const c = (err as { code?: unknown } | null)?.code;
    console.error(`mcp tool error name=${(err as Error | null)?.name ?? "-"} code=${typeof c === "string" ? c : "-"}`);
  }
  return { isError: true, content: [{ type: "text", text: `${code}: ${message}` }], structuredContent: { error: code, ...extra } };
}


const line = (t: Task) => `${t.ref} [${t.status}] ${t.title}${t.deletedAt ? " (in Trash)" : ""}`;

/**
 * "[gotcha] text (id …, by Sam, a person, from ORB-12)": how memory entries read in tool replies (ids so
 * forget/supersede can name them). The text is one line, so an entry can never forge a section or a reply line.
 */
const memLine = (e: MemoryEntry & { taskRef?: string | null; stale?: boolean }) =>
  `[${MEMORY_KIND_ONE[e.kind].toLowerCase()}] ${oneLine(e.text)} (id ${e.id}, ${sourceText(e)}${e.taskRef ? `, from ${e.taskRef}` : ""}${e.status === "needs_review" ? ", waiting for review" : ""}${e.stale ? ", past its review date: check before relying on it" : ""})`;

/** A checkpoint in one block: who, when, and its fields (each on one line). */
const checkpointText = (cp: TaskNote, now: Date) => [`Last checkpoint, ${agoText(cp.createdAt, now)} by ${oneLine(cp.author.name)}:`, ...checkpointLines(cp)].join("\n");

/**
 * The tools that write (and claim): loop detection counts these, and the billing gate refuses them in a read-only
 * way (on Free, only owners write) before they run. Reads (get_task, resume_task, get_memory, …) are polling and always work.
 */
const LOOP_TOOLS = new Set(["claim_task", "release_task", "create_task", "update_task", "complete_task", "add_note_to_task", "checkpoint", "report_progress", "ask_human", "remember", "supersede", "forget", "decide", "plan", "note"]);

const KIND_HELP =
  "rule (how work must be done here; a person approves it before agents see it), decision (what was chosen and why), gotcha (a trap that cost time), where (paths, URLs, commands), fact (true now, may go stale) or open_question.";

/** The answer to the agent's question (given once), or that it still waits: a block for get_task and resume_task. */
const answerText = (a: Awaited<ReturnType<typeof answerForAgent>>) =>
  !a
    ? null
    : a.status === "answered"
      ? `${oneLine(a.by)} answered your question.\nYour question: ${oneLine(a.question)}\nAnswer (quoted): > ${oneLine(a.answer)}`
      : `Your question is still waiting for an answer: ${oneLine(a.question)}. Keep to other work on this task that doesn't depend on it, or stop and check back later with get_task.`;

function buildServer(deps: AppDeps, actor: Extract<Actor, { type: "agent" }>) {
  const { db } = deps;
  const now = deps.now ?? (() => new Date());
  /**
   * Every tool goes through here (Task 25): the key is marked as seen; a call about a task (ref, or task for
   * remember) renews that claim's lease and is refused with the paused words while a person has paused the run.
   * Loop detection counts only writes and claims (LOOP_TOOLS), only calls that got past the pause, and only while the
   * run is working: polling get_task while paused or waiting for an answer is what Jade tells agents to do. The same
   * counted call with identical arguments 5 times in 10 minutes flags the run as looping. Then the tool runs.
   */
  const gated =
    <A extends Record<string, unknown>>(name: string, fn: (args: A) => Promise<CallToolResult>) =>
    async (args: A): Promise<CallToolResult> => {
      try {
        const t = now();
        // A tool with no arguments is called with the request's context instead: count it as no arguments.
        if (args && typeof args === "object" && "requestId" in args && "signal" in args) args = {} as A;
        const ref = typeof args?.ref === "string" ? args.ref : typeof args?.task === "string" ? args.task : null;
        const task = ref ? await taskForGate(db, actor, ref) : null;
        if (task) await gateAgent(db, actor, task, t);
        else await touchAgent(db, actor, null, t);
        // Billing (Task 27): the same gate the ops engine applies, checked before a write tool does anything.
        if (LOOP_TOOLS.has(name)) await assertWritable(db, actor);
        if (LOOP_TOOLS.has(name)) {
          const run = await runForLoop(db, actor, task?.id ?? null);
          if (run?.state === "working") {
            const n = deps.loops.record(actor.keyId, name, args ?? {});
            if (n >= deps.loops.threshold && !run.loopFlag) await flagLoop(db, actor, run.id, { kind: "repeat_call", reason: `Called ${name} with the same arguments ${n} times in 10 minutes.` }, t);
          }
        }
        return await fn(args);
      } catch (err) {
        return fail(err, deps.env.WEB_ORIGIN);
      }
    };
  const canRead = actor.scopes.includes("tasks:read");
  const canWrite = actor.scopes.includes("tasks:write");
  const server = new McpServer(
    { name: "jade", version: "1.0.0" },
    {
      instructions:
        `Jade is the workspace owner's project and task manager. Use these tools to read and update tasks as you work. Tasks are named by ref, e.g. ORB-12. Call list_projects to see the projects this key can reach; if the project you need is not listed, ask the human to create it or to widen this key (Agents → Edit), and never guess project ids or keys. ${canWrite ? "next_task, claim_task and get_task include" : "next_task and get_task include"} the project's memory (rules, decisions, gotchas, where things are) and the task's last checkpoint: read them before you start, follow the rules, and continue from the checkpoint's "Next" instead of redoing its "Done".${canWrite ? " When asked to work on Jade tasks: next_task, then claim_task before you start (only what you will do now), report_progress with a short line when you start each step, add_note_to_task for anything worth keeping, ask_human when you need a person's decision (the answer comes back on get_task), complete_task when done, or release_task with a note if you stop. If a call answers with paused: stop work on <task> and wait, a person paused you: stop working on that task, make no more changes to it, and call get_task later to check; other tasks are not affected. Call checkpoint (done, next) after each meaningful step and as soon as you sense a limit, compaction or the end of the session, so another agent or tool can resume. Call remember when you learn something a future agent would need (a gotcha, where something is, a decision and why); supersede or forget entries that are wrong instead of adding near-copies. Never write keys, tokens or passwords into notes, checkpoints or memory. Finish or release what you claimed before the session ends." : ""} Every change you make is logged under this key and the workspace owner can undo it.`,
    },
  );
  const readOnly = { readOnlyHint: true, openWorldHint: false };

  if (canRead)
  server.registerTool(
    "list_projects",
    {
      description:
        "List the projects this key can see (key, name, id). Call this first to learn the valid projectKey values for the other tools. If the project you need is not listed, this key can't reach it: ask the human to create the project or to widen this key in Jade (Agents → Edit). Never guess project ids or keys.",
      annotations: { title: "List projects", ...readOnly },
    },
    gated("list_projects", async () => {
      const projects = await listProjects(db, actor);
      return ok(projects.length ? projects.map((p) => `${p.key}: ${p.name}`).join("\n") : "No projects are available to this key.", { projects });
    }),
  );

  if (canRead)
  server.registerTool(
    "list_tasks",
    {
      description:
        "List tasks this key can see, with their refs. By default only open tasks (not done or cancelled) are returned. Filter by projectKey (e.g. ORB) and/or status. Use this to find work before updating it.",
      inputSchema: {
        projectKey: z.string().optional().describe("Project key such as ORB. Omit for all visible projects."),
        status: Status.optional().describe("One of backlog, todo, in_progress, blocked, done, cancelled. Setting it also includes done/cancelled tasks."),
      },
      annotations: { title: "List tasks", ...readOnly },
    },
    gated("list_tasks", async ({ projectKey, status }: { projectKey?: string; status?: Status }) => {
      const tasks = await listTasks(db, actor, { projectKey, status });
      return ok(tasks.length ? tasks.map(line).join("\n") : "No matching tasks.", { tasks });
    }),
  );

  if (canRead)
  server.registerTool(
    "get_task",
    {
      description:
        "Read one task in full (description, steps, labels, due date, status) by ref, with its last checkpoint and the project's memory pack. Read a task before editing it so you do not overwrite its description.",
      inputSchema: {
        ref: z.string().describe(REF),
        memory: z.boolean().optional().describe("Include the checkpoint and the project's memory pack. Default true; false for a quick re-read."),
      },
      annotations: { title: "Get a task", ...readOnly },
    },
    gated("get_task", async ({ ref, memory }: { ref: string; memory?: boolean }) => {
      const task = await getTask(db, actor, ref);
      // The person's answer to this agent's question comes back here, once (Task 25).
      const answer = await answerForAgent(db, actor, task.id, now());
      const ans = answerText(answer);
      const base = `${ans ? `${ans}\n\n` : ""}${line(task)}${task.description.trim() ? `\n\n${quotedDescription(task.description)}` : ""}`;
      if (memory === false) return ok(base, { task, answer });
      const ctx = await taskContext(task);
      return withComments(task.id, [base, ...ctx.text].join("\n\n"), { task, answer, checkpoint: ctx.checkpoint, memory: ctx.memory });
    }),
  );

  if (canRead)
  server.registerTool(
    "my_tasks",
    {
      description:
        "List the open tasks assigned to this key (not done or cancelled), most urgent first. These are tasks the workspace owner gave you or you claimed. Use next_task to get just the one to do next.",
      annotations: { title: "My tasks", ...readOnly },
    },
    gated("my_tasks", async () => {
      const tasks = await myTasks(db, actor);
      return ok(tasks.length ? tasks.map(line).join("\n") : "No open tasks are assigned to this key.", { tasks });
    }),
  );

  if (canRead)
  server.registerTool(
    "next_task",
    {
      description:
        `Get the one task to work on next, in full. Tasks assigned to this key come first: one already in progress, then the rest (never blocked ones), ordered by priority (urgent first), then due date, then list order. With includeUnassigned true and nothing assigned, returns a to-do task nobody is assigned to in this key's projects. Returns no task when there is nothing to do.${canWrite ? " Call claim_task with its ref before you start work on it." : ""}`,
      inputSchema: {
        includeUnassigned: z.boolean().optional().describe("Also offer unassigned to-do tasks when nothing is assigned to this key. Default false."),
      },
      annotations: { title: "Next task", ...readOnly },
    },
    gated("next_task", async ({ includeUnassigned }: { includeUnassigned?: boolean }) => {
      const next = await nextTask(db, actor, { includeUnassigned, now: now() });
      if (!next.task) return ok(includeUnassigned ? "Nothing to do: no tasks are assigned to this key and none are free to take." : "No open tasks are assigned to this key.", { task: null, source: null });
      const t = next.task;
      // A paused run on this task refuses this call too (Task 25).
      if (next.source === "assigned") await gateAgent(db, actor, { id: t.id, ref: t.ref }, now());
      const why = next.source === "assigned" ? (t.status === "in_progress" ? "In progress, yours" : "Assigned to you") : canWrite ? "Unassigned, free to claim" : "Unassigned";
      const head = `${why}: ${line(t)} (priority ${t.priority}${t.due ? `, due ${t.due}` : ""})`;
      // A task someone already worked on comes back as a resume packet (Part C): checkpoint, notes, memory.
      const packet = await resumePacket(db, actor, t.id, now());
      if (packet.checkpoint || packet.handoff) {
        return ok(`${head}\n\n${packet.prompt}`, { task: t, source: next.source, checkpoint: packet.checkpoint, notes: packet.notes, handoff: packet.handoff, memory: packet.memory });
      }
      return ok([`${head}${t.description.trim() ? `\n\n${quotedDescription(t.description)}` : ""}`, packet.memory.text].join("\n\n"), { task: t, source: next.source, checkpoint: null, memory: packet.memory });
    }),
  );

  if (canWrite)
  server.registerTool(
    "claim_task",
    {
      description:
        "Claim a task by ref before you start working on it: it becomes assigned to this key and in progress, so no other agent takes it, and the workspace owner sees you working on it in mission control. Optionally say which client, repo and branch you work in. The reply includes the task's last checkpoint and the project's memory pack. The claim lasts for the workspace's lease (2 hours by default) and every call you make about the task renews it; if you go quiet that long, the task goes back to the queue. Claiming a task you already hold is fine. Fails with conflict \"claimed\" if another agent holds it, \"assigned_to_person\" if a person is assigned (leave it alone), or \"closed\" if it is done or cancelled.",
      inputSchema: { ref: z.string().describe(REF), ...RunMeta.shape },
      annotations: { title: "Claim a task", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    gated("claim_task", async ({ ref, client, repo, branch }: { ref: string; client?: string; repo?: string; branch?: string }) => {
      const { task, groupId, run } = await claimTask(db, actor, ref, { meta: { client, repo, branch }, now: now() });
      const ctx = await taskContext(task);
      const lease = minutesText(await leaseMinutes(db, actor.workspaceId));
      const head = `${groupId ? `Claimed ${line(task)}` : `Already yours: ${line(task)}`}. Your claim lasts ${lease} without a call about this task; each call renews it.`;
      return withComments(task.id, [head, ...ctx.text].join("\n\n"), { task, groupId, runId: run?.id ?? null, checkpoint: ctx.checkpoint, memory: ctx.memory });
    }),
  );

  if (canWrite)
  server.registerTool(
    "release_task",
    {
      description:
        "Hand a task you claimed back without finishing it: it becomes unassigned and to do again. Always give a note saying why (stuck, blocked on the workspace owner, out of scope); it goes on the task's timeline. Call checkpoint first so the next agent can resume. Fails with conflict \"not_claimed\" if this key does not hold the task. When the work is finished use complete_task instead.",
      inputSchema: { ref: z.string().describe(REF), note: z.string().max(4000).optional().describe("Why you are handing it back, and anything the next person should know.") },
      annotations: { title: "Release a task", readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    gated("release_task", async ({ ref, note }: { ref: string; note?: string }) => {
      const { task, groupId } = await releaseTask(db, actor, ref, { note });
      return ok(`Released ${line(task)}`, { task, groupId });
    }),
  );

  if (canWrite)
  server.registerTool(
    "create_task",
    {
      description:
        "Create a task in a project. Use it when you find work that needs doing and is not already tracked (check list_tasks first to avoid duplicates). Returns the new task with its ref. Use kind \"issue\" with issueType/severity for bugs.",
      inputSchema: {
        projectKey: z.string().describe("Project key such as ORB (see list_projects; never guess one)."),
        title,
        description: z.string().optional(),
        priority: priority.optional(),
        due: due.optional(),
        labels: labels.optional(),
        issueType: IssueType.optional().describe("bug, feature or question (for kind issue)."),
        severity: Severity.optional().describe("low, medium, high or critical (for kind issue)."),
        steps: z.string().optional().describe("Steps to reproduce (for issues)."),
        kind: z.enum(["task", "issue"]).optional().describe("task (default) or issue."),
      },
      annotations: { title: "Create a task", readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    gated("create_task", async ({ projectKey, ...fields }: { projectKey: string; title: string; description?: string; priority?: number; due?: string; labels?: string[]; kind?: "task" | "issue"; issueType?: string; severity?: string; steps?: string }) => {
      const key = projectKey.toUpperCase();
      const project = (await listProjects(db, actor)).find((p) => p.key === key);
      if (!project) throw new OpsError("not_found", "project not found");
      const { groupId, results } = await applyOps(db, actor, [{ op: "task.create", projectId: project.id, ...fields } as never]);
      const task = results[0] as Task;
      return ok(`Created ${line(task)}`, { task, groupId });
    }),
  );

  if (canWrite)
  server.registerTool(
    "update_task",
    {
      description:
        "Change fields of an existing task by ref. Send only the fields you want to change. To mark a task finished prefer complete_task; to add a progress note use add_note_to_task (notes go on the task's timeline, never into the description). Setting description replaces it entirely.",
      inputSchema: {
        ref: z.string().describe(REF),
        title: title.optional(),
        description: z.string().nullable().optional().describe("Replaces the whole description. Use add_note_to_task for progress notes."),
        status: Status.optional(),
        priority: priority.optional(),
        due: due.nullable().optional().describe("YYYY-MM-DD, or null to clear."),
        labels: labels.optional().describe("Replaces all labels (up to 20, each 1-50 characters)."),
        kind: z.enum(["task", "issue"]).optional(),
        issueType: IssueType.nullable().optional(),
        severity: Severity.nullable().optional(),
        steps: z.string().nullable().optional().describe("Steps to reproduce (for issues)."),
        estimateMinutes: z.number().int().min(0).nullable().optional(),
      },
      annotations: { title: "Update a task", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    gated("update_task", async ({ ref, ...patch }: { ref: string } & Record<string, unknown>) => {
      const id = await resolveTaskId(db, actor, ref);
      const { groupId, results } = await applyOps(db, actor, [{ op: "task.update", id, patch } as never]);
      const task = results[0] as Task;
      return ok(`Updated ${line(task)}`, { task, groupId });
    }),
  );

  if (canWrite)
  server.registerTool(
    "complete_task",
    {
      description:
        "Mark a task done by ref. Use it when the work is finished and verified. This ends your run on it. Optionally report usage (tokens, cost) if your tool tells you; it is shown to the workspace owner as reported, never estimated.",
      inputSchema: { ref: z.string().describe(REF), usage: ReportedUsage.optional().describe("Optional: inputTokens, outputTokens, costUsd for this task, only if your tool reports them.") },
      annotations: { title: "Complete a task", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    gated("complete_task", async ({ ref, usage }: { ref: string; usage?: ReportedUsage }) => {
      const { task, groupId } = await completeTask(db, actor, ref, { usage });
      return ok(`Completed ${line(task)}`, { task, groupId });
    }),
  );

  if (canWrite)
  server.registerTool(
    "add_note_to_task",
    {
      description:
        "Add a short progress note to a task's timeline, stamped with this key's name and the time. The description is never changed. Use it to record what you did, found or decided. For where you are and what comes next, use checkpoint.",
      inputSchema: { ref: z.string().describe(REF), text: z.string().min(1).max(4000).describe("The note (up to 4000 characters). Never a key, token or password.") },
      annotations: { title: "Add a note to a task", readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    gated("add_note_to_task", async ({ ref, text }: { ref: string; text: string }) => {
      const { note, groupId } = await addNote(db, actor, ref, text);
      const task = await getTask(db, actor, note.taskId);
      return ok(`Added a note to ${line(task)}`, { task, note, groupId });
    }),
  );

  if (canWrite)
  server.registerTool(
    "checkpoint",
    {
      description:
        "Save where you are on a task so any agent or tool can pick it up: what is done, what comes next, and optionally the files touched, blockers and decisions. Call it after each meaningful step, before you stop, and as soon as you sense a limit, compaction or the end of the session. The latest checkpoint is what next_task, claim_task, get_task and resume_task show; older ones stay on the task's timeline. Decisions are also offered to project memory (skipped if a similar entry exists). Only the task's holder can checkpoint it (claim it first), or anyone on a task nobody holds: otherwise it fails with conflict \"claimed\" or \"assigned_to_person\".",
      inputSchema: {
        ref: z.string().describe(REF),
        done: z.string().min(1).max(2000).describe("What is finished, concretely (so the next agent does not redo it)."),
        next: z.string().min(1).max(2000).describe("The very next step, concretely enough to start on without asking."),
        files: z.array(z.string().min(1).max(300)).max(50).optional().describe("Files or paths touched or relevant (up to 50)."),
        blockers: z.string().max(1000).optional().describe("What is in the way, if anything."),
        decisions: z.array(z.string().min(1).max(500)).max(10).optional().describe("Decisions made and why, one per item (up to 10). Each is also saved to project memory as a decision."),
      },
      annotations: { title: "Save a checkpoint", readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    gated("checkpoint", async ({ ref, ...input }: { ref: string; done: string; next: string; files?: string[]; blockers?: string; decisions?: string[] }) => {
      const r = await checkpointTask(db, actor, ref, input);
      const task = await getTask(db, actor, r.note.taskId);
      const lines = [`Checkpoint saved on ${line(task)}.`];
      if (r.previous) lines.push(`It continues from ${oneLine(r.previous.author.name)}'s checkpoint of ${agoText(r.previous.createdAt, now())} (next was: ${oneLine(String((r.previous.data as { next?: string } | null)?.next ?? ""))}).`);
      if (r.remembered.length) lines.push(`Saved to project memory: ${r.remembered.map((e) => `"${oneLine(e.text)}"`).join(", ")}.`);
      if (r.skipped.length) lines.push(`Not saved to memory (a similar entry exists): ${r.skipped.map((x) => `"${oneLine(x.text)}" ≈ "${oneLine(x.similar[0]!.text)}" (id ${x.similar[0]!.id})`).join("; ")}.`);
      return ok(lines.join("\n"), { task, checkpoint: r.note, previous: r.previous, groupId: r.groupId, remembered: r.remembered, skipped: r.skipped });
    }),
  );

  if (canRead)
  server.registerTool(
    "resume_task",
    {
      description:
        "Get everything needed to pick a task up where the last agent or tool stopped, in one block: the task, its latest checkpoint (done, next, files, blockers, decisions), the latest notes and the project's memory pack. Use it when you continue work started elsewhere (another tool, a fresh session, after compaction).",
      inputSchema: { ref: z.string().describe(REF) },
      annotations: { title: "Resume a task", ...readOnly },
    },
    gated("resume_task", async ({ ref }: { ref: string }) => {
      const p = await resumePacket(db, actor, ref, now());
      const answer = await answerForAgent(db, actor, p.task.id, now());
      const ans = answerText(answer);
      return withComments(p.task.id, `${ans ? `${ans}\n\n` : ""}${p.prompt}`, { task: p.task, answer, checkpoint: p.checkpoint, notes: p.notes, handoff: p.handoff, openQuestion: p.openQuestion, memory: p.memory });
    }),
  );

  if (canRead)
  server.registerTool(
    "get_memory",
    {
      description:
        "Read or search a project's memory: rules, decisions, gotchas, where things are (paths, URLs, commands), facts and open questions, written by the people and agents on the project. With a query, the best matches (full text and close spellings); without, every active entry, rules first. Rules waiting for a person's approval are not shown. Each entry has an id for supersede and forget.",
      inputSchema: {
        projectKey: z.string().describe("Project key such as ORB (see list_projects)."),
        query: z.string().max(200).optional().describe("Words to search for, e.g. \"deploy\" or \"login redirect\". Omit to list everything current."),
        kind: MemoryKind.optional().describe("Only this kind: rule, decision, gotcha, where, fact or open_question."),
      },
      annotations: { title: "Read project memory", ...readOnly },
    },
    gated("get_memory", async ({ projectKey, query, kind }: { projectKey: string; query?: string; kind?: MemoryKind }) => {
      const project = await projectFor(db, actor, projectKey);
      // Agents read active entries only: a rule waiting for a person's approval binds nobody yet.
      let entries: MemoryView[] = await listMemory(db, actor, project, { q: query, filter: "active", now: now(), limit: 200 });
      if (kind) entries = entries.filter((e) => e.kind === kind);
      const shown = entries.slice(0, 50);
      const head = query ? `${entries.length} ${entries.length === 1 ? "entry matches" : "entries match"} "${query}" in ${project.key}` : `${entries.length} current ${entries.length === 1 ? "entry" : "entries"} in ${project.key} (${project.name})`;
      const more = entries.length > shown.length ? `\n${entries.length - shown.length} more: narrow the query or the kind.` : "";
      return ok(entries.length ? `${head}. ${MEMORY_FENCE}\n${shown.map(memLine).join("\n")}${more}` : `${head}.`, { project: { id: project.id, key: project.key, name: project.name }, entries: shown, total: entries.length });
    }),
  );

  if (canWrite)
  server.registerTool(
    "remember",
    {
      description:
        `Save one thing a future agent on this project would need, as one short entry (up to 500 characters, one idea). Kind: ${KIND_HELP} Your rules wait for a person to approve them; everything else is live at once, marked as yours, and undoable. If a similar entry already exists nothing is saved and it is returned: supersede it, or skip (or pass allowSimilar). Never save keys, tokens or passwords: they are refused.`,
      inputSchema: {
        projectKey: z.string().describe("Project key such as ORB (see list_projects)."),
        kind: MemoryKind.describe("rule, decision, gotcha, where, fact or open_question."),
        text: z.string().min(1).max(500).describe("One idea, plain text, up to 500 characters. Specific: names, paths, commands."),
        task: z.string().optional().describe("The task ref this came from, e.g. ORB-12 (shown as evidence)."),
        links: z.array(z.string().max(2000)).max(5).optional().describe("Up to 5 http(s) links as evidence: a PR, a commit, a doc."),
        allowSimilar: z.boolean().optional().describe("Save even if a similar entry exists. Default false."),
        paths: z.array(z.string().min(1).max(200)).max(10).optional().describe("Path globs it is about, e.g. apps/api/auth/** (up to 10): session briefs put it first when those files change."),
      },
      annotations: { title: "Remember", readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    gated("remember", async ({ projectKey, kind, text, task, links, allowSimilar, paths }: { projectKey: string; kind: MemoryKind; text: string; task?: string; links?: string[]; allowSimilar?: boolean; paths?: string[] }) => {
      const r = await remember(db, actor, { project: projectKey, kind, text, evidence: { task, urls: links }, allowSimilar, paths });
      if (!r.saved) {
        return ok(`Not saved: a similar entry exists. Supersede it (supersede with its id) if yours is more correct, or skip.\n${r.similar.map(memLine).join("\n")}`, { saved: false, similar: r.similar });
      }
      const note = r.entry.status === "needs_review" ? " Rules wait for a person to approve them, so agents won't see it until then." : "";
      return ok(`Saved ${memLine(r.entry)}.${note}`, { saved: true, entry: r.entry, groupId: r.groupId, similar: r.similar });
    }),
  );

  if (canWrite)
  server.registerTool(
    "supersede",
    {
      description:
        "Replace a memory entry that is wrong or out of date with a corrected one: the old entry is marked superseded (kept for the record) and the new one takes its place. Use it instead of adding a near-copy. Rules can only be changed by people.",
      inputSchema: {
        id: z.uuid().describe("The entry's id (from get_memory or the memory pack's structured content)."),
        text: z.string().min(1).max(500).describe("The corrected entry: one idea, up to 500 characters."),
        kind: MemoryKind.optional().describe("A new kind, if it changes. Default: the old entry's kind."),
        reason: z.string().max(500).optional().describe("Why the old entry was wrong (kept with it)."),
      },
      annotations: { title: "Supersede a memory entry", readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    gated("supersede", async ({ id, text, kind, reason }: { id: string; text: string; kind?: MemoryKind; reason?: string }) => {
      const { groupId, results } = await runOps(db, actor, [{ op: "memory.supersede", id, text, kind, reason }]);
      const entry = results[0] as MemoryEntry;
      return ok(`Superseded. Now: ${memLine(entry)}`, { entry, groupId });
    }),
  );

  if (canWrite)
  server.registerTool(
    "forget",
    {
      description:
        "Archive a memory entry that is wrong or no longer true, with the reason. It leaves the memory pack and is kept for the record; a person can bring it back. If it should be replaced by something correct, use supersede instead. Rules can only be changed by people.",
      inputSchema: {
        id: z.uuid().describe("The entry's id (from get_memory or the memory pack's structured content)."),
        reason: z.string().min(1).max(500).describe("Why it is wrong or no longer true."),
      },
      annotations: { title: "Forget a memory entry", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    gated("forget", async ({ id, reason }: { id: string; reason: string }) => {
      const { groupId, results } = await runOps(db, actor, [{ op: "memory.archive", id, reason }]);
      const entry = results[0] as MemoryEntry;
      return ok(`Archived: ${memLine(entry)}`, { entry, groupId });
    }),
  );

  if (canWrite)
  server.registerTool(
    "report_progress",
    {
      description:
        "Say in one short line what you are doing on a task you claimed, e.g. \"Running the auth tests\" or \"Fixing the redirect in auth/callback.ts\". It shows live to the workspace owner in mission control and on the task's run timeline, and goes into the handoff note if the task is handed to another agent. Call it when you start a new step; it is not a checkpoint (use checkpoint for done and next). You may also say which client, repo and branch you work in.",
      inputSchema: { ref: z.string().describe(REF), note: z.string().min(1).max(PROGRESS_MAX).describe(`One line, up to ${PROGRESS_MAX} characters. Never a key, token or password.`), ...RunMeta.shape },
      annotations: { title: "Report progress", readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    gated("report_progress", async ({ ref, note, client, repo, branch }: { ref: string; note: string; client?: string; repo?: string; branch?: string }) => {
      const run = await reportProgress(db, actor, ref, note, { client, repo, branch }, now());
      return ok(`Progress noted on ${run.task.ref}.`, { runId: run.id, task: run.task, lastNote: run.lastNote });
    }),
  );

  if (canWrite)
  server.registerTool(
    "ask_human",
    {
      description:
        "Ask the workspace owner a question about a task you claimed, when you can't go on without a person's decision. It shows at the top of their mission control with a reply box. Their answer comes back on your next get_task or resume_task for this task (and is saved on the task's timeline). Until then, do other work on the task that doesn't depend on it, or stop and check back later.",
      inputSchema: { ref: z.string().describe(REF), question: z.string().min(1).max(QUESTION_MAX).describe(`One clear question, up to ${QUESTION_MAX} characters, with the options if there are any.`) },
      annotations: { title: "Ask the person", readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    gated("ask_human", async ({ ref, question }: { ref: string; question: string }) => {
      const run = await askHuman(db, actor, ref, question, now());
      return ok(`Asked. Your question on ${run.task.ref} is waiting for a person. Call get_task on ${run.task.ref} later to read the answer.`, { runId: run.id, task: run.task, state: run.state });
    }),
  );

  if (canRead)
  server.registerTool(
    "get_brief",
    {
      description:
        "Get the session brief for a task: what to know before you start, ranked and within a token budget (default 1500): the latest checkpoint, decisions on the task, project rules for the files you are changing, project rules by use, failures from the last 14 days, open questions and people's unread comments. Each item says why it is there; what didn't fit is listed as left out. Call it at the start of a session (the Claude Code plugin does it for you). Pass the files changed on your branch so rules for them come first.",
      inputSchema: {
        ref: z.string().optional().describe(`${REF} Omit with projectKey for a project brief.`),
        projectKey: z.string().optional().describe("Project key such as ORB, for a brief with no task."),
        files: z.array(z.string().min(1).max(300)).max(200).optional().describe("Files changed on your branch (repo-relative paths), up to 200."),
        budget: z.number().int().min(BRIEF_BUDGET_MIN).max(BRIEF_BUDGET_MAX).optional().describe(`Token budget, ${BRIEF_BUDGET_MIN} to ${BRIEF_BUDGET_MAX}. Default 1500.`),
        client: BriefClient.optional().describe("claude-code, codex, cursor or other."),
      },
      annotations: { title: "Get the session brief", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    gated("get_brief", async ({ ref, projectKey, files, budget, client }: { ref?: string; projectKey?: string; files?: string[]; budget?: number; client?: BriefClient }) => {
      if (!ref && !projectKey) throw new OpsError("validation", "give ref or projectKey", [{ path: ["ref"] }]);
      const b = await getBrief(db, actor, { task: ref, project: ref ? undefined : projectKey, files: files ?? [], claudeMd: [], budget, client }, now());
      return ok(b.text, b as unknown as Record<string, unknown>);
    }),
  );

  if (canWrite)
  server.registerTool(
    "decide",
    {
      description:
        "Record a decision on a task's page: what was decided and why (and the plan step it belongs to). Decisions are numbered D1, D2… per task, shown to people with who and when, and given to the next session in its brief, so nobody reopens them. Record a decision when you choose between options, not for every action. A person can make it a project rule.",
      inputSchema: {
        ref: z.string().describe(REF),
        statement: z.string().min(1).max(500).describe("What was decided, in one sentence (up to 500 characters)."),
        why: z.string().max(2000).optional().describe("Why: the reason or the trade-off (up to 2000 characters)."),
        step: z.number().int().min(1).max(500).optional().describe("The plan step it belongs to."),
      },
      annotations: { title: "Record a decision", readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    gated("decide", async ({ ref, statement, why, step }: { ref: string; statement: string; why?: string; step?: number }) => {
      const { target, decision } = await createDecision(db, actor, { task: ref }, { statement: statement.trim(), why, step }, { now: now() });
      return withComments(target.task!.id, `Recorded ${decision.label} on ${target.ref}: ${oneLine(decision.statement)}`, { decision });
    }),
  );

  if (canWrite)
  server.registerTool(
    "plan",
    {
      description:
        "Set or move a task's plan, shown live on its page. Give steps to set the plan (steps already there keep their state), step and state to tick one (done, doing, todo, skipped), or advance to finish the step in progress and start the next. Set the plan when you start a task with more than a couple of steps; advance as you go.",
      inputSchema: {
        ref: z.string().describe(REF),
        steps: z.array(z.string().min(1).max(500)).max(50).optional().describe("The plan, in order (up to 50 steps)."),
        step: z.number().int().min(1).max(500).optional().describe("A step number (1 is the first)."),
        state: StepStateEnum.optional().describe("With step: todo, doing, done or skipped. Default done."),
        advance: z.boolean().optional().describe("Finish the step in progress and start the next."),
      },
      annotations: { title: "Set the plan", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    gated("plan", async ({ ref, steps, step, state, advance }: { ref: string; steps?: string[]; step?: number; state?: "todo" | "doing" | "done" | "skipped"; advance?: boolean }) => {
      if (!steps && step === undefined && !advance) throw new OpsError("validation", "give steps, step or advance", [{ path: ["steps"] }]);
      const { target, plan } = await setPlan(db, actor, ref, { steps, step, state, advance }, { now: now() });
      const mark: Record<string, string> = { done: "x", doing: ">", skipped: "-", todo: " " };
      const lines = plan.map((b, i) => `[${mark[b.body.state ?? "todo"] ?? " "}] ${i + 1}. ${oneLine(b.body.text)}`);
      return withComments(target.task!.id, [`Plan for ${target.ref}:`, ...lines].join("\n"), { plan });
    }),
  );

  if (canWrite)
  server.registerTool(
    "note",
    {
      description:
        "Write on a page: the task's summary (one paragraph; replaces the last one, kept in history), a note, or the handoff; or, with projectKey, a project's overview or architecture note. Use it for what a person or the next agent should read on the page; use decide for decisions and checkpoint for done and next.",
      inputSchema: {
        ref: z.string().optional().describe(`${REF} Omit with projectKey for the project's page.`),
        projectKey: z.string().optional().describe("Project key such as ORB, for the project's page."),
        text: z.string().min(1).max(4000).describe("The text (up to 4000 characters). Never a key, token or password."),
        section: BlockSection.exclude(["plan"]).optional().describe("summary, note (default), handoff, architecture or overview."),
      },
      annotations: { title: "Write a note on the page", readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    gated("note", async ({ ref, projectKey, text, section }: { ref?: string; projectKey?: string; text: string; section?: "summary" | "note" | "architecture" | "overview" | "handoff" }) => {
      if (!ref && !projectKey) throw new OpsError("validation", "give ref or projectKey", [{ path: ["ref"] }]);
      const { target, block } = await writeNote(db, actor, ref ? { task: ref } : { project: projectKey }, text.trim(), section ?? "note", { now: now() });
      const where = target.ref ?? target.project.key;
      const said = `Saved the ${block.section} on ${where}.`;
      return target.task ? withComments(target.task.id, said, { block }) : ok(said, { block });
    }),
  );

  /** A reply plus the people's comments this key hasn't seen on the task: quoted, attributed, given once. */
  async function withComments(taskId: string, text: string, data: Record<string, unknown>): Promise<CallToolResult> {
    const { comments, text: block } = await deliverComments(db, actor, taskId, "mcp", now());
    return comments.length ? ok(`${text}\n\n${block}`, { ...data, comments }) : ok(text, data);
  }

  /** The task's last checkpoint and the project's memory pack, as text blocks and data. */
  async function taskContext(task: Task) {
    const { checkpoint } = await taskTimeline(db, actor, task.id);
    const project = await projectFor(db, actor, task.projectId);
    const memory = await memoryPack(db, actor, project, now());
    const text = [...(checkpoint ? [checkpointText(checkpoint, now())] : []), memory.text];
    return { checkpoint, memory, text };
  }

  return server;
}

/**
 * MCP initialize carries the client's name (clientInfo): the default "client" of this key's runs (Task 25), e.g.
 * "Claude Code". The server is stateless, so it is kept on the key. A bad or missing body is ignored here.
 */
async function rememberClient(deps: AppDeps, keyId: string, req: Request): Promise<void> {
  const body: unknown = await req
    .clone()
    .json()
    .catch(() => null);
  const msgs = Array.isArray(body) ? body : [body];
  const init = msgs.find((m) => m && typeof m === "object" && (m as { method?: unknown }).method === "initialize") as { params?: { clientInfo?: { name?: unknown } } } | undefined;
  const name = init?.params?.clientInfo?.name;
  const label = typeof name === "string" ? clientLabel(name) : null;
  if (label) await deps.db.update(agentKeys).set({ lastClient: label }).where(eq(agentKeys.keyId, keyId));
}

export function mcpRoutes(deps: AppDeps) {
  const app = new Hono();
  // The Server Card (Task 36, SEP-2127): public discovery metadata at <mcp url>/server-card. No key, no rate limit beyond
  // Caddy's; it says only where the server is and that it wants a Bearer agent key.
  const card = JSON.stringify(serverCard(deps.env.WEB_ORIGIN), null, 2);
  const etag = `"${createHash("sha256").update(card).digest("hex").slice(0, 16)}"`;
  const cardHeaders = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET",
    "Access-Control-Allow-Headers": "Content-Type, If-None-Match",
    "Access-Control-Expose-Headers": "ETag",
    "Cache-Control": "public, max-age=3600",
    ETag: etag,
  };
  app.get("/server-card", (c) => {
    if (c.req.header("if-none-match") === etag) return c.body(null, 304, cardHeaders);
    return c.body(card, 200, { ...cardHeaders, "Content-Type": "application/mcp-server-card+json" });
  });
  app.all("/", async (c) => {
    // Agent keys only: a cookie session is refused, which also means CSRF cannot apply here.
    if (getCookie(c, COOKIE)) return c.json({ error: "unauthorized" }, 401);
    const actor = await verifyAgentKey(deps.db, c.req.header("authorization"), { pepper: deps.env.AGENT_KEY_PEPPER, now: deps.now });
    if (!actor) return c.json({ error: "unauthorized" }, 401);
    const wait = deps.agentLimiter.take(`agent:${actor.keyId}`);
    if (wait > 0) {
      c.header("Retry-After", String(wait));
      return c.json({ error: "rate_limited" }, 429);
    }
    if (c.req.method !== "POST") return c.json({ error: "method_not_allowed" }, 405, { Allow: "POST" });
    if (!actor.scopes.includes("tasks:read") && !actor.scopes.includes("tasks:write")) return c.json({ error: "forbidden" }, 403);
    await rememberClient(deps, actor.keyId, c.req.raw);
    const server = buildServer(deps, actor);
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await server.connect(transport);
    try {
      return await transport.handleRequest(c.req.raw);
    } finally {
      void server.close().catch(() => {});
    }
  });
  return app;
}
