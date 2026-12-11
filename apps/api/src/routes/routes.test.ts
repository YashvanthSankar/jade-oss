import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { activity, sessions, tasks } from "../db/schema.js";
import { type Api, makeApi } from "./routes.test-util.js";
import { buildTag } from "./health.js";

let api: Api;
const apis: Api[] = [];
beforeEach(async () => {
  api = await makeApi();
  apis.push(api);
});
afterAll(async () => {
  for (const a of apis) await a.h.close().catch(() => {});
});

describe("health", () => {
  it("GET /healthz needs no cookie and reports db ok with a version", async () => {
    const r = await api.call("anon", "GET", "/healthz");
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ db: "ok", version: expect.stringMatching(/^\d/) });
  });
  it("names the deployed build only when JADE_BUILD looks like a git sha (Task 28)", () => {
    expect(buildTag({})).toBeNull();
    expect(buildTag({ JADE_BUILD: "3f9c2a1b7d4e" })).toBe("3f9c2a1b7d4e");
    // A dirty deploy shows the sha alone: uncommitted changes aren't announced on a public page.
    expect(buildTag({ JADE_BUILD: "3f9c2a1b7d4e-dirty" })).toBe("3f9c2a1b7d4e");
    for (const bad of ["", "latest", "<script>", "3F9C2A1", "abc", "3f9c2a1b7d4e;rm"]) expect(buildTag({ JADE_BUILD: bad }), bad).toBeNull();
  });
  it("answers 503 {db:down} when the database fails", async () => {
    await api.h.close();
    const r = await api.call("anon", "GET", "/healthz");
    expect(r.status).toBe(503);
    expect(r.body).toEqual({ db: "down" });
  });
});

describe("auth and CSRF", () => {
  it("every data route needs a session", async () => {
    for (const [m, p] of [
      ["GET", "/v1/bootstrap"], ["GET", "/v1/changes"], ["GET", "/v1/projects"], ["GET", "/v1/tasks"],
      ["GET", "/v1/trash"], ["POST", "/v1/ops"], ["POST", "/v1/undo/x"], ["POST", "/v1/tasks"],
    ] as const) {
      expect((await api.call("anon", m, p, m === "POST" ? {} : undefined)).status, `${m} ${p}`).toBe(401);
    }
  });
  it("cookie-authenticated writes without an Origin header are rejected", async () => {
    const r = await api.call("owner", "POST", "/v1/projects", { key: "UNS", name: "U" }, { origin: null });
    expect(r.status).toBe(403);
    expect(r.body).toEqual({ error: "forbidden_origin" });
  });
});

describe("bootstrap", () => {
  it("returns me, workspace, role, visible projects, live tasks and the activity cursor", async () => {
    const p = await api.project("UNS");
    const t = await api.task(p.id, "Live");
    const gone = await api.task(p.id, "Trashed");
    await api.del("owner", `/v1/tasks/${gone.id}`);
    const r = await api.get("owner", "/v1/bootstrap");
    expect(r.status).toBe(200);
    expect(r.body.me).toEqual({ id: api.ids.owner, name: "Robin", email: "robin@example.com" });
    expect(r.body.workspace).toEqual({ id: api.workspaceId, name: expect.any(String) });
    expect(r.body.role).toBe("owner");
    expect(r.body.projects.map((x: { key: string }) => x.key).sort()).toEqual(["INB", "UNS"]);
    expect(r.body.tasks.map((x: { id: string }) => x.id)).toEqual([t.id]);
    expect(r.body.tasks[0].ref).toBe("UNS-1");
    const feed = await api.get("owner", "/v1/changes?since=0&limit=500");
    expect(r.body.lastActivityId).toBe(feed.body.lastActivityId);
    expect(r.body.lastActivityId).toBeGreaterThan(0);
  });
  it("includes done tasks and archived projects (with archivedAt)", async () => {
    const p = await api.project("UNS");
    await api.task(p.id, "Done one", { status: "done" });
    await api.post("owner", `/v1/projects/${p.id}/archive`);
    const r = await api.get("owner", "/v1/bootstrap");
    expect(r.body.tasks).toHaveLength(1);
    expect(r.body.projects.find((x: { key: string }) => x.key === "UNS").archivedAt).toEqual(expect.any(String));
  });
  it("hides private projects from members and reports lastActivityId 0 on an empty feed", async () => {
    const priv = await api.project("SEC", { private: true });
    await api.task(priv.id);
    const r = await api.get("member", "/v1/bootstrap");
    expect(r.body.role).toBe("member");
    expect(r.body.projects.map((x: { key: string }) => x.key)).toEqual(["INB"]);
    expect(r.body.tasks).toEqual([]);
    expect(r.body.lastActivityId).toBe(0);
  });
});

