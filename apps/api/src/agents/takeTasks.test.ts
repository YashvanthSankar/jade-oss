import { and, eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { PEPPER } from "../auth/auth.test-util.js";
import { activity, agentKeys, members, tasks } from "../db/schema.js";
import { type Api, makeApi } from "../routes/routes.test-util.js";
import { createAgentKey } from "./keys.js";

// Ruling 42: agents take tasks. Claims and releases over REST, the agent's own task lists, the
// assignee checks on agent keys, and undo. The MCP tools are covered in mcp.test.ts; the concurrent
// claim race in takeTasks.pg.test.ts (real Postgres).

let api: Api;
const apis: Api[] = [];
beforeEach(async () => {
  api = await makeApi();
  apis.push(api);
});
afterAll(async () => {
  for (const a of apis) await a.h.close().catch(() => {});
});

const mk = (projectIds: string[], opts: { name?: string; scopes?: string[]; by?: "owner" | "member" } = {}) =>
  createAgentKey(api.h.db, api.workspaceId, { name: opts.name ?? "Claude", projectIds, scopes: opts.scopes as never }, {
    pepper: PEPPER,
    now: () => api.clock.t,
    createdBy: api.ids[opts.by ?? "owner"],
  });

/** A request made with an agent key (no cookie, no Origin). */
const as = async (key: string, method: string, path: string, body?: unknown) => {
  const r = await api.req(path, { method, body, headers: { authorization: `Bearer ${key}` }, origin: null });
  const text = await r.text();
  return { status: r.status, body: text ? (JSON.parse(text) as any) : null }; // eslint-disable-line @typescript-eslint/no-explicit-any
};
const taskOf = async (ref: string) => (await api.get("owner", `/v1/tasks/${ref}`)).body.task;

describe("claim", () => {
  it("an unassigned task becomes this key's and in progress, logged as one agent change", async () => {
    const p = await api.project("UNS");
    const t = await api.task(p.id, "Free");
    const { key, keyId } = await mk([p.id]);
    const r = await as(key, "POST", `/v1/tasks/${t.ref}/claim`);
    expect(r.status).toBe(200);
    expect(r.body.task).toMatchObject({ ref: t.ref, assigneeAgentKeyId: keyId, assigneeUserId: null, status: "in_progress" });
    expect(r.body.groupId).toMatch(/^[0-9a-f-]{36}$/);
    const rows = await api.h.db.select().from(activity).where(eq(activity.groupId, r.body.groupId));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorType: "agent", actorId: keyId, action: "update", before: { assigneeAgentKeyId: null, status: "todo" }, after: { assigneeAgentKeyId: keyId, status: "in_progress" } });
  });

  it("claiming a task this key already holds is idempotent (no new change)", async () => {
    const p = await api.project("UNS");
    const t = await api.task(p.id);
    const { key } = await mk([p.id]);
    await as(key, "POST", `/v1/tasks/${t.ref}/claim`);
    const before = (await api.h.db.select().from(activity)).length;
    const again = await as(key, "POST", `/v1/tasks/${t.ref}/claim`);
    expect(again.status).toBe(200);
    expect(again.body.groupId).toBeNull();
    expect(again.body.task.status).toBe("in_progress");
    expect((await api.h.db.select().from(activity)).length).toBe(before);
  });

  it("a task assigned to this key in the app (to do) is claimed: it moves to in progress", async () => {
    const p = await api.project("UNS");
    const { key, keyId } = await mk([p.id]);
    const t = await api.task(p.id, "Given", { assigneeAgentKeyId: keyId });
    const r = await as(key, "POST", `/v1/tasks/${t.ref}/claim`);
    expect(r.body.task).toMatchObject({ assigneeAgentKeyId: keyId, status: "in_progress" });
    expect(r.body.groupId).not.toBeNull();
  });

  it("another agent's task is conflict 'claimed'; a person's is 'assigned_to_person'; done is 'closed'; Trash is 'in_trash'", async () => {
    const p = await api.project("UNS");
    const a = await mk([p.id], { name: "A" });
    const b = await mk([p.id], { name: "B" });
    const t1 = await api.task(p.id, "One");
    expect((await as(a.key, "POST", `/v1/tasks/${t1.ref}/claim`)).status).toBe(200);
    const lost = await as(b.key, "POST", `/v1/tasks/${t1.ref}/claim`);
    expect(lost).toMatchObject({ status: 409, body: { error: "conflict", code: "claimed" } });
    expect((await taskOf(t1.ref)).assigneeAgentKeyId).toBe(a.keyId);

    const t2 = await api.task(p.id, "Mine", { assigneeUserId: api.ids.owner });
    expect(await as(a.key, "POST", `/v1/tasks/${t2.ref}/claim`)).toMatchObject({ status: 409, body: { code: "assigned_to_person" } });
    expect((await taskOf(t2.ref))).toMatchObject({ assigneeUserId: api.ids.owner, assigneeAgentKeyId: null, status: "todo" });

    const t3 = await api.task(p.id, "Done", { status: "done" });
    expect(await as(a.key, "POST", `/v1/tasks/${t3.ref}/claim`)).toMatchObject({ status: 409, body: { code: "closed" } });
    const t4 = await api.task(p.id, "Binned");
    await api.del("owner", `/v1/tasks/${t4.ref}`);
    expect(await as(a.key, "POST", `/v1/tasks/${t4.ref}/claim`)).toMatchObject({ status: 409, body: { code: "in_trash" } });
  });

  it("needs tasks:write, an agent key, and a task in the key's projects", async () => {
    const p = await api.project("UNS");
    const other = await api.project("OTH");
    const t = await api.task(p.id);
    const hidden = await api.task(other.id);
    const ro = await mk([p.id], { scopes: ["tasks:read"] });
    expect((await as(ro.key, "POST", `/v1/tasks/${t.ref}/claim`)).status).toBe(403);
    const rw = await mk([p.id]);
    expect((await as(rw.key, "POST", `/v1/tasks/${hidden.ref}/claim`)).status).toBe(404);
    expect((await api.post("owner", `/v1/tasks/${t.ref}/claim`)).status).toBe(403);
    expect((await api.post("owner", `/v1/tasks/${t.ref}/release`)).status).toBe(403);
    expect((await taskOf(t.ref)).assigneeAgentKeyId).toBeNull();
  });

  it("undo of a claim (by the owner or the agent) restores the previous assignee and status", async () => {
    const p = await api.project("UNS");
    const t = await api.task(p.id, "T", { status: "backlog" });
    const { key } = await mk([p.id]);
    const c = await as(key, "POST", `/v1/tasks/${t.ref}/claim`);
    expect((await api.post("owner", `/v1/undo/${c.body.groupId}`)).status).toBe(200);
    expect(await taskOf(t.ref)).toMatchObject({ assigneeAgentKeyId: null, status: "backlog" });
    const c2 = await as(key, "POST", `/v1/tasks/${t.ref}/claim`);
    expect((await as(key, "POST", `/v1/undo/${c2.body.groupId}`)).status).toBe(200);
    expect(await taskOf(t.ref)).toMatchObject({ assigneeAgentKeyId: null, status: "backlog" });
  });
});

