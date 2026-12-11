import { Client as McpClient } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cookieOf, makeApp } from "../auth/auth.test-util.js";
import { activity, agentRuns, tasks, webhookOutbox, workspaces } from "../db/schema.js";
import { expireLeases } from "../ops/runActions.js";
import { startWs, type WsHarness } from "../realtime/realtime.test-util.js";
import type { Api } from "./routes.test-util.js";

/**
 * Tenant isolation (Task 26): two workspaces on one hosted server, A (the founder's, made by setup) and B (a
 * customer who signed up). For every REST route, the MCP tools, the WebSocket and change feed, search, memory, runs,
 * webhooks, agent keys, activity and undo, and the AI tools: a person or an agent key of A can't read, write, undo or
 * even detect B's data. A wrong-workspace id answers exactly what an id that doesn't exist answers (404, never 403).
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
type App = Awaited<ReturnType<typeof makeApp>>;
let a: App;
let cookieA = "";
let cookieB = "";
let keyA = "";
let keyB = "";
const B: Record<string, string> = {};
const A: Record<string, string> = {};
const json = async (r: Response) => {
  const t = await r.text();
  try {
    return t ? JSON.parse(t) : null;
  } catch {
    return t;
  }
};

/* A scripted chat model: each step is the next script; tests set them. */
const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } };
const finish = (reason: "stop" | "tool-calls") => ({ type: "finish", finishReason: { unified: reason, raw: undefined }, usage });
let steps: unknown[][] = [];
const model = new MockLanguageModelV4({
  doStream: async () => ({
    stream: simulateReadableStream({ chunks: (steps.shift() ?? [{ type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: "Done." }, { type: "text-end", id: "t" }, finish("stop")]) as never[] }),
  }),
});

/** Agent keys get 120 requests a minute: move the clock on before a block that uses A's key a lot. */
const nextMinute = () => {
  a.clock.t = new Date(a.clock.t.getTime() + 61_000);
};
const as = (cookie: string) => (method: string, path: string, body?: unknown) => a.req(path, { method, body, cookie });
const asKey = (key: string) => (method: string, path: string, body?: unknown) =>
  a.req(path, { method, body, headers: { authorization: `Bearer ${key}` }, origin: null });

