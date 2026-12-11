import { describe, expect, it } from "vitest";
import type { Change, RunEvent, RunView } from "./api";
import { eventLine, leaseLeft, putRun, runChip, type RunLists, shortDuration, usageText, whereFor, whereText } from "./runs";
import { createJadeStore } from "./store";

/** Mission control on the client (Task 25). Fictional data only. */

const T0 = Date.parse("2026-12-10T10:00:00.000Z");
const iso = (minAfter: number) => new Date(T0 + minAfter * 60_000).toISOString();

const run = (over: Partial<RunView> = {}): RunView => ({
  id: "r1",
  workspaceId: "w",
  agent: { keyId: "k1", name: "Claude · orbit-app" },
  task: { id: "t1", ref: "ORB-12", title: "Fix the login redirect", status: "in_progress", projectId: "p1" },
  client: "Claude Code",
  repo: "orbit-app",
  branch: "fix/login-redirect",
  state: "working",
  outcome: null,
  lastNote: "Running the auth tests",
  startedAt: iso(0),
  lastSeenAt: iso(0),
  leaseExpiresAt: iso(120),
  endedAt: null,
  pausedAt: null,
  pausedBy: null,
  loopFlag: null,
  question: null,
  askedAt: null,
  answer: null,
  answeredAt: null,
  answeredBy: null,
  usage: null,
  handedTo: null,
  ...over,
});

