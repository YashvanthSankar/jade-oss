import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { PEPPER } from "../auth/auth.test-util.js";
import { createAgentKey } from "../agents/keys.js";
import { activity } from "../db/schema.js";
import { type Api, makeApi } from "../routes/routes.test-util.js";

// The SDK client talks to the Hono app through a custom fetch that calls app.request (no sockets).

let api: Api;
const apis: Api[] = [];
beforeEach(async () => {
  api = await makeApi();
  apis.push(api);
});
afterAll(async () => {
  for (const a of apis) await a.h.close().catch(() => {});
});

const mk = (projectIds: string[], scopes?: string[], name = "claude-code") =>
  createAgentKey(api.h.db, api.workspaceId, { name, projectIds, scopes: scopes as never }, { pepper: PEPPER, now: () => api.clock.t, createdBy: api.ids.owner });

const rawFetch = (headers: Record<string, string>) => async (input: string | URL | Request, init?: RequestInit) => {
  const req = new Request(input, { ...init, headers: { ...Object.fromEntries(new Headers(init?.headers)), ...headers } });
  return api.app.request(req, undefined, { incoming: { socket: { remoteAddress: "203.0.113.9" } } });
};

async function connect(key: string) {
  const transport = new StreamableHTTPClientTransport(new URL("http://jade.test/mcp"), { fetch: rawFetch({ authorization: `Bearer ${key}` }) as typeof fetch });
  const client = new Client({ name: "test", version: "1" });
  await client.connect(transport);
  return client;
}
type Res = { isError?: boolean; content: { type: string; text: string }[]; structuredContent?: any }; // eslint-disable-line @typescript-eslint/no-explicit-any
const call = async (c: Client, name: string, args: Record<string, unknown> = {}) => (await c.callTool({ name, arguments: args })) as Res;