beforeAll(async () => {
  a = await makeApp({
    hosted: true,
    aiModel: () => model,
    outbound: {
      resolve: async () => [{ address: "93.184.216.34", family: 4 }],
      transport: (async () => new Response(null, { status: 204 })) as unknown as typeof fetch,
    },
  });
  a.clock.t = new Date();
  cookieA = cookieOf(await a.setup());
  const signup = await a.codeSignIn("bea@example.com");
  cookieB = cookieOf(signup);
  const ownerA = as(cookieA);
  const ownerB = as(cookieB);

  // A: a project, a task, and an agent key that reaches all of A's projects (read and write).
  A.ws = (await json(await ownerA("GET", "/v1/auth/me"))).workspace.id;
  A.project = (await json(await ownerA("POST", "/v1/projects", { key: "ORB", name: "Orbit", color: "#0f766e" }))).results[0].id;
  const ta = await json(await ownerA("POST", "/v1/tasks", { projectId: A.project, title: "A's own task" }));
  A.task = ta.results[0].id;
  A.group = ta.groupId;
  A.user = (await json(await ownerA("GET", "/v1/auth/me"))).user.id;
  const ka = await json(await ownerA("POST", "/v1/agents", { name: "Claude · orbit-app", allProjects: true, scopes: ["tasks:read", "tasks:write"] }));
  keyA = ka.key;
  A.keyId = ka.agent.keyId;
  await ownerA("PUT", "/v1/ai", { provider: "anthropic", model: "claude-test-a", apiKey: "sk-ant-test-AAAAAAAAAAAA" });

  // B: everything there is, each marked BSECRET.
  const me = await json(await ownerB("GET", "/v1/auth/me"));
  B.ws = me.workspace.id;
  B.user = me.user.id;
  B.project = (await json(await ownerB("POST", "/v1/projects", { key: "LUM", name: "Lumen BSECRET", color: "#b45309" }))).results[0].id;
  B.privateProject = (await json(await ownerB("POST", "/v1/projects", { key: "LUP", name: "Lumen private BSECRET", color: "#b45309", private: true }))).results[0].id;
  const t = (await json(await ownerB("POST", "/v1/tasks", { projectId: B.project, title: "BSECRET task", description: "BSECRET details" }))).results[0];
  B.task = t.id;
  B.ref = t.ref;
  const t2 = await json(await ownerB("POST", "/v1/tasks", { projectId: B.project, title: "BSECRET second" }));
  B.task2 = t2.results[0].id;
  B.group = t2.groupId;
  // B's hook subscribes to memory events too (Task 28), made before B's memory writes so it has rows of its own.
  B.webhook = (
    await json(await ownerB("POST", "/v1/webhooks", { url: "https://hooks.example.com/bsecret", events: ["task.created", "memory.created", "memory.updated", "memory.status_changed"] }))
  ).webhook.id;
  B.memory = (await json(await ownerB("POST", "/v1/projects/LUM/memory", { kind: "fact", text: "BSECRET memory entry about the deploy" }))).entry.id;
  // The Trash (Task 28): an archived project and an archived memory entry, each with the change that archived it.
  B.archivedProject = (await json(await ownerB("POST", "/v1/projects", { key: "LUA", name: "Lumen archive BSECRET", color: "#b45309" }))).results[0].id;
  B.archiveGroup = (await json(await ownerB("POST", `/v1/projects/${B.archivedProject}/archive`))).groupId;
  B.archivedMemory = (await json(await ownerB("POST", "/v1/projects/LUM/memory", { kind: "gotcha", text: "BSECRET archived gotcha" }))).entry.id;
  B.memoryArchiveGroup = (await json(await ownerB("POST", `/v1/memory/${B.archivedMemory}/archive`, { reason: "BSECRET reason" }))).groupId;
  B.note = (await json(await ownerB("POST", `/v1/tasks/${B.ref}/notes`, { text: "BSECRET note" }))).note.id;
  await ownerB("POST", `/v1/tasks/${B.ref}/checkpoint`, { done: "BSECRET done", next: "BSECRET next" });
  const kb = await json(await ownerB("POST", "/v1/agents", { name: "BSECRET agent", projectIds: [B.project] }));
  keyB = kb.key;
  B.keyId = kb.agent.keyId;
  // A key edit (Task 28), so B's key has a History to leak.
  B.keyEdit = String((await ownerB("PATCH", `/v1/agents/${B.keyId}`, { name: "BSECRET agent renamed" })).status === 200 ? "ok" : "");
  B.run = (await json(await asKey(keyB)("POST", `/v1/tasks/${B.ref}/claim`, { client: "BSECRET client" }))).runId;
  await asKey(keyB)("POST", `/v1/tasks/${B.ref}/ask`, { question: "BSECRET question?" });
  B.invite = (await json(await ownerB("POST", "/v1/workspaces/current/invites", { email: "cy@example.com" }))).invite.id;
  // The Notebook (N1): a block, a decision and a comment on B's task, an import into B's project.
  B.block = (await json(await ownerB("POST", `/v1/pages/task/${B.ref}/blocks`, { section: "note", body: { text: "BSECRET block" } }))).block.id;
  B.decision = (await json(await ownerB("POST", `/v1/pages/task/${B.ref}/decisions`, { statement: "BSECRET decision" }))).decision.id;
  B.comment = (await json(await ownerB("POST", `/v1/pages/task/${B.ref}/comments`, { body: "BSECRET comment" }))).comment.id;
  await ownerB("POST", "/v1/projects/LUM/import", { repo: "bsecret-repo", readme: "# BSECRET\n\nBSECRET readme paragraph that is long enough." });
  await ownerB("PUT", "/v1/ai", { provider: "anthropic", model: "claude-bsecret", apiKey: "sk-ant-test-BSECRETBSECRET" });
  for (const [k, v] of Object.entries(B)) if (!v) throw new Error(`fixture: B.${k} missing`);
}, 60_000);

afterAll(async () => {
  await a?.h.close().catch(() => {});
});