describe("agents change assignees only by claiming or releasing, on any route", () => {
  it("a PATCH can take a free task or hand back its own, but never another's, a person's, or assign others", async () => {
    const p = await api.project("UNS");
    const a = await mk([p.id], { name: "A" });
    const b = await mk([p.id], { name: "B" });
    const t = await api.task(p.id);
    expect((await as(a.key, "PATCH", `/v1/tasks/${t.ref}`, { assigneeAgentKeyId: a.keyId })).status).toBe(200);
    expect(await as(b.key, "PATCH", `/v1/tasks/${t.ref}`, { assigneeAgentKeyId: b.keyId })).toMatchObject({ status: 409, body: { code: "claimed" } });
    expect((await as(b.key, "PATCH", `/v1/tasks/${t.ref}`, { assigneeAgentKeyId: null })).status).toBe(403);
    expect((await as(a.key, "PATCH", `/v1/tasks/${t.ref}`, { assigneeAgentKeyId: null })).status).toBe(200);
    expect((await as(a.key, "PATCH", `/v1/tasks/${t.ref}`, { assigneeAgentKeyId: b.keyId })).status).toBe(403);
    expect((await as(a.key, "PATCH", `/v1/tasks/${t.ref}`, { assigneeUserId: api.ids.owner })).status).toBe(403);
    const person = await api.task(p.id, "Yours", { assigneeUserId: api.ids.owner });
    expect(await as(a.key, "PATCH", `/v1/tasks/${person.ref}`, { assigneeAgentKeyId: a.keyId })).toMatchObject({ status: 409, body: { code: "assigned_to_person" } });
    // Other fields of a task held by someone else are still the agent's to edit (notes, status).
    expect((await as(a.key, "PATCH", `/v1/tasks/${person.ref}`, { description: "Found the cause" })).status).toBe(200);
    expect((await taskOf(person.ref))).toMatchObject({ assigneeUserId: api.ids.owner, assigneeAgentKeyId: null });
  });
});