describe("runs", () => {
  it("one chip per run: needs-a-person states win, then looping, then quiet after 15 minutes", () => {
    expect(runChip(run(), T0 + 5 * 60_000)).toMatchObject({ display: "working", label: "Working", tone: "live" });
    expect(runChip(run(), T0 + 17 * 60_000)).toMatchObject({ display: "quiet", label: "Quiet · 17m", tone: "quiet" });
    expect(runChip(run({ loopFlag: { kind: "repeat_call", reason: "x", at: iso(1) } }), T0 + 17 * 60_000)).toMatchObject({ display: "looping", tone: "alert" });
    expect(runChip(run({ state: "waiting_on_you", loopFlag: { kind: "repeat_call", reason: "x", at: iso(1) } }), T0)).toMatchObject({ label: "Waiting on you", tone: "attention" });
    expect(runChip(run({ state: "paused" }), T0 + 60 * 60_000)).toMatchObject({ label: "Paused", tone: "neutral" });
    expect(runChip(run({ state: "ended", outcome: "expired", endedAt: iso(130) }), T0)).toMatchObject({ label: "Expired" });
    expect(runChip(run({ state: "ended", outcome: "handed_off", endedAt: iso(30) }), T0)).toMatchObject({ label: "Handed off" });
  });

  it("puts a run where it belongs: live (waiting first), recently ended, or out", () => {
    const now = T0 + 60_000;
    let lists: RunLists = { live: [run({ id: "a", startedAt: iso(-10) })], recent: [], leaseMinutes: 120 };
    lists = putRun(lists, run({ id: "b", state: "waiting_on_you", startedAt: iso(-20) }), now);
    expect(lists.live.map((x) => x.id)).toEqual(["b", "a"]);
    lists = putRun(lists, run({ id: "a", state: "ended", outcome: "done", endedAt: iso(0) }), now);
    expect(lists).toMatchObject({ live: [{ id: "b" }], recent: [{ id: "a" }], leaseMinutes: 120 });
    lists = putRun(lists, run({ id: "old", state: "ended", outcome: "done", endedAt: iso(-25 * 60) }), now);
    expect(lists.recent.map((x) => x.id)).toEqual(["a"]);
  });

  it("words: where, durations, lease left, reported usage", () => {
    expect(whereText(run())).toBe("Claude Code · orbit-app @ fix/login-redirect");
    expect(whereText(run({ client: null, repo: null, branch: "main" }))).toBe("@ main");
    expect(whereText(run({ client: null, repo: null, branch: null }))).toBe("");
    expect(whereFor(run())).toBe("Claude Code · orbit-app @ fix/login-redirect");
    expect(whereFor(run({ agent: { keyId: "k", name: "Cursor · home-scripts" }, client: "Cursor", repo: "home-scripts", branch: "main" }))).toBe("@ main");
    expect(whereFor(run({ agent: { keyId: "k", name: "Cursor · home-scripts" }, client: "Cursor", repo: "home-scripts", branch: null }))).toBe("");
    expect(shortDuration(20_000)).toBe("<1m");
    expect(shortDuration(47 * 60_000)).toBe("47m");
    expect(shortDuration(125 * 60_000)).toBe("2h 05m");
    expect(shortDuration(3 * 24 * 3600_000)).toBe("3d");
    expect(leaseLeft(run(), T0 + 47 * 60_000)).toBe("Claim 1h 13m left");
    expect(leaseLeft(run(), T0 + 121 * 60_000)).toBe("Claim lapsed");
    expect(leaseLeft(run({ state: "paused" }), T0)).toBeNull();
    expect(usageText(null)).toBeNull();
    expect(usageText({ inputTokens: 182_000, outputTokens: 9_400, costUsd: 0.71 })).toBe("182k in · 9.4k out · $0.71");
    expect(usageText({ costUsd: 0.04 })).toBe("$0.04");
  });

  it("timeline lines for run events", () => {
    const ev = (kind: RunEvent["kind"], over: Partial<RunEvent> = {}): RunEvent => ({ id: kind, runId: "r1", taskId: "t1", kind, body: null, data: null, actor: { type: "agent", id: "k1", name: "Claude · orbit-app" }, createdAt: iso(1), ...over });
    expect(eventLine(ev("claim", { data: { client: "Claude Code", repo: "orbit-app", branch: null } }), run())).toMatchObject({ tag: "claimed", text: "Claude Code · orbit-app" });
    expect(eventLine(ev("claim", { data: { restored: true }, actor: { type: "user", id: "u", name: "Sam" } }), run())).toMatchObject({ who: "Sam", tag: "run restored", text: "Claude · orbit-app holds the task again, with a fresh claim lease." });
    expect(eventLine(ev("progress", { body: "Running the auth tests" }), run())).toMatchObject({ tag: "progress", text: "Running the auth tests", tone: "note" });
    expect(eventLine(ev("pause", { actor: { type: "user", id: "u", name: "Sam" } }), run())).toMatchObject({ who: "Sam", tag: "paused", text: "Claude · orbit-app is told to stop at its next call." });
    expect(eventLine(ev("loop", { body: "Called get_task with the same arguments 5 times in 10 minutes." }), run())).toMatchObject({ tone: "alert", who: "Jade" });
    expect(eventLine(ev("end", { data: { outcome: "done" } }), run())).toMatchObject({ who: "Claude · orbit-app", text: "Finished: the task is done." });
  });

  it("the store keeps runs current from feed rows, and bumps the task's run counter", async () => {
    const s = createJadeStore();
    s.getState().setRuns({ live: [], recent: [] });
    const row = (r: RunView): Change => ({ activityId: 1, groupId: "g", undoOf: null, actor: { type: "agent", id: "k1" }, entityType: "run", entityId: r.id, action: "update", entity: r, createdAt: iso(0) });
    await s.getState().applyChange(row(run()));
    expect(s.getState().runs?.live.map((x) => x.id)).toEqual(["r1"]);
    expect(s.getState().runRev.t1).toBe(1);
    await s.getState().applyChange(row(run({ state: "ended", outcome: "done", endedAt: new Date().toISOString() })));
    expect(s.getState().runs).toMatchObject({ live: [], recent: [{ id: "r1", outcome: "done" }] });
    // Never a task or a project.
    expect(Object.keys(s.getState().tasks)).toEqual([]);
    expect(Object.keys(s.getState().projects)).toEqual([]);
  });
});