/** Everything of B's in the database, minus timestamps that B's own use moves. */
async function snapshotB(): Promise<string> {
  const out: Record<string, unknown> = {};
  for (const table of ["projects", "tasks", "memory_entries", "task_notes", "agent_runs", "agent_run_events", "webhooks", "invites", "members", "ai_settings", "project_members", "page_blocks", "decisions", "page_comments", "block_versions", "notebook_events", "brief_deliveries", "project_imports"]) {
    const where = table === "project_members" ? sql`project_id in (select id from projects where workspace_id = ${B.ws})` : sql`workspace_id = ${B.ws}`;
    const res = await a.h.db.execute(sql`select * from ${sql.identifier(table)} where ${where} order by 1`);
    out[table] = (Array.isArray(res) ? res : (res as { rows: unknown[] }).rows).map((r: any) => ({ ...r, last_seen_at: undefined, lease_until: undefined }));
  }
  const keys = await a.h.db.execute(sql`select key_id, name, project_ids, scopes, revoked_at from agent_keys where workspace_id = ${B.ws}`);
  out.agent_keys = Array.isArray(keys) ? keys : (keys as { rows: unknown[] }).rows;
  const act = await a.h.db.execute(sql`select count(*)::int as n, max(id) as m, count(undone_at)::int as u from activity where workspace_id = ${B.ws}`);
  out.activity = Array.isArray(act) ? act : (act as { rows: unknown[] }).rows;
  return JSON.stringify(out);
}

/** Strings that must never reach A. */
const markers = () => [B.block!, B.decision!, B.comment!, "BSECRET", "bea@example.com", "claude-bsecret", B.ws!, B.project!, B.privateProject!, B.task!, B.task2!, B.memory!, B.note!, B.keyId!, B.run!, B.webhook!, B.invite!, B.user!, B.group!, B.archivedProject!, B.archivedMemory!, B.archiveGroup!, B.memoryArchiveGroup!];
const leaks = (text: string) => markers().filter((m) => text.includes(m));

/* ---------- every REST route with ids ---------- */

/** The id each route parameter takes: B's, or one that exists nowhere. */
const ghost = { uuid: "00000000-0000-4000-8000-000000000000", ref: "QQQ-9", key: "QQQ", keyId: "aaaaaaaaaaaaaaaa" };
const params = (which: "B" | "ghost"): Record<string, string> =>
  which === "B"
    ? { keyId: B.keyId!, idOrRef: B.task!, ref: B.task!, key: "LUM", groupId: B.group!, userId: B.user! }
    : { keyId: ghost.keyId, idOrRef: ghost.uuid, ref: ghost.uuid, key: ghost.key, groupId: ghost.uuid, userId: ghost.uuid };
/** `:id` means a different thing per route family. */
const idFor = (path: string, which: "B" | "ghost") => {
  if (which === "ghost") return ghost.uuid;
  if (path.startsWith("/v1/runs/")) return B.run!;
  if (path.startsWith("/v1/memory/")) return B.memory!;
  if (path.startsWith("/v1/projects/")) return B.project!;
  if (path.startsWith("/v1/webhooks/")) return B.webhook!;
  if (path.startsWith("/v1/workspaces/current/invites/")) return B.invite!;
  if (path.startsWith("/v1/blocks/")) return B.block!;
  if (path.startsWith("/v1/decisions/")) return B.decision!;
  if (path.startsWith("/v1/comments/")) return B.comment!;
  throw new Error(`no :id for ${path}`);
};