describe("Ruling 46: one assignee, agents' creates and undos follow the claim rules", () => {
  it("an agent creates tasks for itself or nobody, on POST /v1/tasks and /v1/ops", async () => {
    const p = await api.project("UNS");
    const a = await mk([p.id], { name: "A" });
    const b = await mk([p.id], { name: "B" });
    const viaTasks = (body: Record<string, unknown>) => as(a.key, "POST", "/v1/tasks", { projectId: p.id, title: "x", ...body });
    const viaOps = (body: Record<string, unknown>) => as(a.key, "POST", "/v1/ops", { ops: [{ op: "task.create", projectId: p.id, title: "x", ...body }] });
    for (const send of [viaTasks, viaOps]) {
      expect((await send({ assigneeUserId: api.ids.owner })).status).toBe(403);
      expect((await send({ assigneeAgentKeyId: b.keyId })).status).toBe(403);
      const mine = await send({ assigneeAgentKeyId: a.keyId });
      expect(mine.status).toBe(send === viaTasks ? 201 : 200);
      expect(mine.body.results[0]).toMatchObject({ assigneeAgentKeyId: a.keyId, assigneeUserId: null });
      expect((await send({ assigneeAgentKeyId: null })).body.results[0]).toMatchObject({ assigneeAgentKeyId: null, assigneeUserId: null });
    }
    const all = (await api.get("owner", "/v1/tasks")).body.tasks as { assigneeUserId: string | null; assigneeAgentKeyId: string | null }[];
    expect(all).toHaveLength(4);
    expect(all.every((t) => t.assigneeUserId === null && [null, a.keyId].includes(t.assigneeAgentKeyId))).toBe(true);
  });

  it("setting one assignee clears the other; naming both is invalid; the DB refuses both", async () => {
    const p = await api.project("UNS");
    const k = await mk([p.id]);
    const t = await api.task(p.id, "T", { assigneeAgentKeyId: k.keyId });
    expect((await api.patch("owner", `/v1/tasks/${t.ref}`, { assigneeUserId: api.ids.owner })).status).toBe(200);
    expect(await taskOf(t.ref)).toMatchObject({ assigneeUserId: api.ids.owner, assigneeAgentKeyId: null });
    expect((await api.patch("owner", `/v1/tasks/${t.ref}`, { assigneeAgentKeyId: k.keyId })).status).toBe(200);
    expect(await taskOf(t.ref)).toMatchObject({ assigneeUserId: null, assigneeAgentKeyId: k.keyId });
    expect((await api.patch("owner", `/v1/tasks/${t.ref}`, { assigneeUserId: api.ids.owner, assigneeAgentKeyId: k.keyId })).status).toBe(400);
    expect((await api.post("owner", "/v1/tasks", { projectId: p.id, title: "both", assigneeUserId: api.ids.owner, assigneeAgentKeyId: k.keyId })).status).toBe(400);
    await expect(api.h.db.update(tasks).set({ assigneeUserId: api.ids.owner, assigneeAgentKeyId: k.keyId }).where(eq(tasks.id, t.id))).rejects.toThrow();
  });

  it("release → the founder takes it → the agent's undo of its release is refused (assigned_to_person)", async () => {
    const p = await api.project("UNS");
    const t = await api.task(p.id);
    const { key } = await mk([p.id]);
    await as(key, "POST", `/v1/tasks/${t.ref}/claim`);
    const rel = await as(key, "POST", `/v1/tasks/${t.ref}/release`);
    await api.patch("owner", `/v1/tasks/${t.ref}`, { assigneeUserId: api.ids.owner });
    expect(await as(key, "POST", `/v1/undo/${rel.body.groupId}`)).toMatchObject({ status: 409, body: { code: "assigned_to_person" } });
    expect(await taskOf(t.ref)).toMatchObject({ assigneeUserId: api.ids.owner, assigneeAgentKeyId: null, status: "todo" });
  });

  it("an agent can't force an undo to take back a task another agent now holds", async () => {
    const p = await api.project("UNS");
    const t = await api.task(p.id);
    const a = await mk([p.id], { name: "A" });
    const b = await mk([p.id], { name: "B" });
    const rel = (await as(a.key, "POST", `/v1/tasks/${t.ref}/claim`), await as(a.key, "POST", `/v1/tasks/${t.ref}/release`));
    await as(b.key, "POST", `/v1/tasks/${t.ref}/claim`);
    // The release wrote assignee null; B's claim changed it: a plain undo reports the conflict...
    const plain = await as(a.key, "POST", `/v1/undo/${rel.body.groupId}`);
    expect(plain.status).toBe(409);
    expect(plain.body.conflicts.map((c: { field: string }) => c.field)).toContain("assigneeAgentKeyId");
    // ...and force is not for agents.
    expect((await as(a.key, "POST", `/v1/undo/${rel.body.groupId}`, { force: true })).status).toBe(403);
    expect((await taskOf(t.ref)).assigneeAgentKeyId).toBe(b.keyId);
  });

  it("a holder that is revoked or lost the project counts as free: another agent may claim", async () => {
    const p = await api.project("UNS");
    const other = await api.project("OTH");
    const a = await mk([p.id], { name: "A" });
    const b = await mk([p.id], { name: "B" });
    const c = await mk([p.id, other.id], { name: "C" });
    const t1 = await api.task(p.id, "one");
    const t2 = await api.task(p.id, "two");
    await as(a.key, "POST", `/v1/tasks/${t1.ref}/claim`);
    await as(c.key, "POST", `/v1/tasks/${t2.ref}/claim`);
    expect(await as(b.key, "POST", `/v1/tasks/${t1.ref}/claim`)).toMatchObject({ status: 409, body: { code: "claimed" } });
    await api.del("owner", `/v1/agents/${a.keyId}`);
    expect((await as(b.key, "POST", `/v1/tasks/${t1.ref}/claim`)).body.task.assigneeAgentKeyId).toBe(b.keyId);
    await api.h.db.update(agentKeys).set({ projectIds: [other.id] }).where(eq(agentKeys.keyId, c.keyId));
    expect((await as(b.key, "PATCH", `/v1/tasks/${t2.ref}`, { assigneeAgentKeyId: b.keyId })).status).toBe(200);
    expect((await taskOf(t2.ref)).assigneeAgentKeyId).toBe(b.keyId);
  });

  it("a cross-project move by an agent of a task another live agent holds is 'claimed'; a dead holder doesn't block", async () => {
    const p = await api.project("UNS");
    const q = await api.project("OTH");
    const a = await mk([p.id], { name: "A" });
    const b = await mk([p.id, q.id], { name: "B" });
    const t = await api.task(p.id, "held");
    await as(a.key, "POST", `/v1/tasks/${t.ref}/claim`);
    expect(await as(b.key, "POST", `/v1/tasks/${t.ref}/move`, { projectId: q.id })).toMatchObject({ status: 409, body: { code: "claimed" } });
    expect(await taskOf(t.ref)).toMatchObject({ projectId: p.id, assigneeAgentKeyId: a.keyId });
    // Once A is revoked it holds nothing: B may move it, and A (which can't reach OTH) is cleared.
    await api.del("owner", `/v1/agents/${a.keyId}`);
    const moved = await as(b.key, "POST", `/v1/tasks/${t.ref}/move`, { projectId: q.id });
    expect(moved.status).toBe(200);
    expect(moved.body.results[0]).toMatchObject({ projectId: q.id, assigneeAgentKeyId: null });
  });

  it("any cross-project move clears an agent assignee that can't take tasks in the target (logged, undoable)", async () => {
    const p = await api.project("UNS");
    const q = await api.project("OTH");
    const both = await mk([p.id, q.id], { name: "Both" });
    const one = await mk([p.id], { name: "One" });
    const t1 = await api.task(p.id, "stays assigned", { assigneeAgentKeyId: both.keyId });
    const t2 = await api.task(p.id, "loses its agent", { assigneeAgentKeyId: one.keyId });
    const m1 = await api.post("owner", `/v1/tasks/${t1.ref}/move`, { projectId: q.id });
    expect(m1.body.results[0]).toMatchObject({ projectId: q.id, assigneeAgentKeyId: both.keyId });
    const m2 = await api.post("owner", `/v1/tasks/${t2.ref}/move`, { projectId: q.id });
    expect(m2.status).toBe(200);
    const moved = m2.body.results[0];
    expect(moved).toMatchObject({ projectId: q.id, assigneeAgentKeyId: null });
    const [row] = await api.h.db.select().from(activity).where(eq(activity.groupId, m2.body.groupId));
    expect(row!.before).toMatchObject({ projectId: p.id, assigneeAgentKeyId: one.keyId });
    expect(row!.after).toMatchObject({ projectId: q.id, assigneeAgentKeyId: null });
    expect((await api.post("owner", `/v1/undo/${m2.body.groupId}`)).status).toBe(200);
    expect(await api.get("owner", `/v1/tasks/${t2.id}`).then((r) => r.body.task)).toMatchObject({ projectId: p.id, assigneeAgentKeyId: one.keyId });
    // A read-only key can't take tasks anywhere, so a move clears it too.
    const ro = await mk([p.id, q.id], { name: "Reader", scopes: ["tasks:read"] });
    const t3 = await api.task(p.id, "read-only holder");
    await api.h.db.update(tasks).set({ assigneeAgentKeyId: ro.keyId }).where(eq(tasks.id, t3.id));
    expect((await api.post("owner", `/v1/tasks/${t3.ref}/move`, { projectId: q.id })).body.results[0].assigneeAgentKeyId).toBeNull();
    // An agent moving its own task to a project it reaches keeps it.
    const own = await api.task(p.id, "mine", { assigneeAgentKeyId: both.keyId });
    expect((await as(both.key, "POST", `/v1/tasks/${own.ref}/move`, { projectId: q.id })).body.results[0].assigneeAgentKeyId).toBe(both.keyId);
  });

  it("a holder whose key became read-only counts as free: another agent may claim", async () => {
    const p = await api.project("UNS");
    const a = await mk([p.id], { name: "A" });
    const b = await mk([p.id], { name: "B" });
    const t = await api.task(p.id);
    await as(a.key, "POST", `/v1/tasks/${t.ref}/claim`);
    expect(await as(b.key, "POST", `/v1/tasks/${t.ref}/claim`)).toMatchObject({ status: 409, body: { code: "claimed" } });
    await api.h.db.update(agentKeys).set({ scopes: ["tasks:read"] }).where(eq(agentKeys.keyId, a.keyId));
    expect((await as(b.key, "POST", `/v1/tasks/${t.ref}/claim`)).body.task.assigneeAgentKeyId).toBe(b.keyId);
  });

  it("a member's key whose creator became a viewer is read-only: free to claim, and no longer assignable", async () => {
    const p = await api.project("UNS");
    const a = await mk([p.id], { name: "A", by: "member" });
    const b = await mk([p.id], { name: "B" });
    const t = await api.task(p.id);
    await as(a.key, "POST", `/v1/tasks/${t.ref}/claim`);
    await api.h.db.update(members).set({ role: "viewer" }).where(eq(members.userId, api.ids.member!));
    expect((await api.get("owner", "/v1/agents/assignable")).body.agents.map((x: { name: string }) => x.name)).toEqual(["B"]);
    expect((await as(b.key, "POST", `/v1/tasks/${t.ref}/claim`)).body.task.assigneeAgentKeyId).toBe(b.keyId);
  });

  it("release of a done or cancelled task is 'closed'", async () => {
    const p = await api.project("UNS");
    const t = await api.task(p.id);
    const { key } = await mk([p.id]);
    await as(key, "POST", `/v1/tasks/${t.ref}/claim`);
    await as(key, "PATCH", `/v1/tasks/${t.ref}`, { status: "done" });
    expect(await as(key, "POST", `/v1/tasks/${t.ref}/release`, { note: "x" })).toMatchObject({ status: 409, body: { code: "closed" } });
    expect(await taskOf(t.ref)).toMatchObject({ status: "done", description: "" });
  });

  it("next returns this key's in-progress task before anything more urgent", async () => {
    const p = await api.project("UNS");
    const { key, keyId } = await mk([p.id]);
    await api.task(p.id, "urgent todo", { assigneeAgentKeyId: keyId, priority: 4 });
    const going = await api.task(p.id, "low, started", { assigneeAgentKeyId: keyId, priority: 1, status: "in_progress" });
    expect((await as(key, "GET", "/v1/agents/me/next")).body.task.ref).toBe(going.ref);
  });
});