describe("projects", () => {
  it("creates (201), lists, patches and archives", async () => {
    const c = await api.post("owner", "/v1/projects", { key: "UNS", name: "Unsung", color: "#112233" });
    expect(c.status).toBe(201);
    expect(c.body.results[0]).toMatchObject({ key: "UNS", name: "Unsung", color: "#112233", private: false, archivedAt: null });
    expect(c.body.groupId).toEqual(expect.any(String));
    const id = c.body.results[0].id;
    const l = await api.get("owner", "/v1/projects");
    expect(l.body.projects.map((p: { key: string }) => p.key)).toEqual(["INB", "UNS"]);
    const u = await api.patch("owner", `/v1/projects/${id}`, { name: "Unsung 2" });
    expect(u.status).toBe(200);
    expect(u.body.results[0].name).toBe("Unsung 2");
    const a = await api.post("owner", `/v1/projects/${id}/archive`);
    expect(a.status).toBe(200);
    expect(a.body.results[0].archivedAt).toEqual(expect.any(String));
  });
  it("duplicate key is 409 key_taken; a bad body is 400 with paths only", async () => {
    await api.project("UNS");
    const d = await api.post("owner", "/v1/projects", { key: "UNS", name: "Again" });
    expect(d.status).toBe(409);
    expect(d.body).toEqual({ error: "conflict", code: "key_taken" });
    const bad = await api.post("owner", "/v1/projects", { key: "lower case", name: "" });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe("validation");
    expect(bad.body.issues.sort()).toEqual(["key", "name"]);
    expect(JSON.stringify(bad.body)).not.toContain("lower case");
  });
  it("only the owner may flip private (403 for a member)", async () => {
    const p = await api.project("UNS");
    expect((await api.patch("member", `/v1/projects/${p.id}`, { private: true })).status).toBe(403);
    expect((await api.patch("owner", `/v1/projects/${p.id}`, { private: true })).status).toBe(200);
  });
  it("unknown or invisible projects are 404", async () => {
    const priv = await api.project("SEC", { private: true });
    expect((await api.patch("member", `/v1/projects/${priv.id}`, { name: "x" })).status).toBe(404);
    expect((await api.post("member", `/v1/projects/${priv.id}/archive`)).status).toBe(404);
    expect((await api.patch("owner", `/v1/projects/${crypto.randomUUID()}`, { name: "x" })).status).toBe(404);
  });
});