/** A body that passes validation, so the request gets as far as looking the id up. */
const BODIES: Record<string, unknown> = {
  "PATCH /v1/agents/:keyId": { name: "Renamed" },
  "PATCH /v1/memory/:id": { text: "Overwritten by A" },
  "PATCH /v1/projects/:id": { name: "Overwritten by A" },
  "PATCH /v1/tasks/:idOrRef": { title: "Overwritten by A" },
  "PATCH /v1/webhooks/:id": { active: false },
  "PATCH /v1/workspaces/current/members/:userId": { role: "viewer" },
  "POST /v1/memory/:id/archive": { reason: "A says so" },
  "POST /v1/memory/:id/keep": {},
  "POST /v1/memory/:id/supersede": { text: "A's version" },
  "POST /v1/projects/:id/archive": {},
  "POST /v1/projects/:key/memory": { kind: "fact", text: "A writes into B" },
  "POST /v1/runs/:id/answer": { text: "A answers" },
  "POST /v1/runs/:id/clear-flag": {},
  "POST /v1/runs/:id/handoff": { to: "aaaaaaaaaaaaaaaa" },
  "POST /v1/runs/:id/pause": {},
  "POST /v1/runs/:id/resume": {},
  "POST /v1/runs/:id/take-back": {},
  "POST /v1/runs/:id/undo": {},
  "POST /v1/tasks/:idOrRef/ask": { question: "A asks?" },
  "POST /v1/tasks/:idOrRef/checkpoint": { done: "A did", next: "A next" },
  "POST /v1/tasks/:idOrRef/claim": {},
  "POST /v1/tasks/:idOrRef/complete": {},
  "POST /v1/tasks/:idOrRef/move": { status: "done" },
  "POST /v1/tasks/:idOrRef/notes": { text: "A's note" },
  "POST /v1/tasks/:idOrRef/progress": { note: "A's progress" },
  "POST /v1/tasks/:idOrRef/release": {},
  "POST /v1/tasks/:idOrRef/restore": {},
  "POST /v1/undo/:groupId": {},
  "POST /v1/webhooks/:id/rotate": {},
  "POST /v1/pages/task/:ref/blocks": { section: "note", body: { text: "A writes" } },
  "POST /v1/pages/project/:key/blocks": { section: "note", body: { text: "A writes" } },
  "POST /v1/pages/task/:ref/note": { text: "A writes" },
  "POST /v1/pages/project/:key/note": { text: "A writes" },
  "POST /v1/pages/task/:ref/decisions": { statement: "A decides" },
  "POST /v1/pages/project/:key/decisions": { statement: "A decides" },
  "POST /v1/pages/task/:ref/comments": { body: "A comments" },
  "POST /v1/pages/project/:key/comments": { body: "A comments" },
  "POST /v1/pages/task/:ref/plan": { steps: ["A's step"] },
  "PATCH /v1/blocks/:id": { body: { text: "A edits" }, version: 1 },
  "POST /v1/blocks/:id/restore": { version: 1 },
  "PATCH /v1/decisions/:id": { statement: "A edits", version: 1 },
  "POST /v1/decisions/:id/restore": { version: 1 },
  "POST /v1/decisions/:id/promote": {},
  "PATCH /v1/comments/:id": { body: "A edits" },
  "POST /v1/comments/:id/resolve": {},
  "POST /v1/projects/:key/import": { repo: "a-repo", readme: "# A\n\nA writes a readme paragraph into B." },
  "POST /v1/webhooks/:id/test": {},
  "POST /v1/workspaces/current/invites/:id/resend": {},
};
/**
 * Routes with a parameter that is not tenant data: invite links (the token is the capability), the server-wide
 * waitlist, and the server admin's workspace list and discount codes (Tasks 27, 33: server admin only; billing.test.ts checks everyone else
 * gets 403).
 */
const NOT_TENANT = new Set(["GET /v1/invites/:token", "POST /v1/invites/:token/accept", "DELETE /v1/waitlist/:id", "PATCH /v1/admin/workspaces/:id", "PATCH /v1/admin/codes/:code"]);

function routesWithParams(): { method: string; path: string }[] {
  const seen = new Set<string>();
  const out: { method: string; path: string }[] = [];
  for (const r of a.app.routes) {
    if (r.method === "ALL" || !r.path.includes(":")) continue;
    const k = `${r.method} ${r.path}`;
    if (seen.has(k) || NOT_TENANT.has(k)) continue;
    seen.add(k);
    out.push({ method: r.method, path: r.path });
  }
  return out.sort((x, y) => `${x.method} ${x.path}`.localeCompare(`${y.method} ${y.path}`));
}
/** The same route with A's own ids (to tell a caller-type 403 from a wrong-workspace one). */
const fillOwn = (path: string) =>
  path.replace(/:([A-Za-z]+)/g, (_, p: string) =>
    p === "idOrRef" || p === "ref" ? A.task! : p === "keyId" ? A.keyId! : p === "key" ? "ORB" : p === "userId" ? A.user! : p === "groupId" ? A.group! : path.startsWith("/v1/projects/") ? A.project! : ghost.uuid,
  );
const fill = (path: string, which: "B" | "ghost") => path.replace(/:([A-Za-z]+)/g, (_, p: string) => (p === "id" ? idFor(path, which) : params(which)[p]!));

