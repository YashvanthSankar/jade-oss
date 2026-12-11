import { describe, expect, it } from "vitest";
import type { ReviewItem } from "./api";
import { agoShort, needsYouItems, stillOpen } from "./now";
import { runView } from "./test-fixtures";

/** Now's "Needs you" and the Inbox (redesign Tasks 4–5). Fictional: Orbit/ORB, Lumen/LUM, Home/HOM. */

const T0 = Date.parse("2026-12-10T10:00:00.000Z");
const at = (m: number) => new Date(T0 + m * 60_000).toISOString();

const rule = (id: string, createdMin: number): ReviewItem => ({
  entry: {
    id,
    workspaceId: "w",
    projectId: "p2",
    kind: "rule",
    text: "Before any migration in lumen-api, run pnpm db:check and stop if it fails.",
    status: "needs_review",
    statusReason: null,
    source: { type: "agent", id: "k2", name: "Codex · lumen-api" },
    evidence: { taskId: "t9" },
    createdAt: at(createdMin),
    updatedAt: at(createdMin),
    confirmedAt: null,
    reviewAfter: null,
    supersededBy: null,
    taskRef: "LUM-8",
    stale: false,
    similar: [],
  },
  project: { id: "p2", key: "LUM", name: "Lumen" },
  reasons: ["agent_rule"],
  similarTo: [],
});

describe("needsYouItems", () => {
  it("a waiting run is a question, dated by when it asked", () => {
    const items = needsYouItems([runView({ id: "a", state: "waiting_on_you", question: "Keep passwords?", askedAt: at(30) })], [], T0 + 40 * 60_000);
    expect(items).toEqual([{ kind: "question", id: "q:a", ref: "ORB-12", title: "Move sign-in to passkeys", at: at(30), runId: "a", taskId: "t1" }]);
  });

  it("a live run with a loop flag is looping; a waiting one that also loops is a question once", () => {
    const loop = { kind: "claim_cycle", reason: "Claimed 3 times in 1h", at: at(20) };
    const items = needsYouItems(
      [runView({ id: "a", loopFlag: loop }), runView({ id: "b", task: { ...runView().task, id: "t2", ref: "ORB-13" }, state: "waiting_on_you", askedAt: at(25), loopFlag: loop })],
      [],
      T0 + 30 * 60_000,
    );
    expect(items.map((i) => [i.kind, i.runId])).toEqual([
      ["question", "b"],
      ["looping", "a"],
    ]);
  });

  it("an expired claim from the last day is an item until a later run takes the task", () => {
    const expired = runView({ id: "x", state: "ended", outcome: "expired", startedAt: at(0), endedAt: at(60) });
    expect(needsYouItems([expired], [], T0 + 90 * 60_000).map((i) => i.kind)).toEqual(["expired"]);
    // A day and more later it is old news.
    expect(needsYouItems([expired], [], T0 + 26 * 3600_000)).toEqual([]);
    // Another agent claimed the same task after it: not an item.
    const later = runView({ id: "y", agent: { keyId: "k3", name: "Codex · orbit-app" }, startedAt: at(70) });
    expect(needsYouItems([expired, later], [], T0 + 90 * 60_000)).toEqual([]);
  });

  it("a run its agent handed back (released) is a hand-off until the task is picked up", () => {
    const released = runView({ id: "h", state: "ended", outcome: "released", startedAt: at(0), endedAt: at(30) });
    expect(needsYouItems([released], [], T0 + 40 * 60_000)).toEqual([{ kind: "handoff", id: "h:h", ref: "ORB-12", title: "Move sign-in to passkeys", at: at(30), runId: "h", taskId: "t1" }]);
    expect(needsYouItems([released, runView({ id: "again", startedAt: at(35) })], [], T0 + 40 * 60_000).map((i) => i.kind)).toEqual([]);
  });

  it("an ended run that finished (done, handed to an agent, taken back) is never an item", () => {
    for (const outcome of ["done", "handed_off", "taken_back", "undone"] as const) {
      expect(needsYouItems([runView({ state: "ended", outcome, endedAt: at(10) })], [], T0 + 20 * 60_000)).toEqual([]);
    }
  });

  it("memory to review is a rule item with its memory id, ref and evidence task", () => {
    expect(needsYouItems([], [rule("m1", 5)], T0)).toEqual([{ kind: "rule", id: "r:m1", ref: "LUM-8", title: rule("m1", 5).entry.text, at: at(5), memoryId: "m1", taskId: "t9" }]);
  });

  it("orders everything newest first", () => {
    const items = needsYouItems(
      [
        runView({ id: "q", state: "waiting_on_you", askedAt: at(50) }),
        runView({ id: "e", task: { ...runView().task, id: "t5", ref: "HOM-4" }, state: "ended", outcome: "expired", endedAt: at(40) }),
      ],
      [rule("m1", 45), rule("m2", 55)],
      T0 + 60 * 60_000,
    );
    expect(items.map((i) => i.id)).toEqual(["r:m2", "q:q", "r:m1", "e:e"]);
  });
});

describe("stillOpen", () => {
  const item = { kind: "expired" as const, id: "e:x", ref: "HOM-4", title: "t", at: at(0), runId: "x", taskId: "t5" };
  it("an expired claim closes once the task is given to someone, done or deleted", () => {
    expect(stillOpen(item, { status: "todo", assigneeAgentKeyId: null, assigneeUserId: null })).toBe(true);
    expect(stillOpen(item, { status: "todo", assigneeAgentKeyId: "k2", assigneeUserId: null })).toBe(false);
    expect(stillOpen(item, { status: "todo", assigneeAgentKeyId: null, assigneeUserId: "u1" })).toBe(false);
    expect(stillOpen(item, { status: "done", assigneeAgentKeyId: null, assigneeUserId: null })).toBe(false);
    expect(stillOpen({ ...item, kind: "question" }, { status: "done", assigneeAgentKeyId: null, assigneeUserId: null })).toBe(true);
  });
});

describe("agoShort", () => {
  it("is short and honest", () => {
    expect(agoShort(at(0), T0 + 2000)).toBe("now");
    expect(agoShort(at(0), T0 + 12_000)).toBe("12s");
    expect(agoShort(at(0), T0 + 4 * 60_000)).toBe("4m");
    expect(agoShort(at(0), T0 + 3 * 3600_000)).toBe("3h");
  });
});