describe("tasks", () => {
  it("creates (201) by projectId or projectKey, with defaults and a ref", async () => {
    const p = await api.project("UNS");
    const c = await api.post("owner", "/v1/tasks", { projectId: p.id, title: "  Ship it " });
    expect(c.status).toBe(201);
    expect(c.body.results[0]).toMatchObject({ ref: "UNS-1", title: "Ship it", status: "todo", priority: 0 });
    const k = await api.post("owner", "/v1/tasks", { projectKey: "uns", title: "Second", due: "2026-12-23" });
    expect(k.status).toBe(201);
    expect(k.body.results[0]).toMatchObject({ ref: "UNS-2", due: "2026-12-23" });
    expect((await api.post("owner", "/v1/tasks", { projectKey: "NOPE", title: "x" })).status).toBe(404);
    const bad = await api.post("owner", "/v1/tasks", { title: "no project" });
    expect(bad.status).toBe(400);
    const bad2 = await api.post("owner", "/v1/tasks", { projectId: p.id, title: "x", due: "tomorrow", priority: 9 });
    expect(bad2.body.issues.sort()).toEqual(["due", "priority"]);
  });

  it("GET /v1/tasks/:idOrRef resolves a uuid and a ref (any case)", async () => {
    const p = await api.project("UNS");
    const t = await api.task(p.id, "Find me");
    for (const key of [t.id, "UNS-1", "uns-1"]) {
      const r = await api.get("owner", `/v1/tasks/${key}`);
      expect(r.status, key).toBe(200);
      expect(r.body.task).toMatchObject({ id: t.id, ref: "UNS-1", title: "Find me" });
    }
    expect((await api.get("owner", "/v1/tasks/UNS-99")).status).toBe(404);
    expect((await api.get("owner", "/v1/tasks/garbage")).status).toBe(404);
    expect((await api.get("owner", `/v1/tasks/${crypto.randomUUID()}`)).status).toBe(404);
  });

  it("lists visible tasks, hides done/cancelled unless includeDone, filters by projectKey and status", async () => {
    const a = await api.project("AAA");
    const b = await api.project("BBB");
    await api.task(a.id, "a-todo");
    await api.task(a.id, "a-done", { status: "done" });
    await api.task(a.id, "a-cancel", { status: "cancelled" });
    await api.task(b.id, "b-prog", { status: "in_progress" });
    const titles = (r: { body: { tasks: { title: string }[] } }) => r.body.tasks.map((t) => t.title).sort();
    expect(titles(await api.get("owner", "/v1/tasks"))).toEqual(["a-todo", "b-prog"]);
    expect(titles(await api.get("owner", "/v1/tasks?includeDone=true"))).toEqual(["a-cancel", "a-done", "a-todo", "b-prog"]);
    expect(titles(await api.get("owner", "/v1/tasks?projectKey=aaa"))).toEqual(["a-todo"]);
    expect(titles(await api.get("owner", "/v1/tasks?status=done"))).toEqual(["a-done"]);
    expect((await api.get("owner", "/v1/tasks?status=bogus")).status).toBe(400);
  });

  it("PATCH edits fields (by id or ref); an unknown field is ignored, an invalid one is 400", async () => {
    const p = await api.project("UNS");
    const t = await api.task(p.id);
    const r = await api.patch("owner", "/v1/tasks/UNS-1", { title: "New", priority: 3, labels: ["x"], status: "blocked" });
    expect(r.status).toBe(200);
    expect(r.body.results[0]).toMatchObject({ id: t.id, title: "New", priority: 3, labels: ["x"], status: "blocked" });
    expect((await api.patch("owner", `/v1/tasks/${t.id}`, { title: "" })).status).toBe(400);
  });

  it("move changes status, sortOrder and project (new number there)", async () => {
    const a = await api.project("AAA");
    const b = await api.project("BBB");
    const t = await api.task(a.id);
    const m = await api.post("owner", `/v1/tasks/${t.id}/move`, { status: "in_progress", sortOrder: 5 });
    expect(m.body.results[0]).toMatchObject({ status: "in_progress", sortOrder: 5, ref: "AAA-1" });
    const x = await api.post("owner", `/v1/tasks/${t.id}/move`, { projectId: b.id });
    expect(x.status).toBe(200);
    expect(x.body.results[0]).toMatchObject({ projectId: b.id, ref: "BBB-1" });
    expect((await api.get("owner", "/v1/tasks/BBB-1")).status).toBe(200);
  });

  it("DELETE sends to Trash; restore brings it back; both are idempotent-safe", async () => {
    const p = await api.project("UNS");
    const t = await api.task(p.id);
    const d = await api.del("owner", `/v1/tasks/${t.id}`);
    expect(d.status).toBe(200);
    expect(d.body.results[0].deletedAt).toEqual(expect.any(String));
    expect((await api.get("owner", "/v1/tasks")).body.tasks).toEqual([]);
    const row = await api.h.db.select().from(tasks).where(eq(tasks.id, t.id));
    expect(row).toHaveLength(1);
    const r = await api.post("owner", `/v1/tasks/${t.id}/restore`);
    expect(r.status).toBe(200);
    expect(r.body.results[0].deletedAt).toBeNull();
    expect((await api.get("owner", "/v1/tasks")).body.tasks).toHaveLength(1);
  });

  it("Ruling 17 over HTTP: in_trash, archived, cycles", async () => {
    const p = await api.project("UNS");
    const q = await api.project("OLD");
    const t = await api.task(p.id);
    const u = await api.task(p.id, "child", { parentId: t.id });
    expect((await api.patch("owner", `/v1/tasks/${t.id}`, { parentId: u.id })).status).toBe(400);
    await api.post("owner", `/v1/projects/${q.id}/archive`);
    const arch = await api.post("owner", "/v1/tasks", { projectId: q.id, title: "x" });
    expect(arch.status).toBe(409);
    expect(arch.body).toEqual({ error: "conflict", code: "archived" });
    expect((await api.post("owner", `/v1/tasks/${t.id}/move`, { projectId: q.id })).body.code).toBe("archived");
    await api.del("owner", `/v1/tasks/${t.id}`);
    const tr = await api.patch("owner", `/v1/tasks/${t.id}`, { title: "no" });
    expect(tr.status).toBe(409);
    expect(tr.body).toEqual({ error: "conflict", code: "in_trash" });
    expect((await api.post("owner", `/v1/tasks/${t.id}/move`, { status: "done" })).body.code).toBe("in_trash");
  });
});