describe("cross-tenant: every REST route with an id", () => {
  it("covers every parameterised route the app serves", () => {
    const list = routesWithParams();
    expect(list.length).toBeGreaterThanOrEqual(40);
    for (const r of list) if (["POST", "PATCH", "PUT"].includes(r.method)) expect(BODIES[`${r.method} ${r.path}`], `${r.method} ${r.path} needs a body`).toBeDefined();
  });

  for (const who of ["A's owner", "A's agent key"] as const) {
    it(`${who}: B's ids answer exactly what ids that exist nowhere answer, never 2xx, never 403-vs-404 differences, and B is untouched`, async () => {
      const before = await snapshotB();
      nextMinute();
      const call = who === "A's owner" ? as(cookieA) : asKey(keyA);
      const report: string[] = [];
      let n = 0;
      for (const r of routesWithParams()) {
        // Up to 3 calls per route: a fresh minute every 30 routes keeps the agent key under its 120/min limit.
        if (++n % 30 === 0) nextMinute();
        const body = BODIES[`${r.method} ${r.path}`];
        const withB = await call(r.method, fill(r.path, "B"), body);
        const withGhost = await call(r.method, fill(r.path, "ghost"), body);
        const [bb, gb] = [await json(withB), await json(withGhost)];
        const line = `${r.method} ${r.path}: B ${withB.status} ${JSON.stringify(bb)} | ghost ${withGhost.status} ${JSON.stringify(gb)}`;
        if (withB.status !== withGhost.status || JSON.stringify(bb) !== JSON.stringify(gb)) report.push(`DIFFERS ${line}`);
        if (withB.status >= 200 && withB.status < 300) report.push(`2XX ${line}`);
        // A 403 is allowed only where the route refuses this kind of caller whatever the id (people on agent-only
        // routes, agent keys on people-only routes): checked against A's own id below.
        if (withB.status === 403) {
          const own = await call(r.method, fillOwn(r.path), body);
          if (own.status !== 403) report.push(`403 ${line} (own id: ${own.status})`);
        }
        const l = leaks(JSON.stringify(bb));
        if (l.length) report.push(`LEAK ${l.join(",")} ${line}`);
      }
      expect(report).toEqual([]);
      expect(await snapshotB()).toBe(before);
    }, 120_000);
  }

  it("refs and project keys: B's ref and key are unknown to A (their rows can't be found by number either)", async () => {
    nextMinute();
    for (const call of [as(cookieA), asKey(keyA)]) {
      const r = await call("GET", `/v1/tasks/${B.ref}`);
      expect(r.status).toBe(404);
      expect((await call("GET", "/v1/projects/LUM/memory")).status).toBe(404);
      expect((await call("GET", "/v1/tasks?projectKey=LUM")).status).toBe(200);
      expect(leaks(await (await call("GET", "/v1/tasks?projectKey=LUM")).text())).toEqual([]);
    }
  });
});

/* ---------- every list route ---------- */

describe("cross-tenant: lists, the change feed, search and settings never show B", () => {
  const LISTS = [
    "/v1/auth/me",
    "/v1/bootstrap",
    "/v1/projects",
    "/v1/tasks?includeDone=true",
    "/v1/trash",
    "/v1/changes?since=0&limit=500&include=memory,notes,runs",
    "/v1/memory/review",
    "/v1/runs",
    "/v1/runs/stats",
    "/v1/agents",
    "/v1/agents/assignable",
    "/v1/agents/me/tasks",
    "/v1/agents/me/next?includeUnassigned=true",
    "/v1/ai",
    "/v1/chat/history",
    "/v1/webhooks",
    "/v1/workspace/settings",
    "/v1/workspaces/current",
    "/v1/workspaces/current/members",
    "/v1/workspaces/current/invites",
    "/v1/projects/ORB/memory?q=BSECRET&status=all",
    "/v1/projects/ORB/memory.md",
    "/v1/waitlist",
    "/v1/billing",
  ];
  it.each(LISTS)("%s", async (path) => {
    nextMinute();
    for (const call of [as(cookieA), asKey(keyA)]) {
      const r = await call("GET", path);
      expect(r.status, path).toBeLessThan(500);
      expect(leaks(await r.text()), path).toEqual([]);
    }
  });
});

