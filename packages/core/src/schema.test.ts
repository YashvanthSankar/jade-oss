import { describe, expect, it } from "vitest";
import { Op, Task, TaskLink } from "./schema.js";

const uuid = "11111111-1111-4111-8111-111111111111";
const now = "2026-12-08T10:00:00.000Z";
const task = {
  id: uuid, workspaceId: uuid, projectId: uuid, number: 12, ref: "UNS-12",
  kind: "task", issueType: null, severity: null, steps: null, title: "Do it",
  description: "", status: "todo", priority: 0, due: "2026-12-11", start: null,
  estimateMinutes: null, labels: [], links: [], assigneeUserId: null,
  assigneeAgentKeyId: null, parentId: null, sortOrder: 1, deletedAt: null,
  createdAt: now, updatedAt: now,
};

describe("schemas", () => {
  it("parses a valid task", () => {
    expect(Task.parse(task).ref).toBe("UNS-12");
  });
  it("rejects bad ref and date", () => {
    expect(Task.safeParse({ ...task, ref: "uns-12" }).success).toBe(false);
    expect(Task.safeParse({ ...task, due: "12/11/2026" }).success).toBe(false);
  });
  it("discriminates ops", () => {
    expect(Op.parse({ op: "task.delete", id: uuid }).op).toBe("task.delete");
    expect(Op.safeParse({ op: "task.create", projectId: uuid }).success).toBe(false);
    expect(Op.safeParse({ op: "project.create", key: "1AB", name: "x" }).success).toBe(false);
    expect(Op.safeParse({ op: "nope" }).success).toBe(false);
  });

  it("links must be http(s) URLs", () => {
    expect(TaskLink.safeParse({ url: "https://relay.link/docs" }).success).toBe(true);
    expect(TaskLink.safeParse({ url: "http://localhost:3000/x", title: "Local" }).success).toBe(true);
    for (const url of ["javascript:alert(1)", "JavaScript:alert(1)", "data:text/html,hi", "file:///etc/passwd", "relay.link", "", "https://"]) {
      expect(TaskLink.safeParse({ url }).success, url).toBe(false);
    }
    const op = { op: "task.update", id: uuid, patch: { links: [{ url: "javascript:alert(1)" }] } };
    expect(Op.safeParse(op).success).toBe(false);
  });
});