describe("task activity", () => {
  it("lists a task's changes newest first with who made them, and 404s for invisible tasks", async () => {
    const p = await api.project("UNS");
    const t = await api.task(p.id, "Old", { due: "2026-12-10" });
    await api.patch("owner", `/v1/tasks/${t.id}`, { title: "New", due: "2026-12-11" });
    await api.patch("member", `/v1/tasks/${t.ref}`, { status: "done" });
    const r = await api.get("owner", `/v1/tasks/${t.ref}/activity?limit=10`);
    expect(r.status).toBe(200);
    const lines = r.body.activity as { action: string; fields: string[]; actor: { type: string; name: string }; before: Record<string, unknown> | null; after: Record<string, unknown> | null }[];
    expect(lines.map((l) => l.action)).toEqual(["update", "update", "create"]);
    expect(lines[0]).toMatchObject({ fields: ["status"], actor: { type: "user", name: "member" }, after: { status: "done" } });
    expect(lines[1]!.fields.sort()).toEqual(["due", "title"]);
    expect(lines[1]).toMatchObject({ actor: { name: "Robin" }, before: { title: "Old", due: "2026-12-10" } });
    expect(lines[2]).toMatchObject({ fields: [], before: null, after: null });
    expect((await api.get("owner", `/v1/tasks/${t.id}/activity?limit=1`)).body.activity).toHaveLength(1);
    expect((await api.get("owner", `/v1/tasks/${t.id}/activity?limit=0`)).status).toBe(400);
    const priv = await api.project("SEC", { private: true });
    const hidden = await api.task(priv.id, "Secret");
    expect((await api.get("member", `/v1/tasks/${hidden.id}/activity`)).status).toBe(404);
  });
});

describe("access", () => {
  it("a viewer can read but every write is 403", async () => {
    const p = await api.project("UNS");
    const t = await api.task(p.id);
    expect((await api.get("viewer", "/v1/bootstrap")).status).toBe(200);
    expect((await api.get("viewer", "/v1/tasks")).body.tasks).toHaveLength(1);
    expect((await api.get("viewer", `/v1/tasks/${t.ref}`)).status).toBe(200);
    expect((await api.get("viewer", "/v1/trash")).status).toBe(200);
    const writes: [string, string, unknown][] = [
      ["POST", "/v1/projects", { key: "NEW", name: "n" }],
      ["PATCH", `/v1/projects/${p.id}`, { name: "x" }],
      ["POST", `/v1/projects/${p.id}/archive`, {}],
      ["POST", "/v1/tasks", { projectId: p.id, title: "x" }],
      ["PATCH", `/v1/tasks/${t.id}`, { title: "x" }],
      ["POST", `/v1/tasks/${t.id}/move`, { status: "done" }],
      ["DELETE", `/v1/tasks/${t.id}`, undefined],
      ["POST", `/v1/tasks/${t.id}/restore`, {}],
      ["POST", "/v1/ops", { ops: [{ op: "task.delete", id: t.id }] }],
      ["POST", `/v1/undo/${t.groupId}`, {}],
    ];
    for (const [m, path, body] of writes) expect((await api.call("viewer", m, path, body)).status, `${m} ${path}`).toBe(403);
  });

  it("a member gets 404 (never 403) for a private project's task, on every route", async () => {
    const priv = await api.project("SEC", { private: true });
    const t = await api.task(priv.id, "secret");
    expect((await api.get("member", `/v1/tasks/${t.id}`)).status).toBe(404);
    expect((await api.get("member", "/v1/tasks/SEC-1")).status).toBe(404);
    expect((await api.patch("member", `/v1/tasks/${t.id}`, { title: "x" })).status).toBe(404);
    expect((await api.post("member", `/v1/tasks/${t.id}/move`, { status: "done" })).status).toBe(404);
    expect((await api.del("member", `/v1/tasks/${t.id}`)).status).toBe(404);
    expect((await api.post("member", `/v1/tasks/${t.id}/restore`)).status).toBe(404);
    expect((await api.post("member", "/v1/tasks", { projectId: priv.id, title: "x" })).status).toBe(404);
    expect((await api.post("member", `/v1/undo/${t.groupId}`)).status).toBe(404);
    expect((await api.get("member", "/v1/tasks")).body.tasks).toEqual([]);
    expect((await api.get("member", "/v1/projects")).body.projects.map((p: { key: string }) => p.key)).toEqual(["INB"]);
    await api.addProjectMember(priv.id, "member");
    expect((await api.get("member", "/v1/tasks/SEC-1")).status).toBe(200);
  });
});