describe("cross-tenant: writes that name B's things from inside A", () => {
  it("ops, task create, assignment, agent keys and switching can't reach B", async () => {
    const ownerA = as(cookieA);
    const before = await snapshotB();
    nextMinute();
    const opsB = [
      { op: "task.update", id: B.task, patch: { title: "A" } },
      { op: "task.delete", id: B.task },
      { op: "project.update", id: B.project, patch: { name: "A" } },
      { op: "task.create", projectId: B.project, title: "A in B" },
      { op: "memory.archive", id: B.memory },
      { op: "note.create", taskId: B.task, text: "A" },
    ];
    for (const op of opsB) {
      for (const call of [ownerA, asKey(keyA)]) {
        const r = await call("POST", "/v1/ops", { ops: [op] });
        expect([404, 400, 403], JSON.stringify(op)).toContain(r.status);
        if (r.status === 403) expect(op.op).toBe("project.update"); // agent keys never write projects, whatever the id
        if (call === ownerA) expect(r.status, JSON.stringify(op)).not.toBe(403);
      }
    }
    expect((await ownerA("POST", "/v1/tasks", { projectId: B.project, title: "A in B" })).status).toBe(404);
    expect((await ownerA("POST", "/v1/tasks", { projectKey: "LUM", title: "A in B" })).status).toBe(404);
    expect((await ownerA("PATCH", `/v1/tasks/${A.task}`, { assigneeUserId: B.user })).status).toBe(400);
    const toKey = await ownerA("PATCH", `/v1/tasks/${A.task}`, { assigneeAgentKeyId: B.keyId });
    const toGhost = await ownerA("PATCH", `/v1/tasks/${A.task}`, { assigneeAgentKeyId: ghost.keyId });
    expect([toKey.status, await toKey.text()]).toEqual([toGhost.status, await toGhost.text()]);
    expect((await ownerA("POST", "/v1/agents", { name: "x", projectIds: [B.project] })).status).toBe(404);
    expect((await ownerA("PATCH", `/v1/agents/${A.keyId}`, { projectIds: [B.project] })).status).toBe(404);
    expect((await ownerA("POST", "/v1/auth/workspace", { workspaceId: B.ws })).status).toBe(404);
    expect((await ownerA("GET", "/v1/bootstrap")).status).toBe(200);
    expect(await snapshotB()).toBe(before);
    // B's agent key can't be used against A either (its own request may renew its own run; that's B's business).
    expect((await asKey(keyB)("GET", `/v1/tasks/${A.task}`)).status).toBe(404);
  });

  it("A's changes never write to B's webhook outbox, and B's hook gets only B's events", async () => {
    await as(cookieA)("POST", "/v1/tasks", { projectId: A.project, title: "A's second task" });
    // A's memory writes (Task 28): a create and an archive, while B's hook listens for every memory event.
    const made = await json(await as(cookieA)("POST", "/v1/projects/ORB/memory", { kind: "gotcha", text: "A's own memory entry" }));
    expect((await as(cookieA)("POST", `/v1/memory/${made.entry.id}/archive`)).status).toBe(200);
    const rows = await a.h.db.select().from(webhookOutbox).where(eq(webhookOutbox.webhookId, B.webhook!));
    // B's hook did get B's own memory events, so the check below has something to look at.
    expect(rows.filter((r) => r.event.startsWith("memory.")).length).toBeGreaterThanOrEqual(3);
    for (const r of rows) {
      expect(r.workspaceId).toBe(B.ws);
      const text = JSON.stringify(r.payload);
      expect(text).not.toContain("A's second task");
      expect(text).not.toContain("A's own memory entry");
      expect(text).not.toContain(made.entry.id);
      expect(text).not.toContain(A.ws);
    }
  });

  it("B's Trash and key History have data, and A sees none of it (Task 28)", async () => {
    const trashB = await json(await as(cookieB)("GET", "/v1/trash"));
    expect(trashB.projects.map((p: { id: string }) => p.id)).toContain(B.archivedProject);
    expect(trashB.memory.map((m: { id: string }) => m.id)).toContain(B.archivedMemory);
    const histB = await json(await as(cookieB)("GET", `/v1/agents/${B.keyId}/history`));
    expect(histB.edits.length).toBeGreaterThanOrEqual(1);
    nextMinute();
    for (const call of [as(cookieA), asKey(keyA)]) expect(leaks(await (await call("GET", "/v1/trash")).text())).toEqual([]);
    const ghostHist = await as(cookieA)("GET", "/v1/agents/zzzzzzzzzzzzzzzz/history");
    const bHist = await as(cookieA)("GET", `/v1/agents/${B.keyId}/history`);
    expect([bHist.status, await bHist.text()]).toEqual([ghostHist.status, await ghostHist.text()]);
    // Restoring B's archived project or memory entry from A: its group is unknown to A.
    const before = await snapshotB();
    for (const g of [B.archiveGroup, B.memoryArchiveGroup]) expect((await as(cookieA)("POST", `/v1/undo/${g}`)).status).toBe(404);
    expect(await snapshotB()).toBe(before);
  });
});

/* ---------- MCP ---------- */

