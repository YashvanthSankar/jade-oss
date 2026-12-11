import { describe, expect, it } from "vitest";
import { provisionalNumber, provisionalTask, quickAddOp, readQuickAdd } from "./quickadd";
import { project, task } from "./test-fixtures";

const inb = project({ key: "INB", name: "Inbox" });
const uns = project({ key: "UNS", name: "Unsung" });
const old = project({ key: "OLD", name: "Old", archivedAt: "2026-12-01T00:00:00.000Z" });
const projects = Object.fromEntries([inb, uns, old].map((p) => [p.id, p]));
const today = new Date(2026, 11, 8, 10);

describe("quick-add → op", () => {
  it("maps the prototype's example to a task.create in the Inbox, unassigned (Ruling 45)", () => {
    const d = readQuickAdd("call the lawyer friday high #legal", projects, today);
    expect(d.project?.key).toBe("INB");
    expect(quickAddOp(d, "me")).toEqual({
      op: "task.create",
      projectId: inb.id,
      title: "Call the lawyer",
      priority: 3,
      due: "2026-12-11",
      labels: ["legal"],
    });
  });

  it("@me and @<agent> assign; an agent that can't reach the project, or an unknown name, assigns nobody", () => {
    const agents = [{ keyId: "k1", name: "Claude", projectIds: [uns.id] }];
    const me = readQuickAdd("fix login @me", projects, today, uns.id, agents);
    expect(quickAddOp(me, "u1")).toMatchObject({ title: "Fix login", assigneeUserId: "u1" });
    expect(quickAddOp(me, "u1")).not.toHaveProperty("assigneeAgentKeyId");
    const claude = readQuickAdd("@claude fix login", projects, today, uns.id, agents);
    expect(claude.assignee).toEqual({ kind: "agent", agentId: "k1", name: "Claude" });
    expect(quickAddOp(claude, "u1")).toMatchObject({ projectId: uns.id, title: "Fix login", assigneeAgentKeyId: "k1" });
    expect(quickAddOp(claude, "u1")).not.toHaveProperty("assigneeUserId");
    const inInbox = readQuickAdd("@claude fix login", projects, today, null, agents);
    expect(inInbox.assignee).toEqual({ kind: "elsewhere", name: "Claude", project: "Inbox" });
    expect(quickAddOp(inInbox, "u1")).not.toHaveProperty("assigneeAgentKeyId");
    const nobody = readQuickAdd("@bob fix login", projects, today, uns.id, agents);
    expect(nobody.assignee).toEqual({ kind: "unknown", name: "bob" });
    const op = quickAddOp(nobody, "u1")!;
    expect(op.title).toBe("@bob fix login");
    expect(op.assigneeUserId ?? op.assigneeAgentKeyId ?? null).toBeNull();
  });

  it("a project prefix wins; otherwise the page's project; archived projects are not targets", () => {
    expect(readQuickAdd("uns: ship it", projects, today).project?.key).toBe("UNS");
    expect(readQuickAdd("ship it", projects, today, uns.id).project?.key).toBe("UNS");
    expect(readQuickAdd("ship it", projects, today, old.id).project?.key).toBe("INB");
    // "old:" names nothing (archived), so it stays in the title.
    expect(readQuickAdd("old: thing", projects, today).parsed.title).toBe("Old: thing");
  });

  it("no title, no op (the chips ask for a few words)", () => {
    const d = readQuickAdd("friday high", projects, today);
    expect(d.parsed).toMatchObject({ title: "", due: "2026-12-11", priority: 3 });
    expect(quickAddOp(d, "me")).toBeNull();
  });

  it("the provisional task carries the next ref and the op's fields", () => {
    const tasks = Object.fromEntries([task(uns, { number: 4 }), task(uns, { number: 9 }), task(inb, { number: 20 })].map((t) => [t.id, t]));
    const n = provisionalNumber(tasks, uns.id);
    expect(n).toBe(10);
    const op = quickAddOp(readQuickAdd("uns: ship it tomorrow #launch", projects, today), "me")!;
    const t = provisionalTask(op, { tempId: "tmp-1", project: uns, number: n, workspaceId: "w", meId: "me", now: today });
    expect(t).toMatchObject({ id: "tmp-1", ref: "UNS-10", title: "Ship it", due: "2026-12-09", labels: ["launch"], status: "todo", assigneeUserId: null, assigneeAgentKeyId: null });
  });
});