describe("ops (batch)", () => {
  it("applies several ops as one group", async () => {
    const p = await api.project("UNS");
    const r = await api.post("owner", "/v1/ops", {
      ops: [
        { op: "task.create", projectId: p.id, title: "one" },
        { op: "task.create", projectId: p.id, title: "two" },
      ],
    });
    expect(r.status).toBe(200);
    expect(r.body.results.map((x: { ref: string }) => x.ref)).toEqual(["UNS-1", "UNS-2"]);
    const feed = await api.get("owner", "/v1/changes?since=0");
    expect(feed.body.changes.filter((c: { groupId: string }) => c.groupId === r.body.groupId)).toHaveLength(2);
  });
  it("is all or nothing, caps at 200 and validates", async () => {
    const p = await api.project("UNS");
    const r = await api.post("owner", "/v1/ops", {
      ops: [{ op: "task.create", projectId: p.id, title: "ok" }, { op: "task.delete", id: crypto.randomUUID() }],
    });
    expect(r.status).toBe(404);
    expect((await api.get("owner", "/v1/tasks")).body.tasks).toEqual([]);
    const many = Array.from({ length: 201 }, () => ({ op: "task.create", projectId: p.id, title: "x" }));
    expect((await api.post("owner", "/v1/ops", { ops: many })).status).toBe(400);
    expect((await api.post("owner", "/v1/ops", { ops: [] })).status).toBe(400);
    const bad = await api.post("owner", "/v1/ops", { ops: [{ op: "task.create", projectId: p.id, title: "" }] });
    expect(bad.status).toBe(400);
    expect(bad.body.issues).toEqual(["ops.0.title"]);
  });
});

describe("changes", () => {
  it("returns only newer rows, ascending, with current entity state and paging", async () => {
    const p = await api.project("UNS");
    const t = await api.task(p.id, "v1");
    await api.patch("owner", `/v1/tasks/${t.id}`, { title: "v2" });
    await api.patch("owner", `/v1/tasks/${t.id}`, { title: "v3" });
    const all = await api.get("owner", "/v1/changes?since=0&limit=500");
    const ids = all.body.changes.map((c: { activityId: number }) => c.activityId);
    expect(ids).toEqual([...ids].sort((a: number, b: number) => a - b));
    expect(all.body.hasMore).toBe(false);
    expect(all.body.lastActivityId).toBe(ids.at(-1));
    const taskRows = all.body.changes.filter((c: { entityType: string }) => c.entityType === "task");
    expect(taskRows).toHaveLength(3);
    for (const c of taskRows) expect(c.entity).toMatchObject({ id: t.id, title: "v3", ref: "UNS-1" });
    expect(taskRows[0]).toMatchObject({ action: "create", actor: { type: "user", id: api.ids.owner }, undoOf: null });

    const p1 = await api.get("owner", `/v1/changes?since=${ids[0]}&limit=2`);
    expect(p1.body.changes.map((c: { activityId: number }) => c.activityId)).toEqual(ids.slice(1, 3));
    expect(p1.body.hasMore).toBe(true);
    expect(p1.body.lastActivityId).toBe(ids[2]);
    const p2 = await api.get("owner", `/v1/changes?since=${p1.body.lastActivityId}&limit=2`);
    expect(p2.body.changes.map((c: { activityId: number }) => c.activityId)).toEqual(ids.slice(3));
    expect(p2.body.hasMore).toBe(false);
    const none = await api.get("owner", `/v1/changes?since=${ids.at(-1)}`);
    expect(none.body).toEqual({ changes: [], lastActivityId: ids.at(-1), hasMore: false });
  });
  it("defaults limit to 200, rejects limits above 500 and bad numbers", async () => {
    expect((await api.get("owner", "/v1/changes")).status).toBe(200);
    expect((await api.get("owner", "/v1/changes?limit=501")).status).toBe(400);
    expect((await api.get("owner", "/v1/changes?since=-1")).status).toBe(400);
    expect((await api.get("owner", "/v1/changes?since=abc")).status).toBe(400);
  });
  it("tombstones a task that moved out of the member's view, with no entity data", async () => {
    const open = await api.project("OPEN");
    const priv = await api.project("SEC", { private: true });
    const t = await api.task(open.id);
    const since = (await api.get("member", "/v1/changes?since=0")).body.lastActivityId;
    await api.post("owner", `/v1/tasks/${t.id}/move`, { projectId: priv.id });
    const feed = await api.get("member", `/v1/changes?since=${since}`);
    expect(feed.body.changes).toHaveLength(1);
    expect(feed.body.changes[0]).toMatchObject({ entityType: "task", entityId: t.id, entity: null, gone: true });
    expect(JSON.stringify(feed.body)).not.toContain("SEC");
    const own = await api.get("owner", `/v1/changes?since=${since}`);
    expect(own.body.changes[0].entity).toMatchObject({ ref: "SEC-1" });
    expect(own.body.changes[0].gone).toBeUndefined();
  });
});