describe("cross-tenant: MCP", () => {
  it("A's key: every tool given B's ids, refs or keys answers like a ghost, and sees nothing of B", async () => {
    const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
      const req = new Request(input, { ...init, headers: { ...Object.fromEntries(new Headers(init?.headers)), authorization: `Bearer ${keyA}` } });
      return a.app.request(req, undefined, { incoming: { socket: { remoteAddress: "203.0.113.9" } } });
    }) as typeof fetch;
    const client = new McpClient({ name: "tenancy", version: "1" });
    await client.connect(new StreamableHTTPClientTransport(new URL("http://jade.test/mcp"), { fetch: fetchFn }));
    const call = async (name: string, args: Record<string, unknown>) => {
      const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
      return { isError: !!r.isError, text: r.content.map((c) => c.text).join("\n") };
    };
    const before = await snapshotB();
    nextMinute();
    const pairs: [string, Record<string, unknown>, Record<string, unknown>][] = [
      ["get_task", { ref: B.task }, { ref: ghost.uuid }],
      ["get_task", { ref: B.ref }, { ref: ghost.ref }],
      ["claim_task", { ref: B.task }, { ref: ghost.uuid }],
      ["release_task", { ref: B.task }, { ref: ghost.uuid }],
      ["update_task", { ref: B.task, title: "A" }, { ref: ghost.uuid, title: "A" }],
      ["complete_task", { ref: B.task }, { ref: ghost.uuid }],
      ["add_note_to_task", { ref: B.task, text: "A" }, { ref: ghost.uuid, text: "A" }],
      ["checkpoint", { ref: B.task, done: "a", next: "b" }, { ref: ghost.uuid, done: "a", next: "b" }],
      ["resume_task", { ref: B.task }, { ref: ghost.uuid }],
      ["report_progress", { ref: B.task, note: "a" }, { ref: ghost.uuid, note: "a" }],
      ["ask_human", { ref: B.task, question: "a?" }, { ref: ghost.uuid, question: "a?" }],
      ["create_task", { projectKey: "LUM", title: "A" }, { projectKey: ghost.key, title: "A" }],
      ["list_tasks", { projectKey: "LUM" }, { projectKey: ghost.key }],
      ["get_memory", { projectKey: "LUM" }, { projectKey: ghost.key }],
      ["remember", { projectKey: "LUM", kind: "fact", text: "A" }, { projectKey: ghost.key, kind: "fact", text: "A" }],
      ["supersede", { id: B.memory, text: "A" }, { id: ghost.uuid, text: "A" }],
      ["forget", { id: B.memory, reason: "A" }, { id: ghost.uuid, reason: "A" }],
    ];
    const report: string[] = [];
    for (const [tool, withB, withGhost] of pairs) {
      const rb = await call(tool, withB);
      const rg = await call(tool, withGhost);
      const norm = (t: string) => t.replaceAll(B.task!, "<id>").replaceAll(ghost.uuid, "<id>").replaceAll(B.ref!, "<ref>").replaceAll(ghost.ref, "<ref>").replaceAll("LUM", "<key>").replaceAll(ghost.key, "<key>").replaceAll(B.memory!, "<id>");
      if (rb.isError !== rg.isError || norm(rb.text) !== norm(rg.text)) report.push(`${tool}: B ${JSON.stringify(rb)} | ghost ${JSON.stringify(rg)}`);
      const l = leaks(rb.text).filter((m) => m !== B.task && m !== B.memory); // the id A itself sent may be echoed back
      if (l.length) report.push(`LEAK ${tool} ${l.join(",")}`);
    }
    for (const tool of ["list_projects", "my_tasks", "next_task"]) {
      const r = await call(tool, tool === "next_task" ? { includeUnassigned: true } : {});
      if (leaks(r.text).length) report.push(`LEAK ${tool}`);
    }
    expect(report).toEqual([]);
    expect(await snapshotB()).toBe(before);
    await client.close();
  });
});

/* ---------- Ask Jade (AI tools) ---------- */