describe("release", () => {
  it("unassigns, sets to do and puts the note on the timeline (never the description), in one undoable change", async () => {
    const p = await api.project("UNS");
    const t = await api.task(p.id, "T", { description: "Body" });
    const { key, keyId } = await mk([p.id], { name: "orbit-bot" });
    await as(key, "POST", `/v1/tasks/${t.ref}/claim`);
    const r = await as(key, "POST", `/v1/tasks/${t.ref}/release`, { note: "Needs the payment provider keys first" });
    expect(r.status).toBe(200);
    expect(r.body.task).toMatchObject({ assigneeAgentKeyId: null, status: "todo" });
    expect(r.body.task.description).toBe("Body");
    const notes = (await api.get("owner", `/v1/tasks/${t.ref}/notes`)).body.notes;
    expect(notes).toMatchObject([{ kind: "note", body: "Needs the payment provider keys first", author: { type: "agent", id: keyId, name: "orbit-bot" } }]);
    const rows = await api.h.db.select().from(activity).where(eq(activity.groupId, r.body.groupId));
    expect(rows.map((x) => x.entityType)).toEqual(["task", "note"]);
    expect(rows.every((x) => x.actorType === "agent" && x.actorId === keyId)).toBe(true);
    expect((await api.post("owner", `/v1/undo/${r.body.groupId}`)).status).toBe(200);
    expect(await taskOf(t.ref)).toMatchObject({ assigneeAgentKeyId: keyId, status: "in_progress", description: "Body" });
    expect((await api.get("owner", `/v1/tasks/${t.ref}/notes`)).body.notes).toEqual([]);
  });

  it("without a note (and with no body) leaves the description alone", async () => {
    const p = await api.project("UNS");
    const t = await api.task(p.id, "T", { description: "Body" });
    const { key } = await mk([p.id]);
    await as(key, "POST", `/v1/tasks/${t.ref}/claim`);
    const r = await api.req(`/v1/tasks/${t.ref}/release`, { method: "POST", headers: { authorization: `Bearer ${key}` }, origin: null });
    expect(r.status).toBe(200);
    expect(await taskOf(t.ref)).toMatchObject({ assigneeAgentKeyId: null, status: "todo", description: "Body" });
  });

  it("only the key holding the task can release it ('not_claimed')", async () => {
    const p = await api.project("UNS");
    const t = await api.task(p.id);
    const a = await mk([p.id], { name: "A" });
    const b = await mk([p.id], { name: "B" });
    expect(await as(a.key, "POST", `/v1/tasks/${t.ref}/release`)).toMatchObject({ status: 409, body: { code: "not_claimed" } });
    await as(a.key, "POST", `/v1/tasks/${t.ref}/claim`);
    expect(await as(b.key, "POST", `/v1/tasks/${t.ref}/release`)).toMatchObject({ status: 409, body: { code: "not_claimed" } });
    expect((await taskOf(t.ref)).assigneeAgentKeyId).toBe(a.keyId);
  });
});