describe("project visibility flips in the feed", () => {
  it("public -> private tombstones the project for a member; private -> public sends resync + entity", async () => {
    const p = await api.project("FLP");
    const since = (await api.get("member", "/v1/changes?since=0")).body.lastActivityId;
    await api.patch("owner", `/v1/projects/${p.id}`, { private: true });
    const hide = await api.get("member", `/v1/changes?since=${since}`);
    expect(hide.body.changes).toHaveLength(1);
    expect(hide.body.changes[0]).toMatchObject({ entityType: "project", entityId: p.id, entity: null, gone: true });
    expect(JSON.stringify(hide.body)).not.toContain("FLP");
    const cur = hide.body.lastActivityId;
    await api.patch("owner", `/v1/projects/${p.id}`, { private: false });
    const show = await api.get("member", `/v1/changes?since=${cur}`);
    expect(show.body.changes).toHaveLength(1);
    expect(show.body.changes[0]).toMatchObject({ entityType: "project", entityId: p.id, resync: true, entity: { key: "FLP", private: false } });
    expect(show.body.changes[0].gone).toBeUndefined();
    // the owner never needs either
    const own = await api.get("owner", `/v1/changes?since=${since}`);
    for (const c of own.body.changes) {
      expect(c.gone).toBeUndefined();
      expect(c.resync).toBeUndefined();
    }
  });
  it("a project member does not get a resync (they could always see it)", async () => {
    const p = await api.project("FLP", { private: true });
    await api.addProjectMember(p.id, "member");
    const since = (await api.get("member", "/v1/changes?since=0")).body.lastActivityId;
    await api.patch("owner", `/v1/projects/${p.id}`, { private: false });
    const r = await api.get("member", `/v1/changes?since=${since}`);
    expect(r.body.changes[0].resync).toBeUndefined();
  });
  it("an agent never sees a flip for a project outside its projectIds", async () => {
    const { actorFor } = await import("./routes.test-util.js");
    const p = await api.project("FLP");
    const other = await api.project("OTH");
    const agent = actorFor(api, [other.id]);
    await api.patch("owner", `/v1/projects/${p.id}`, { private: true });
    await api.patch("owner", `/v1/projects/${p.id}`, { private: false });
    const { activitySince } = await import("../ops/changes.js");
    const feed = await activitySince(api.h.db, agent, 0, 100);
    expect(feed.filter((c) => c.entityId === p.id)).toEqual([]);
  });
});

describe("entity fetch honours current visibility", () => {
  it("a task moved into a hidden project between the feed query and the entity fetch comes back gone", async () => {
    const { activitySince, loadChangeEntities } = await import("../ops/changes.js");
    const open = await api.project("OPEN");
    const priv = await api.project("SEC", { private: true });
    const t = await api.task(open.id);
    const member = { type: "user" as const, userId: api.ids.member!, workspaceId: api.workspaceId, role: "member" as const };
    const rows = await activitySince(api.h.db, member, 0, 100);
    await api.post("owner", `/v1/tasks/${t.id}/move`, { projectId: priv.id });
    const ents = await loadChangeEntities(api.h.db, member, rows);
    const taskRow = rows.find((r) => r.entityType === "task")!;
    expect(ents.tasks.has(taskRow.entityId)).toBe(false);
  });
});

describe("ref resolution", () => {
  it("a huge ref number is 404, not a 500", async () => {
    await api.project("UNS");
    expect((await api.get("owner", "/v1/tasks/UNS-99999999999")).status).toBe(404);
    expect((await api.get("owner", "/v1/tasks/UNS-999999999")).status).toBe(404);
  });
});