describe("mcp", () => {
  it("lists all 23 tools and creates a task that shows up in /v1/tasks with an agent activity row", async () => {
    const p = await api.project("UNS");
    const { key, keyId } = await mk([p.id]);
    const c = await connect(key);
    const tools = (await c.listTools()).tools.map((t) => t.name).sort();
    expect(tools).toEqual(["add_note_to_task", "ask_human", "checkpoint", "claim_task", "complete_task", "create_task", "decide", "forget", "get_brief", "get_memory", "get_task", "list_projects", "list_tasks", "my_tasks", "next_task", "note", "plan", "release_task", "remember", "report_progress", "resume_task", "supersede", "update_task"]);
    for (const t of (await c.listTools()).tools) expect(t.description?.length).toBeGreaterThan(30);

    const r = await call(c, "create_task", { projectKey: "uns", title: "Ship Play listing", priority: 2, due: "2026-12-20", labels: ["store"] });
    expect(r.isError).toBeFalsy();
    expect(r.content[0]!.text).toContain("UNS-1");
    expect(r.structuredContent.task).toMatchObject({ ref: "UNS-1", title: "Ship Play listing", priority: 2, due: "2026-12-20", labels: ["store"] });

    const list = await api.get("owner", "/v1/tasks");
    expect(list.body.tasks.map((t: { ref: string }) => t.ref)).toEqual(["UNS-1"]);
    const rows = await api.h.db.select().from(activity).where(eq(activity.entityType, "task"));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorType: "agent", actorId: keyId, action: "create" });

    const projects = await call(c, "list_projects");
    expect(projects.structuredContent.projects.map((x: { key: string }) => x.key)).toEqual(["UNS"]);
    await c.close();
  });

  it("get, update, complete and add_note work by ref and log the agent", async () => {
    const p = await api.project("UNS");
    const t = await api.task(p.id, "Original", { description: "Body" });
    const { key, keyId } = await mk([p.id], undefined, "orbit-bot");
    const c = await connect(key);
    expect((await call(c, "get_task", { ref: "uns-1" })).structuredContent.task.description).toBe("Body");

    const u = await call(c, "update_task", { ref: t.ref, title: "Renamed", status: "in_progress", severity: "high", kind: "issue", issueType: "bug", steps: "1. open", estimateMinutes: 30 });
    expect(u.isError).toBeFalsy();
    expect(u.structuredContent.task).toMatchObject({ title: "Renamed", status: "in_progress", severity: "high", kind: "issue", issueType: "bug", steps: "1. open", estimateMinutes: 30 });

    const n = await call(c, "add_note_to_task", { ref: t.ref, text: "Fixed in abc123" });
    // Notes go on the timeline (Task 24); the description stays the human's text.
    expect(n.structuredContent.task.description).toBe("Body");
    expect(n.structuredContent.note).toMatchObject({ kind: "note", body: "Fixed in abc123", author: { type: "agent", id: keyId, name: "orbit-bot" } });

    const d = await call(c, "complete_task", { ref: t.ref });
    expect(d.structuredContent.task.status).toBe("done");
    expect((await call(c, "list_tasks", {})).structuredContent.tasks).toHaveLength(0);
    expect((await call(c, "list_tasks", { status: "done" })).structuredContent.tasks).toHaveLength(1);

    const rows = await api.h.db.select().from(activity);
    // update + complete on the task, and the note's own row
    const updates = rows.filter((r) => (r.entityType === "task" && r.action !== "create") || r.entityType === "note");
    expect(updates.map((r) => r.entityType).sort()).toEqual(["note", "task", "task"]);
    for (const r of updates) expect(r).toMatchObject({ actorType: "agent", actorId: keyId });
    await c.close();
  });

  it("a note never touches the description, even an empty one", async () => {
    const p = await api.project("UNS");
    const t = await api.task(p.id, "Bare");
    const c = await connect((await mk([p.id])).key);
    const n = await call(c, "add_note_to_task", { ref: t.ref, text: "hi" });
    expect(n.structuredContent.task.description).toBe("");
    expect((await api.get("owner", `/v1/tasks/${t.ref}/notes`)).body.notes.map((x: { body: string }) => x.body)).toEqual(["hi"]);
    await c.close();
  });

  it("a key scoped to project A never sees project B; B refs are not_found", async () => {
    const a = await api.project("AAA");
    const b = await api.project("BBB");
    const tb = await api.task(b.id, "secret");
    await api.task(a.id, "mine");
    const c = await connect((await mk([a.id])).key);
    const all = await call(c, "list_tasks", {});
    expect(all.structuredContent.tasks.map((t: { ref: string }) => t.ref)).toEqual(["AAA-1"]);
    expect((await call(c, "list_tasks", { projectKey: "BBB" })).structuredContent.tasks).toEqual([]);
    expect((await call(c, "list_projects")).structuredContent.projects.map((x: { key: string }) => x.key)).toEqual(["AAA"]);
    for (const [name, args] of [["get_task", { ref: tb.ref }], ["update_task", { ref: tb.ref, title: "x" }], ["complete_task", { ref: tb.ref }], ["add_note_to_task", { ref: tb.ref, text: "x" }], ["create_task", { projectKey: "BBB", title: "x" }]] as const) {
      const r = await call(c, name, args);
      expect(r.isError, name).toBe(true);
      expect(r.structuredContent.error, name).toBe("not_found");
      expect(r.content[0]!.text).not.toContain("forbidden");
    }
    await c.close();
  });

  it("a key for all projects sees a project made after it was connected (Task 17b)", async () => {
    const a = await api.project("AAA");
    await api.task(a.id, "first");
    const { key } = await createAgentKey(api.h.db, api.workspaceId, { name: "all", projectIds: [], allProjects: true }, { pepper: PEPPER, now: () => api.clock.t, createdBy: api.ids.owner });
    const c = await connect(key);
    expect((await call(c, "list_projects")).structuredContent.projects.map((x: { key: string }) => x.key)).toEqual(["INB", "AAA"]);
    // Same session: every MCP request re-checks the key, so the new project is there on the next call.
    const b = await api.project("BBB");
    const tb = await api.task(b.id, "made later");
    expect((await call(c, "list_projects")).structuredContent.projects.map((x: { key: string }) => x.key)).toEqual(["INB", "AAA", "BBB"]);
    expect((await call(c, "get_task", { ref: tb.ref })).isError).toBeFalsy();
    const made = await call(c, "create_task", { projectKey: "BBB", title: "from the agent" });
    expect(made.isError).toBeFalsy();
    expect(made.structuredContent.task.ref).toBe("BBB-2");
    await c.close();
  });

  it("tools/list follows scopes: read-only sees read tools; write-only sees write tools; none is refused", async () => {
    const p = await api.project("UNS");
    const t = await api.task(p.id);
    const ro = await connect((await mk([p.id], ["tasks:read"])).key);
    expect((await ro.listTools()).tools.map((x) => x.name).sort()).toEqual(["get_brief", "get_memory", "get_task", "list_projects", "list_tasks", "my_tasks", "next_task", "resume_task"]);
    expect((await call(ro, "list_tasks")).structuredContent.tasks).toHaveLength(1);
    expect((await call(ro, "create_task", { projectKey: "UNS", title: "no" })).isError).toBe(true);
    expect((await call(ro, "complete_task", { ref: t.ref })).isError).toBe(true);
    expect((await api.get("owner", `/v1/tasks/${t.ref}`)).body.task.status).not.toBe("done");
    await ro.close();
    const wo = await connect((await mk([p.id], ["tasks:write"])).key);
    expect((await wo.listTools()).tools.map((x) => x.name).sort()).toEqual(["add_note_to_task", "ask_human", "checkpoint", "claim_task", "complete_task", "create_task", "decide", "forget", "note", "plan", "release_task", "remember", "report_progress", "supersede", "update_task"]);
    expect((await call(wo, "create_task", { projectKey: "UNS", title: "ok" })).isError).toBeFalsy();
    await wo.close();
    const post = await api.app.request("/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${(await mk([p.id], [])).key}` }, body: "{}" }, { incoming: { socket: { remoteAddress: "203.0.113.9" } } });
    expect(post.status).toBe(403);
  });

  it("describes priority the way core does", async () => {
    const p = await api.project("UNS");
    const c = await connect((await mk([p.id])).key);
    const tools = (await c.listTools()).tools;
    for (const n of ["create_task", "update_task"]) {
      const d = (tools.find((t) => t.name === n)!.inputSchema.properties as any).priority.description as string; // eslint-disable-line @typescript-eslint/no-explicit-any
      expect(d).toContain("0 = none, 1 = low, 2 = medium, 3 = high, 4 = urgent");
    }
    await c.close();
  });

  it("create_task persists issueType, severity and steps", async () => {
    const p = await api.project("UNS");
    const c = await connect((await mk([p.id])).key);
    const r = await call(c, "create_task", { projectKey: "UNS", title: "Crash", kind: "issue", issueType: "bug", severity: "high", steps: "1. open" });
    expect(r.isError).toBeFalsy();
    const got = await api.get("owner", "/v1/tasks/UNS-1");
    expect(got.body.task).toMatchObject({ kind: "issue", issueType: "bug", severity: "high", steps: "1. open" });
    await c.close();
  });

  it("title and label rules match core; errors name tool fields, not op paths", async () => {
    const p = await api.project("UNS");
    const c = await connect((await mk([p.id])).key);
    const made = await call(c, "create_task", { projectKey: "UNS", title: "  padded  ", labels: [" a "] });
    expect(made.structuredContent.task).toMatchObject({ title: "padded" });
    expect(made.structuredContent.task.labels).toEqual(["a"]);
    for (const args of [{ title: "   " }, { title: "x".repeat(501) }, { title: "x", labels: [""] }, { title: "x", labels: ["y".repeat(51)] }, { title: "x", labels: Array.from({ length: 21 }, (_, i) => `l${i}`) }]) {
      const r = await call(c, "create_task", { projectKey: "UNS", ...args }).catch((e: Error) => ({ isError: true, content: [{ type: "text", text: e.message }] }) as Res);
      expect(r.isError).toBe(true);
      expect(JSON.stringify(r)).not.toMatch(/ops\.|ops\[|task\.create/);
    }
    await c.close();
  });

  it("concurrent notes all land", async () => {
    const p = await api.project("UNS");
    const t = await api.task(p.id, "T");
    const c = await connect((await mk([p.id])).key);
    await Promise.all(["n1", "n2", "n3", "n4"].map((x) => call(c, "add_note_to_task", { ref: t.ref, text: x })));
    const notes = (await api.get("owner", `/v1/tasks/${t.ref}/notes`)).body.notes as { body: string }[];
    expect(notes.map((x) => x.body).sort()).toEqual(["n1", "n2", "n3", "n4"]);
    await c.close();
  });

  it("get_task mentions Trash; MCP changes return a groupId and can be undone via /v1/undo", async () => {
    const p = await api.project("UNS");
    const t = await api.task(p.id, "T");
    const c = await connect((await mk([p.id])).key);
    const u = await call(c, "update_task", { ref: t.ref, title: "Changed" });
    expect(u.structuredContent.groupId).toMatch(/^[0-9a-f-]{36}$/);
    const undo = await api.post("owner", `/v1/undo/${u.structuredContent.groupId}`);
    expect(undo.status).toBe(200);
    expect((await api.get("owner", `/v1/tasks/${t.ref}`)).body.task.title).toBe("T");
    await api.del("owner", `/v1/tasks/${t.ref}`);
    expect((await call(c, "get_task", { ref: t.ref })).content[0]!.text).toContain("Trash");
    await c.close();
  });

  it("bad input is a tool error naming fields, with no stack traces", async () => {
    const p = await api.project("UNS");
    const c = await connect((await mk([p.id])).key);
    const r = await call(c, "create_task", { projectKey: "UNS", title: "x", due: "2026-02-31" });
    expect(r.isError).toBe(true);
    const bad = await call(c, "update_task", { ref: "nonsense", title: "x" });
    expect(bad.structuredContent.error).toBe("not_found");
    for (const x of [r, bad]) {
      const s = JSON.stringify(x);
      expect(s).not.toMatch(/\bat \S+ \(|\.ts:\d+|node_modules|stack/i);
    }
    await c.close();
  });

  describe("agents take tasks (Ruling 42)", () => {
    it("next_task → claim_task → add_note_to_task → complete_task: the loop the CLAUDE.md snippet describes", async () => {
      const p = await api.project("UNS");
      const { key, keyId } = await mk([p.id], undefined, "Claude");
      const c = await connect(key);
      expect((await call(c, "next_task")).structuredContent).toEqual({ task: null, source: null });
      expect((await call(c, "my_tasks")).content[0]!.text).toContain("No open tasks");
      // The memory pack comes with the task (Task 24).
      await api.post("owner", `/v1/projects/UNS/memory`, { kind: "rule", text: "Never push to main; open a pull request." });
      const t = await api.task(p.id, "Ship it", { priority: 3, description: "Details" });
      const free = await call(c, "next_task", { includeUnassigned: true });
      expect(free.structuredContent).toMatchObject({ source: "unassigned", task: { ref: t.ref } });
      expect(free.content[0]!.text).toContain("Details");
      expect(free.content[0]!.text).toContain("Never push to main; open a pull request.");
      expect(free.structuredContent.memory.entries.map((e: { text: string }) => e.text)).toEqual(["Never push to main; open a pull request."]);

      const claimed = await call(c, "claim_task", { ref: t.ref.toLowerCase() });
      expect(claimed.isError).toBeFalsy();
      expect(claimed.structuredContent.task).toMatchObject({ assigneeAgentKeyId: keyId, status: "in_progress" });
      expect(claimed.structuredContent.groupId).toMatch(/^[0-9a-f-]{36}$/);
      expect(claimed.content[0]!.text).toContain("Rules:\n- Never push to main");
      const again = await call(c, "claim_task", { ref: t.ref });
      expect(again).toMatchObject({ structuredContent: { groupId: null } });
      expect(again.content[0]!.text).toMatch(/^Already yours/);
      expect((await call(c, "my_tasks")).structuredContent.tasks.map((x: { ref: string }) => x.ref)).toEqual([t.ref]);
      const next = await call(c, "next_task");
      expect(next.structuredContent).toMatchObject({ source: "assigned", task: { ref: t.ref } });
      expect(next.content[0]!.text).toMatch(/^In progress, yours/);

      await call(c, "add_note_to_task", { ref: t.ref, text: "PR https://github.com/x/y/pull/1" });
      const done = await call(c, "complete_task", { ref: t.ref });
      expect(done.structuredContent.task).toMatchObject({ status: "done", assigneeAgentKeyId: keyId });
      expect(done.structuredContent.task.description).toBe("Details");
      expect((await call(c, "my_tasks")).structuredContent.tasks).toEqual([]);
      expect((await call(c, "next_task")).structuredContent).toEqual({ task: null, source: null });

      // Undoing the claim after the task was finished is a conflict (status moved on), not a silent revert.
      const undo = await api.post("owner", `/v1/undo/${claimed.structuredContent.groupId}`);
      expect(undo.status).toBe(409);
      expect(undo.body.conflicts.map((x: { field: string }) => x.field)).toEqual(["status"]);
      expect((await api.get("owner", `/v1/tasks/${t.ref}`)).body.task).toMatchObject({ status: "done", assigneeAgentKeyId: keyId });
      await c.close();
    });

    it("release_task hands a claimed task back with the note", async () => {
      const p = await api.project("UNS");
      const { key } = await mk([p.id], undefined, "Claude");
      const c = await connect(key);
      const t = await api.task(p.id, "Ship it", { description: "Details" });
      await call(c, "claim_task", { ref: t.ref });
      const released = await call(c, "release_task", { ref: t.ref, note: "Blocked on the store review" });
      expect(released.structuredContent.task).toMatchObject({ assigneeAgentKeyId: null, status: "todo" });
      expect(released.structuredContent.task.description).toBe("Details");
      const notes = (await api.get("owner", `/v1/tasks/${t.ref}/notes`)).body.notes;
      expect(notes).toMatchObject([{ body: "Blocked on the store review", author: { name: "Claude" } }]);
      await c.close();
    });

    it("a read-only key is never told to claim", async () => {
      const p = await api.project("UNS");
      const c = await connect((await mk([p.id], ["tasks:read"])).key);
      const desc = (await c.listTools()).tools.find((x) => x.name === "next_task")!.description!;
      expect(desc).not.toMatch(/claim/i);
      expect(c.getInstructions() ?? "").not.toMatch(/claim/i);
      await api.task(p.id, "Free");
      const r = await call(c, "next_task", { includeUnassigned: true });
      expect(r.content[0]!.text).toMatch(/^Unassigned: /);
      expect(r.content[0]!.text).not.toMatch(/claim/i);
      const rw = await connect((await mk([p.id])).key);
      expect((await rw.listTools()).tools.find((x) => x.name === "next_task")!.description).toContain("claim_task");
      await c.close();
      await rw.close();
    });

    it("conflicts come back as tool errors with their codes", async () => {
      const p = await api.project("UNS");
      const a = await connect((await mk([p.id], undefined, "A")).key);
      const b = await connect((await mk([p.id], undefined, "B")).key);
      const t = await api.task(p.id, "Contested");
      const person = await api.task(p.id, "Yours", { assigneeUserId: api.ids.owner });
      expect((await call(a, "claim_task", { ref: t.ref })).isError).toBeFalsy();
      const cases = [
        [b, "claim_task", { ref: t.ref }, "conflict", "claimed"],
        [a, "claim_task", { ref: person.ref }, "conflict", "assigned_to_person"],
        [b, "release_task", { ref: t.ref }, "conflict", "not_claimed"],
        [a, "claim_task", { ref: "UNS-999" }, "not_found", null],
      ] as const;
      for (const [client, tool, args, code, sub] of cases) {
        const r = await call(client, tool, args);
        expect(r.isError, `${tool} ${sub}`).toBe(true);
        expect(r.structuredContent.error).toBe(code);
        if (sub) {
          expect(r.structuredContent.code).toBe(sub);
          expect(r.content[0]!.text).toMatch(new RegExp(`^conflict: ${sub} \\(.+\\)\\.$`));
        }
      }
      await a.close();
      await b.close();
    });
  });

  describe("HTTP auth", () => {
    const init = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };
    const post = (headers: Record<string, string>) =>
      api.app.request("/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers }, body: JSON.stringify(init) }, { incoming: { socket: { remoteAddress: "203.0.113.9" } } });

    it("no key, a bad key, or a cookie session is 401", async () => {
      const p = await api.project("UNS");
      const { key } = await mk([p.id]);
      expect((await post({})).status).toBe(401);
      expect((await post({ authorization: `Bearer ${key.slice(0, -1)}x` })).status).toBe(401);
      expect((await post({ cookie: api.cookies.owner! })).status).toBe(401);
      expect((await post({ cookie: api.cookies.owner!, authorization: `Bearer ${key}` })).status).toBe(401);
      expect((await post({ authorization: `Bearer ${key}` })).status).toBe(200);
    });

    it("GET (no sessions) is 405 and nothing is stored between requests", async () => {
      const p = await api.project("UNS");
      const { key } = await mk([p.id]);
      const r = await api.app.request("/mcp", { method: "GET", headers: { authorization: `Bearer ${key}`, accept: "text/event-stream" } }, { incoming: { socket: { remoteAddress: "203.0.113.9" } } });
      expect(r.status).toBe(405);
    });

    it("limits to 120 requests a minute per key (shared with REST)", async () => {
      const p = await api.project("UNS");
      const { key } = await mk([p.id]);
      api.clock.t = new Date();
      const h = { authorization: `Bearer ${key}` };
      for (let i = 0; i < 119; i++) expect((await post(h)).status).toBe(200);
      const rest = await api.req("/v1/projects", { headers: h, origin: null }); // the 120th, over REST
      expect(rest.status).toBe(200);
      const over = await post(h);
      expect(over.status).toBe(429);
      expect(Number(over.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    });
  });
});

describe("mcp text (Task 17b)", () => {
  it("is generic: no real project refs or 'the founder' in the instructions or any tool text", async () => {
    const p = await api.project("ORB");
    const c = await connect((await mk([p.id])).key);
    const tools = (await c.listTools()).tools;
    const text = [c.getInstructions() ?? "", ...tools.map((t) => JSON.stringify(t))].join("\n");
    expect(text).not.toMatch(/UNS|PRM|founder|Unsung|Prism/i);
    expect(text).toContain("ORB-12");
    expect(c.getInstructions()).toContain("workspace owner");
  });

  it("list_projects and the instructions tell the agent to ask the human when a project is missing, never to guess", async () => {
    const p = await api.project("ORB");
    const c = await connect((await mk([p.id])).key);
    const desc = (await c.listTools()).tools.find((t) => t.name === "list_projects")!.description!;
    for (const t of [desc, c.getInstructions() ?? ""]) {
      expect(t).toMatch(/ask the human to create (it|the project) or to widen this key/);
      expect(t).toContain("Agents → Edit");
      expect(t).toMatch(/never guess project ids/i);
    }
  });
});