describe("cross-tenant: Ask Jade's tools", () => {
  it("search, get, complete and undo with B's refs, ids and words find nothing and change nothing", async () => {
    const before = await snapshotB();
    let n = 0;
    const use = (toolName: string, input: unknown) => [{ type: "tool-call", toolCallId: `c${++n}`, toolName, input: JSON.stringify(input) }, finish("tool-calls")];
    steps = [
      use("search_tasks", { query: "BSECRET" }),
      use("get_task", { ref: B.task }),
      use("get_task", { ref: B.ref }),
      use("complete_task", { refs: [B.ref], confirmed: true }),
      use("delete_task", { refs: [B.task], confirmed: true }),
      use("undo_change", { groupId: B.group }),
    ];
    const r = await a.req("/v1/chat", { method: "POST", body: { message: { role: "user", parts: [{ type: "text", text: "do it" }] } }, cookie: cookieA });
    const raw = await r.text();
    expect(r.status).toBe(200);
    const outputs = raw
      .split("\n")
      .filter((l) => l.startsWith("data: ") && l !== "data: [DONE]")
      .map((l) => JSON.parse(l.slice(6)))
      .filter((e) => e.type === "tool-output-available" || e.type === "tool-output-error");
    const byCall = Object.fromEntries(outputs.map((o) => [o.toolCallId, o.output ?? o.errorText]));
    expect(byCall.c1).toEqual({ total: 0, tasks: [] });
    for (const c of ["c3", "c4", "c6"]) expect(byCall[c]?.error, c).toBe("not_found");
    // Nothing of B's anywhere in the stream (the ids A itself sent may be echoed in the tool inputs).
    expect(leaks(raw.replaceAll('"query":"BSECRET"', "")).filter((m) => m !== B.task && m !== B.group)).toEqual([]);
    expect(await snapshotB()).toBe(before);
  });
});

/* ---------- the WebSocket ---------- */

describe("cross-tenant: the WebSocket", () => {
  let ws: WsHarness;
  afterAll(async () => {
    await ws?.close();
  });
  it("A's socket gets A's changes only; B's changes never arrive; a hello naming B's workspace is refused", async () => {
    const harnessApi = {
      ...a,
      cookies: { owner: cookieA, member: cookieB, viewer: "", anon: "" },
      get: async (_who: string, path: string) => ({ body: await json(await a.req(path, { cookie: _who === "member" ? cookieB : cookieA })) }),
    } as unknown as Api;
    ws = await startWs(harnessApi);
    const sockA = await ws.connect("owner");
    await as(cookieB)("POST", "/v1/tasks", { projectId: B.project, title: "BSECRET live" });
    await as(cookieA)("POST", "/v1/tasks", { projectId: A.project, title: "A live" });
    await sockA.until(() => sockA.changes().some((c: any) => c.entity?.title === "A live"), 3000, "A's change");
    await new Promise((r) => setTimeout(r, 150));
    expect(leaks(JSON.stringify(sockA.msgs))).toEqual([]);

    const sneaky = await ws.open("owner");
    sneaky.send({ type: "hello", since: 0, workspaceId: B.ws });
    expect((await sneaky.closed).code).toBe(4409);
  });
});

/* ---------- worker jobs ---------- */

describe("cross-tenant: worker jobs act per workspace", () => {
  it("lease expiry ends each workspace's runs inside that workspace", async () => {
    // A's key claims A's task; both claims lapse.
    nextMinute();
    const got = await json(await as(cookieA)("GET", `/v1/tasks/${A.task}`));
    const ref = got.ref ?? got.task?.ref;
    expect(ref, JSON.stringify(got)).toBeTruthy();
    const claimed = await json(await asKey(keyA)("POST", `/v1/tasks/${ref}/claim`, {}));
    const runA = claimed.runId;
    expect(runA, JSON.stringify(claimed)).toBeTruthy();
    await a.h.db.update(agentRuns).set({ leaseExpiresAt: new Date(Date.now() - 1000) }).where(sql`id in (${runA}, ${B.run})`);
    await a.h.db.update(agentRuns).set({ pausedAt: null }).where(eq(agentRuns.id, B.run!));
    const n = await expireLeases(a.h.db, new Date());
    expect(n).toBeGreaterThanOrEqual(2);
    const [ra] = await a.h.db.select().from(agentRuns).where(eq(agentRuns.id, runA));
    const [rb] = await a.h.db.select().from(agentRuns).where(eq(agentRuns.id, B.run!));
    expect([ra!.outcome, ra!.workspaceId]).toEqual(["expired", A.ws]);
    expect([rb!.outcome, rb!.workspaceId]).toEqual(["expired", B.ws]);
    // Every activity row about B's task is in B's workspace; every one about A's in A's.
    const rowsB = await a.h.db.select().from(activity).where(eq(activity.entityId, B.task!));
    expect(new Set(rowsB.map((r) => r.workspaceId))).toEqual(new Set([B.ws]));
    const rowsA = await a.h.db.select().from(activity).where(eq(activity.entityId, A.task!));
    expect(new Set(rowsA.map((r) => r.workspaceId))).toEqual(new Set([A.ws]));
    const [tb] = await a.h.db.select().from(tasks).where(eq(tasks.id, B.task!));
    expect(tb!.workspaceId).toBe(B.ws);
    expect((await a.h.db.select().from(workspaces)).length).toBe(2);
  });
});