describe("undo and trash", () => {
  it("undo via the route reverses a group; undoing twice is 409 already_undone", async () => {
    const p = await api.project("UNS");
    const t = await api.task(p.id, "Old");
    const u = await api.patch("owner", `/v1/tasks/${t.id}`, { title: "New" });
    const r = await api.post("owner", `/v1/undo/${u.body.groupId}`);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ ok: true, groupId: expect.any(String) });
    expect((await api.get("owner", `/v1/tasks/${t.id}`)).body.task.title).toBe("Old");
    const again = await api.post("owner", `/v1/undo/${u.body.groupId}`);
    expect(again.status).toBe(409);
    expect(again.body).toEqual({ error: "already_undone" });
    expect((await api.post("owner", `/v1/undo/${crypto.randomUUID()}`)).status).toBe(404);
    expect((await api.post("owner", "/v1/undo/not-a-uuid")).status).toBe(404);
  });
  it("answers 409 with conflicts when a field changed since, and force overrides", async () => {
    const p = await api.project("UNS");
    const t = await api.task(p.id, "Old");
    const first = await api.patch("owner", `/v1/tasks/${t.id}`, { title: "Mine" });
    await api.patch("member", `/v1/tasks/${t.id}`, { title: "Theirs" });
    const r = await api.post("owner", `/v1/undo/${first.body.groupId}`);
    expect(r.status).toBe(409);
    expect(r.body.ok).toBe(false);
    expect(r.body.conflicts).toEqual([{ entityId: t.id, field: "title", current: "Theirs", expected: "Mine" }]);
    expect((await api.get("owner", `/v1/tasks/${t.id}`)).body.task.title).toBe("Theirs");
    const f = await api.post("owner", `/v1/undo/${first.body.groupId}`, { force: true });
    expect(f.status).toBe(200);
    expect((await api.get("owner", `/v1/tasks/${t.id}`)).body.task.title).toBe("Old");
  });
  it("lists deleted tasks newest first, only the last 30 days, only visible ones", async () => {
    const p = await api.project("UNS");
    const priv = await api.project("SEC", { private: true });
    const a = await api.task(p.id, "first");
    const b = await api.task(p.id, "second");
    const s = await api.task(priv.id, "secret");
    await api.task(p.id, "alive");
    await api.del("owner", `/v1/tasks/${a.id}`);
    await new Promise((r) => setTimeout(r, 5));
    await api.del("owner", `/v1/tasks/${b.id}`);
    await api.del("owner", `/v1/tasks/${s.id}`);
    const r = await api.get("member", "/v1/trash");
    expect(r.body.tasks.map((t: { title: string }) => t.title)).toEqual(["second", "first"]);
    expect((await api.get("owner", "/v1/trash")).body.tasks).toHaveLength(3);
    await api.h.db.update(sessions).set({ expiresAt: new Date(Date.now() + 90 * 24 * 3600 * 1000) });
    api.clock.t = new Date(Date.now() + 31 * 24 * 3600 * 1000);
    expect((await api.get("owner", "/v1/trash")).body.tasks).toEqual([]);
  });
  it("also lists projects and memory archived in the last 30 days (Task 28), each with its way back", async () => {
    const orb = await api.project("ORB", { name: "Orbit" });
    const lum = await api.project("LUM", { name: "Lumen" });
    const priv = await api.project("SEC", { private: true });
    const mem = await api.post("owner", "/v1/projects/ORB/memory", { kind: "gotcha", text: "The staging certs expire every 90 days." });
    const secret = await api.post("owner", "/v1/projects/SEC/memory", { kind: "fact", text: "Private notes live here." });
    const memArchived = await api.post("owner", `/v1/memory/${mem.body.entry.id}/archive`, { reason: "Automated now." });
    await api.post("owner", `/v1/memory/${secret.body.entry.id}/archive`);
    const archived = await api.post("owner", `/v1/projects/${lum.id}/archive`);
    expect(archived.status).toBe(200);
    await api.post("owner", `/v1/projects/${priv.id}/archive`);
    const empty = await api.get("member", "/v1/trash");
    expect(empty.body.days).toBe(30);
    // Only what the member can see: no private project, no memory from it.
    expect(empty.body.projects.map((p: { key: string }) => p.key)).toEqual(["LUM"]);
    expect(empty.body.projects[0].restoreGroupId).toBe(archived.body.groupId);
    expect(empty.body.memory).toHaveLength(1);
    expect(empty.body.memory[0]).toMatchObject({
      id: mem.body.entry.id,
      status: "archived",
      statusReason: "Automated now.",
      project: { id: orb.id, key: "ORB", name: "Orbit" },
      restoreGroupId: memArchived.body.groupId,
    });
    expect(Date.parse(empty.body.memory[0].archivedAt)).not.toBeNaN();
    expect((await api.get("owner", "/v1/trash")).body.projects.map((p: { key: string }) => p.key).sort()).toEqual(["LUM", "SEC"]);
    // Restoring: each by undoing the change that archived it. Both leave the Trash, as they were before.
    expect((await api.post("member", `/v1/undo/${archived.body.groupId}`)).status).toBe(200);
    expect((await api.post("member", `/v1/undo/${memArchived.body.groupId}`)).status).toBe(200);
    expect((await api.get("member", "/v1/projects/ORB/memory")).body.entries.find((e: { id: string }) => e.id === mem.body.entry.id)).toMatchObject({ status: "active", statusReason: null });
    const after = (await api.get("member", "/v1/trash")).body;
    expect(after.projects).toEqual([]);
    expect(after.memory).toEqual([]);
    expect((await api.get("member", `/v1/projects`)).body.projects.find((p: { key: string }) => p.key === "LUM").archivedAt).toBeNull();
    // Archived again, and the earlier undo is not offered: the new archive is.
    const again = await api.post("owner", `/v1/projects/${lum.id}/archive`);
    expect((await api.get("member", "/v1/trash")).body.projects[0].restoreGroupId).toBe(again.body.groupId);
    // Past 30 days they drop off the list (archived things are kept, never purged).
    await api.h.db.update(sessions).set({ expiresAt: new Date(Date.now() + 90 * 24 * 3600 * 1000) });
    api.clock.t = new Date(Date.now() + 31 * 24 * 3600 * 1000);
    const later = (await api.get("owner", "/v1/trash")).body;
    expect(later.projects).toEqual([]);
    expect(later.memory).toEqual([]);
  });
  it("restoring an agent's rule a person rejected puts it back to waiting, never approved (Task 28 review)", async () => {
    await api.project("ORB", { name: "Orbit" });
    const made = await api.post("owner", "/v1/agents", { name: "Claude · orbit-app", allProjects: true });
    const proposed = await api.req("/v1/projects/ORB/memory", { body: { kind: "rule", text: "Never push to main directly." }, headers: { authorization: `Bearer ${made.body.key}` }, origin: null });
    expect(proposed.status).toBe(201);
    const id = ((await proposed.json()) as { entry: { id: string; status: string; confirmedAt: string | null } }).entry.id;
    // Needs review → Archive is how a person rejects it.
    const rejected = await api.post("owner", `/v1/memory/${id}/archive`);
    expect(rejected.status).toBe(200);
    const item = (await api.get("owner", "/v1/trash")).body.memory.find((m: { id: string }) => m.id === id);
    expect(item).toMatchObject({ kind: "rule", status: "archived", confirmedAt: null, restoreGroupId: rejected.body.groupId });
    // Restore = undo the rejection: back to needs_review, still unconfirmed. Agents don't get it as a rule.
    expect((await api.post("owner", `/v1/undo/${item.restoreGroupId}`)).status).toBe(200);
    const back = (await api.get("owner", "/v1/projects/ORB/memory?status=all")).body.entries.find((e: { id: string }) => e.id === id);
    expect(back).toMatchObject({ status: "needs_review", confirmedAt: null });
    expect((await api.get("owner", "/v1/memory/review")).body.items.map((i: { entry: { id: string } }) => i.entry.id)).toContain(id);
  });
  it("a memory entry's 30 days count from when it was archived, not from a later edit (Task 28 review)", async () => {
    await api.project("ORB", { name: "Orbit" });
    const mem = await api.post("owner", "/v1/projects/ORB/memory", { kind: "fact", text: "The lab Postgres runs version 16." });
    const arch = await api.post("owner", `/v1/memory/${mem.body.entry.id}/archive`);
    // An edit after archiving moves updatedAt, not the archive time.
    expect((await api.patch("owner", `/v1/memory/${mem.body.entry.id}`, { text: "The lab Postgres runs version 17." })).status).toBe(200);
    const old = new Date(Date.now() - 31 * 24 * 3600 * 1000);
    await api.h.db.update(activity).set({ createdAt: old }).where(and(eq(activity.groupId, arch.body.groupId), eq(activity.entityId, mem.body.entry.id)));
    expect((await api.get("owner", "/v1/trash")).body.memory.map((m: { id: string }) => m.id)).not.toContain(mem.body.entry.id);
  });
});