describe("my tasks and next task", () => {
  it("GET /v1/agents/me/tasks lists only this key's open tasks, never other projects (even if once assigned there)", async () => {
    const a = await api.project("AAA");
    const b = await api.project("BBB");
    const me = await mk([a.id, b.id]);
    const other = await mk([a.id], { name: "Other" });
    const t1 = await api.task(a.id, "Mine", { assigneeAgentKeyId: me.keyId, priority: 1 });
    const t2 = await api.task(b.id, "Mine in B", { assigneeAgentKeyId: me.keyId, priority: 4 });
    await api.task(a.id, "Done", { assigneeAgentKeyId: me.keyId, status: "done" });
    await api.task(a.id, "Theirs", { assigneeAgentKeyId: other.keyId });
    await api.task(a.id, "Free");
    const gone = await api.task(a.id, "Binned", { assigneeAgentKeyId: me.keyId });
    await api.del("owner", `/v1/tasks/${gone.ref}`);
    expect((await as(me.key, "GET", "/v1/agents/me/tasks")).body.tasks.map((t: { ref: string }) => t.ref)).toEqual([t2.ref, t1.ref]);

    // The key loses B (narrowed to A only): B's task stays assigned in the data but is never listed.
    await api.h.db.update(agentKeys).set({ projectIds: [a.id] }).where(eq(agentKeys.keyId, me.keyId));
    expect((await as(me.key, "GET", "/v1/agents/me/tasks")).body.tasks.map((t: { ref: string }) => t.ref)).toEqual([t1.ref]);
    expect((await as(me.key, "GET", "/v1/agents/me/next")).body.task.ref).toBe(t1.ref);
    expect((await api.get("owner", "/v1/agents/me/tasks")).status).toBe(403);
  });

  it("a member's key loses a project that turns private: its task there drops out of my tasks and next", async () => {
    const p = await api.project("PRV");
    const { key, keyId } = await mk([p.id], { by: "member" });
    const t = await api.task(p.id, "Secretish", { assigneeAgentKeyId: keyId });
    expect((await as(key, "GET", "/v1/agents/me/tasks")).body.tasks).toHaveLength(1);
    await api.patch("owner", `/v1/projects/${p.id}`, { private: true });
    expect((await as(key, "GET", "/v1/agents/me/tasks")).body.tasks).toEqual([]);
    expect((await as(key, "GET", "/v1/agents/me/next?includeUnassigned=true")).body).toEqual({ task: null, source: null, checkpoint: null, notes: [], memory: null });
    expect((await as(key, "POST", `/v1/tasks/${t.ref}/claim`)).status).toBe(404);
  });

  it("next: assigned first by priority desc, due asc, list order; blocked never; unassigned to-do only when asked", async () => {
    const p = await api.project("UNS");
    const { key, keyId } = await mk([p.id]);
    const other = await mk([p.id], { name: "Other" });
    const mine = (title: string, extra: Record<string, unknown>) => api.task(p.id, title, { assigneeAgentKeyId: keyId, ...extra });
    await mine("blocked urgent", { status: "blocked", priority: 4 });
    const low = await mine("low", { priority: 1, due: "2026-12-01" });
    const highLate = await mine("high late", { priority: 3, due: "2026-12-30" });
    const highSoon = await mine("high soon", { priority: 3, due: "2026-12-10" });
    const highNoDue = await mine("high no due", { priority: 3 });
    const freeHigh = await api.task(p.id, "free high", { priority: 2 });
    await api.task(p.id, "free backlog", { priority: 4, status: "backlog" });
    await api.task(p.id, "person's", { priority: 4, assigneeUserId: api.ids.owner });
    await api.task(p.id, "other agent's", { priority: 4, assigneeAgentKeyId: other.keyId });
    const freeLow = await api.task(p.id, "free low", { priority: 2 });

    const order: string[] = [];
    for (;;) {
      const n = await as(key, "GET", "/v1/agents/me/next");
      if (!n.body.task) break;
      expect(n.body.source).toBe("assigned");
      order.push(n.body.task.ref);
      await api.patch("owner", `/v1/tasks/${n.body.task.ref}`, { status: "done" });
    }
    expect(order).toEqual([highSoon.ref, highLate.ref, highNoDue.ref, low.ref]);
    expect((await as(key, "GET", "/v1/agents/me/next")).body).toEqual({ task: null, source: null, checkpoint: null, notes: [], memory: null });
    const free = await as(key, "GET", "/v1/agents/me/next?includeUnassigned=true");
    expect(free.body).toMatchObject({ source: "unassigned", task: { ref: freeHigh.ref } });
    await as(key, "POST", `/v1/tasks/${freeHigh.ref}/claim`);
    // Now it holds one: that comes first again.
    expect((await as(key, "GET", "/v1/agents/me/next?includeUnassigned=true")).body).toMatchObject({ source: "assigned", task: { ref: freeHigh.ref } });
    await api.patch("owner", `/v1/tasks/${freeHigh.ref}`, { status: "done" });
    expect((await as(key, "GET", "/v1/agents/me/next?includeUnassigned=true")).body.task.ref).toBe(freeLow.ref);
  });

  it("next skips archived projects", async () => {
    const p = await api.project("OLD");
    const { key, keyId } = await mk([p.id]);
    await api.task(p.id, "Old", { assigneeAgentKeyId: keyId });
    await api.post("owner", `/v1/projects/${p.id}/archive`);
    expect((await as(key, "GET", "/v1/agents/me/next")).body.task).toBeNull();
  });
});

describe("assigning a task to an agent", () => {
  it("allows an active key that can reach the task's project; refuses other projects, revoked keys and unknown keys", async () => {
    const a = await api.project("AAA");
    const b = await api.project("BBB");
    const onA = await mk([a.id]);
    const t = await api.task(a.id);
    const tb = await api.task(b.id);
    expect((await api.patch("owner", `/v1/tasks/${t.ref}`, { assigneeAgentKeyId: onA.keyId })).status).toBe(200);
    const no = await api.patch("owner", `/v1/tasks/${tb.ref}`, { assigneeAgentKeyId: onA.keyId });
    expect(no).toMatchObject({ status: 400, body: { error: "validation", issues: ["assigneeAgentKeyId"] } });
    expect((await api.post("owner", "/v1/tasks", { projectId: b.id, title: "x", assigneeAgentKeyId: onA.keyId })).status).toBe(400);
    expect((await api.patch("owner", `/v1/tasks/${tb.ref}`, { assigneeAgentKeyId: "nosuchkey" })).status).toBe(400);

    const gone = await mk([a.id], { name: "Gone" });
    await api.del("owner", `/v1/agents/${gone.keyId}`);
    expect((await api.patch("owner", `/v1/tasks/${t.ref}`, { assigneeAgentKeyId: gone.keyId })).status).toBe(400);
  });

  it("a key whose creator left the workspace can't be given tasks", async () => {
    const a = await api.project("AAA");
    const k = await mk([a.id], { by: "member" });
    const t = await api.task(a.id);
    await api.h.db.delete(members).where(and(eq(members.workspaceId, api.workspaceId), eq(members.userId, api.ids.member!)));
    expect((await api.patch("owner", `/v1/tasks/${t.ref}`, { assigneeAgentKeyId: k.keyId })).status).toBe(400);
  });

  it("undo can restore an assignment to a key revoked since", async () => {
    const a = await api.project("AAA");
    const k = await mk([a.id]);
    const t = await api.task(a.id);
    await api.patch("owner", `/v1/tasks/${t.ref}`, { assigneeAgentKeyId: k.keyId });
    const un = await api.patch("owner", `/v1/tasks/${t.ref}`, { assigneeAgentKeyId: null });
    await api.del("owner", `/v1/agents/${k.keyId}`);
    expect((await api.post("owner", `/v1/undo/${un.body.groupId}`)).status).toBe(200);
    expect((await taskOf(t.ref)).assigneeAgentKeyId).toBe(k.keyId);
  });

  it("GET /v1/agents/assignable: active keys with the projects they reach that this person can see", async () => {
    const a = await api.project("AAA");
    const priv = await api.project("PRV", { private: true });
    const both = await mk([a.id, priv.id], { name: "Both" });
    const gone = await mk([a.id], { name: "Gone" });
    await mk([priv.id], { name: "PrivOnly" });
    await api.del("owner", `/v1/agents/${gone.keyId}`);
    const owner = await api.get("owner", "/v1/agents/assignable");
    // Keys made in the same millisecond can come in either order.
    expect(owner.body.agents.map((x: { name: string }) => x.name).sort()).toEqual(["Both", "PrivOnly"]);
    expect(owner.body.agents.find((x: { name: string }) => x.name === "Both")).toEqual({ keyId: both.keyId, name: "Both", projectIds: [a.id, priv.id] });
    // A member can't see the private project: only Both, and only with AAA. No secrets either way.
    const member = await api.get("member", "/v1/agents/assignable");
    expect(member.body.agents).toEqual([{ keyId: both.keyId, name: "Both", projectIds: [a.id] }]);
    expect((await api.get("viewer", "/v1/agents/assignable")).status).toBe(200);
    expect((await as(both.key, "GET", "/v1/agents/assignable")).status).toBe(403);
  });

  it("GET /v1/agents/assignable lists only keys that can write tasks; a read-only key can't be given one", async () => {
    const p = await api.project("AAA");
    const w = await mk([p.id], { name: "Writer" });
    const r = await mk([p.id], { name: "Reader", scopes: ["tasks:read"] });
    expect((await api.get("owner", "/v1/agents/assignable")).body.agents.map((x: { keyId: string }) => x.keyId)).toEqual([w.keyId]);
    const t = await api.task(p.id);
    expect((await api.patch("owner", `/v1/tasks/${t.ref}`, { assigneeAgentKeyId: r.keyId })).status).toBe(400);
    expect((await api.patch("owner", `/v1/tasks/${t.ref}`, { assigneeAgentKeyId: w.keyId })).status).toBe(200);
  });
});
