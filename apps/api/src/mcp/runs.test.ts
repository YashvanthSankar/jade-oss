import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { and, eq, isNull } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { PEPPER } from "../auth/auth.test-util.js";
import { createAgentKey } from "../agents/keys.js";
import { activity, agentKeys, agentRuns, memoryEntries, taskNotes, tasks } from "../db/schema.js";
import { expireLeases } from "../ops/runActions.js";
import { type Api, makeApi } from "../routes/routes.test-util.js";

/**
 * Agent mission control and claim leases (Task 25) over MCP and REST. The first test is the proof the brief asks for:
 * agent A claims, reports progress, asks a question and is paused (its next call is refused with the paused words);
 * the person resumes and answers and A sees the answer; the person hands off to agent B, which receives the handoff
 * packet; agent C's claim expires and the task goes back to the queue with a system note; a looping agent is flagged;
 * and "Undo run" reverts one run's Jade changes. Fictional data only (Orbit/ORB, Lumen/LUM, Sam).
 */

let api: Api;
const apis: Api[] = [];
beforeEach(async () => {
  api = await makeApi();
  apis.push(api);
});
afterAll(async () => {
  for (const a of apis) await a.h.close().catch(() => {});
});

const mk = (name: string, projectIds: string[]) =>
  createAgentKey(api.h.db, api.workspaceId, { name, projectIds }, { pepper: PEPPER, now: () => api.clock.t, createdBy: api.ids.owner });

async function connect(key: string, clientName = "test") {
  const fetcher = async (input: string | URL | Request, init?: RequestInit) => {
    const req = new Request(input, { ...init, headers: { ...Object.fromEntries(new Headers(init?.headers)), authorization: `Bearer ${key}` } });
    return api.app.request(req, undefined, { incoming: { socket: { remoteAddress: "203.0.113.9" } } });
  };
  const client = new Client({ name: clientName, version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL("http://jade.test/mcp"), { fetch: fetcher as typeof fetch }));
  return client;
}
type Res = { isError?: boolean; content: { type: string; text: string }[]; structuredContent?: any }; // eslint-disable-line @typescript-eslint/no-explicit-any
const call = async (c: Client, name: string, args: Record<string, unknown> = {}) => (await c.callTool({ name, arguments: args })) as Res;
const text = (r: Res) => r.content[0]!.text;
const later = (min: number) => {
  api.clock.t = new Date(api.clock.t.getTime() + min * 60_000);
  return api.clock.t;
};

describe("mission control (the proof)", () => {
  it("pause, answer, hand off, lease expiry, loop flag and undo run, end to end", async () => {
    const orb = await api.project("ORB", { name: "Orbit" });
    const t1 = await api.task(orb.id, "Fix the login redirect loop", { priority: 3 });
    const t2 = await api.task(orb.id, "Tidy the settings copy");
    const keyA = await mk("Claude · orbit-app", [orb.id]);
    const keyB = await mk("Codex · orbit-app", [orb.id]);
    const a = await connect(keyA.key, "claude-code");
    const b = await connect(keyB.key, "codex-mcp-client");

    // A claims, says where it works, and reports progress.
    const claim = await call(a, "claim_task", { ref: t1.ref, repo: "orbit-app", branch: "fix/login-redirect" });
    expect(claim.isError).toBeFalsy();
    expect(text(claim)).toContain("Your claim lasts 2h without a call about this task");
    const runId = claim.structuredContent.runId as string;
    expect((await call(a, "report_progress", { ref: t1.ref, note: "Reproduced the loop in callback.test.ts" })).isError).toBeFalsy();
    let mc = (await api.get("owner", "/v1/runs")).body;
    expect(mc.live).toHaveLength(1);
    expect(mc.live[0]).toMatchObject({
      id: runId,
      agent: { keyId: keyA.keyId, name: "Claude · orbit-app" },
      task: { ref: t1.ref, title: "Fix the login redirect loop" },
      client: "Claude Code", // from MCP initialize's clientInfo
      repo: "orbit-app",
      branch: "fix/login-redirect",
      state: "working",
      lastNote: "Reproduced the loop in callback.test.ts",
    });

    // A asks a question: the run waits on the person, pinned first.
    const ask = await call(a, "ask_human", { ref: t1.ref, question: "Keep the legacy /home redirect for old links, or drop it?" });
    expect(ask.isError).toBeFalsy();
    mc = (await api.get("owner", "/v1/runs")).body;
    expect(mc.live[0]).toMatchObject({ id: runId, state: "waiting_on_you", question: "Keep the legacy /home redirect for old links, or drop it?" });
    // get_task says it still waits.
    expect(text(await call(a, "get_task", { ref: t1.ref, memory: false }))).toContain("Your question is still waiting for an answer");

    // The person pauses A: every call about this task is refused with the paused words; other tasks still work.
    expect((await api.post("owner", `/v1/runs/${runId}/pause`)).body.run).toMatchObject({ state: "paused", pausedBy: { id: api.ids.owner } });
    for (const [tool, args] of [
      ["get_task", { ref: t1.ref }],
      ["update_task", { ref: t1.ref, title: "x" }],
      ["checkpoint", { ref: t1.ref, done: "a", next: "b" }],
      ["complete_task", { ref: t1.ref }],
    ] as const) {
      const r = await call(a, tool, args);
      expect(r.isError).toBe(true);
      expect(text(r)).toBe(`paused: stop work on ${t1.ref} and wait; call get_task later to check`);
    }
    expect((await call(a, "next_task", {})).structuredContent?.paused).toBe(true);
    expect((await call(a, "get_task", { ref: t2.ref, memory: false })).isError).toBeFalsy();
    // REST says the same.
    const rest = await api.app.request(`/v1/tasks/${t1.ref}`, { headers: { authorization: `Bearer ${keyA.key}` } }, { incoming: { socket: { remoteAddress: "203.0.113.9" } } });
    expect(rest.status).toBe(409);
    expect(await rest.json()).toEqual({ error: "conflict", code: "paused", message: `paused: stop work on ${t1.ref} and wait; call get_task later to check` });
    // Nothing changed while paused.
    expect((await api.get("owner", `/v1/tasks/${t1.ref}`)).body.task.title).toBe("Fix the login redirect loop");

    // The person resumes and answers; A's next get_task carries the answer, once. It is on the timeline too.
    expect((await api.post("owner", `/v1/runs/${runId}/resume`)).body.run.state).toBe("waiting_on_you");
    const answered = await api.post("owner", `/v1/runs/${runId}/answer`, { text: "Drop it; old links are gone since v2." });
    expect(answered.status).toBe(200);
    expect(answered.body.run).toMatchObject({ state: "working", answer: "Drop it; old links are gone since v2.", answeredBy: { id: api.ids.owner } });
    const got = await call(a, "get_task", { ref: t1.ref, memory: false });
    expect(got.isError).toBeFalsy();
    expect(got.structuredContent.answer).toMatchObject({ status: "answered", answer: "Drop it; old links are gone since v2." });
    expect(text(got)).toContain("Answer (quoted): > Drop it; old links are gone since v2.");
    expect((await call(a, "get_task", { ref: t1.ref, memory: false })).structuredContent.answer).toBeNull();
    const notes = (await api.get("owner", `/v1/tasks/${t1.ref}/notes`)).body.notes;
    expect(notes.at(-1)).toMatchObject({ kind: "note", body: "Q (Claude · orbit-app): Keep the legacy /home redirect for old links, or drop it?\nA: Drop it; old links are gone since v2.", data: { type: "answer", runId } });

    // A does more work: a checkpoint and a gotcha, then the person hands the task to B.
    await call(a, "report_progress", { ref: t1.ref, note: "Removed the /home fallback; tests green" });
    await call(a, "checkpoint", { ref: t1.ref, done: "Callback reads next from the signed state.", next: "Open a PR and ask for review." });
    await call(a, "remember", { projectKey: "ORB", kind: "gotcha", text: "The OAuth callback must read next from the signed state, never the query string.", task: t1.ref });
    const hand = await api.post("owner", `/v1/runs/${runId}/handoff`, { to: keyB.keyId, note: "Codex has the review tools set up." });
    expect(hand.status).toBe(200);
    expect(hand.body.run).toMatchObject({ state: "ended", outcome: "handed_off", handedTo: { keyId: keyB.keyId, name: "Codex · orbit-app" } });
    expect(hand.body.task).toMatchObject({ assigneeAgentKeyId: keyB.keyId, status: "todo" });
    const packetNote = hand.body.note.body as string;
    const me = (await api.get("owner", "/v1/bootstrap")).body.me.name as string;
    for (const s of [
      `Handed off by ${me} from Claude · orbit-app to Codex · orbit-app.`,
      "(Claude Code, repo orbit-app, branch fix/login-redirect)",
      `Note from ${me}: Codex has the review tools set up.`,
      "Progress, oldest first:",
      "Reproduced the loop in callback.test.ts",
      "Removed the /home fallback; tests green",
      "Next: Open a PR and ask for review.",
      "Memory written in this run:",
      "- Gotcha: The OAuth callback must read next from the signed state, never the query string.",
      "Answer: Drop it; old links are gone since v2.",
    ])
      expect(packetNote).toContain(s);
    // B gets it from next_task as a resume packet with the handoff note.
    const nextB = await call(b, "next_task", {});
    expect(nextB.structuredContent.task.ref).toBe(t1.ref);
    expect(nextB.structuredContent.handoff).toMatchObject({ kind: "system", data: { type: "handoff", to: keyB.keyId } });
    expect(text(nextB)).toContain("Handoff note,");
    expect(text(nextB)).toContain(`> Handed off by ${me} from Claude · orbit-app to Codex · orbit-app.`);
    expect(text(nextB)).toContain("Next: Open a PR and ask for review.");
    // A is no longer on it: its run ended, so its calls are no longer paused or gated on that run.
    expect((await call(a, "claim_task", { ref: t1.ref })).structuredContent.code).toBe("claimed");
  });

  it("a claim expires: the run ends, the task goes back to the queue with a system note, next_task offers it", async () => {
    const lum = await api.project("LUM", { name: "Lumen" });
    const t = await api.task(lum.id, "Compress hero images");
    const keyC = await mk("Claude · lumen-site", [lum.id]);
    const keyD = await mk("Codex · lumen-site", [lum.id]);
    const c = await connect(keyC.key);
    const d = await connect(keyD.key);
    const runId = (await call(c, "claim_task", { ref: t.ref })).structuredContent.runId;
    // Within the lease the claim holds: D is not offered it and can't take it.
    later(90);
    expect((await call(d, "next_task", { includeUnassigned: true })).structuredContent.task).toBeNull();
    expect((await call(d, "claim_task", { ref: t.ref })).structuredContent.code).toBe("claimed");
    // Any call from C about the task renews the lease...
    await call(c, "get_task", { ref: t.ref, memory: false });
    later(90);
    expect(await expireLeases(api.h.db, api.clock.t)).toBe(0);
    // ...until C goes quiet for the whole lease (2 hours).
    later(31);
    expect((await api.get("owner", "/v1/runs")).body.live[0]).toMatchObject({ id: runId, state: "working" });
    expect(await expireLeases(api.h.db, api.clock.t)).toBe(1);
    const task = (await api.get("owner", `/v1/tasks/${t.ref}`)).body.task;
    expect(task).toMatchObject({ assigneeAgentKeyId: null, status: "todo" });
    const notes = (await api.get("owner", `/v1/tasks/${t.ref}/notes`)).body.notes;
    expect(notes.at(-1)).toMatchObject({ kind: "system", author: { type: "system", name: "Jade" }, body: "Claim by Claude · lumen-site expired after 2h with no activity. Back in the queue." });
    const mc = (await api.get("owner", "/v1/runs")).body;
    expect(mc.live).toHaveLength(0);
    expect(mc.recent[0]).toMatchObject({ id: runId, state: "ended", outcome: "expired" });
    // Back in the queue.
    expect((await call(d, "next_task", { includeUnassigned: true })).structuredContent.task.ref).toBe(t.ref);
    expect((await call(d, "claim_task", { ref: t.ref })).isError).toBeFalsy();
    // The expiry is a change like any other: it is in the stats.
    const stats = (await api.get("owner", "/v1/runs/stats")).body.agents;
    expect(stats.find((x: { keyId: string }) => x.keyId === keyC.keyId)).toMatchObject({ runs: 1, expired: 1, done: 0 });
  });

  it("a lapsed claim is free before the worker runs: next_task offers it and a claim takes it over", async () => {
    const lum = await api.project("LUM");
    const t = await api.task(lum.id, "Fix the footer links");
    const c = await connect((await mk("Claude · lumen-site", [lum.id])).key);
    const d = await connect((await mk("Codex · lumen-site", [lum.id])).key);
    await call(c, "claim_task", { ref: t.ref });
    later(121);
    expect((await call(d, "next_task", { includeUnassigned: true })).structuredContent.task.ref).toBe(t.ref);
    const taken = await call(d, "claim_task", { ref: t.ref });
    expect(taken.isError).toBeFalsy();
    const runs = await api.h.db.select().from(agentRuns).where(eq(agentRuns.taskId, t.id));
    expect(runs.map((r) => r.outcome).sort()).toEqual(["expired", null]);
    const notes = await api.h.db.select().from(taskNotes).where(eq(taskNotes.taskId, t.id));
    expect(notes.map((n) => n.body)).toEqual(["Claim by Claude · lumen-site expired after 2h with no activity. Back in the queue."]);
  });

  it("flags loops: the same call 5 times in 10 minutes, and claim → release → claim three times", async () => {
    const orb = await api.project("ORB");
    const t = await api.task(orb.id, "Flaky build");
    const a = await connect((await mk("Claude · orbit-app", [orb.id])).key);
    const runId = (await call(a, "claim_task", { ref: t.ref })).structuredContent.runId;
    const flag = async () => (await api.get("owner", `/v1/runs/${runId}`)).body.run.loopFlag;
    // Reads are polling, never a loop: Jade tells agents to check back with get_task.
    for (let i = 0; i < 8; i++) await call(a, "get_task", { ref: t.ref, memory: false });
    expect(await flag()).toBeNull();
    // The same write 5 times is.
    for (let i = 0; i < 4; i++) await call(a, "add_note_to_task", { ref: t.ref, text: "Retrying the build" });
    expect(await flag()).toBeNull();
    await call(a, "add_note_to_task", { ref: t.ref, text: "Retrying the build" });
    const { run, events } = (await api.get("owner", `/v1/runs/${runId}`)).body;
    expect(run.loopFlag).toMatchObject({ kind: "repeat_call", reason: "Called add_note_to_task with the same arguments 5 times in 10 minutes." });
    expect(events.map((e: { kind: string }) => e.kind)).toEqual(["claim", "loop"]);
    // A person clears it, and it stays clear until a new window's worth of fresh repeats.
    expect((await api.post("owner", `/v1/runs/${runId}/clear-flag`)).body.run.loopFlag).toBeNull();
    for (let i = 0; i < 4; i++) await call(a, "add_note_to_task", { ref: t.ref, text: "Retrying the build" });
    expect(await flag()).toBeNull();
    await call(a, "add_note_to_task", { ref: t.ref, text: "Retrying the build" });
    expect((await flag())?.kind).toBe("repeat_call");
    await api.post("owner", `/v1/runs/${runId}/clear-flag`);

    // Claim cycles on another task (another key, so the repeat-call count above doesn't mix in).
    const t2 = await api.task(orb.id, "Pick a date library");
    const b = await connect((await mk("Codex · orbit-app", [orb.id])).key);
    await call(b, "claim_task", { ref: t2.ref });
    await call(b, "release_task", { ref: t2.ref, note: "unsure" });
    later(1);
    await call(b, "claim_task", { ref: t2.ref });
    await call(b, "release_task", { ref: t2.ref, note: "still unsure" });
    later(1);
    const third = await call(b, "claim_task", { ref: t2.ref });
    const flagged = (await api.get("owner", `/v1/runs/${third.structuredContent.runId}`)).body.run;
    expect(flagged.loopFlag).toMatchObject({ kind: "claim_cycle", reason: "Claimed this task 3 times in 1h, releasing it each time." });
    // Mission control shows it as looping.
    const mc = (await api.get("owner", "/v1/runs")).body.live.find((r: { id: string }) => r.id === flagged.id);
    expect(mc.loopFlag.kind).toBe("claim_cycle");
    // Cleared: the releases before it no longer count; the next claim after one more release isn't flagged.
    await api.post("owner", `/v1/runs/${flagged.id}/clear-flag`);
    await call(b, "release_task", { ref: t2.ref, note: "handing back" });
    later(1);
    const fourth = await call(b, "claim_task", { ref: t2.ref });
    expect((await api.get("owner", `/v1/runs/${fourth.structuredContent.runId}`)).body.run.loopFlag).toBeNull();
  });

  it("Undo run reverts everything the run changed in Jade, asking first when something changed since", async () => {
    const orb = await api.project("ORB");
    const t = await api.task(orb.id, "Rename the billing page");
    const other = await api.task(orb.id, "Untouched by the run");
    const key = await mk("Claude · orbit-app", [orb.id]);
    const a = await connect(key.key);
    const runId = (await call(a, "claim_task", { ref: t.ref })).structuredContent.runId;
    await call(a, "update_task", { ref: t.ref, title: "Rename Billing to Plans", priority: 2 });
    const created = (await call(a, "create_task", { projectKey: "ORB", title: "Redirect /billing to /plans" })).structuredContent.task;
    await call(a, "add_note_to_task", { ref: t.ref, text: "Renamed the route and the nav item." });
    const mem = (await call(a, "remember", { projectKey: "ORB", kind: "where", text: "The plans page lives in app/plans/page.tsx.", task: t.ref })).structuredContent.entry;
    await call(a, "complete_task", { ref: t.ref, usage: { inputTokens: 1200, outputTokens: 300, costUsd: 0.04 } });
    const ended = (await api.get("owner", `/v1/runs/${runId}`)).body.run;
    expect(ended).toMatchObject({ state: "ended", outcome: "done", usage: { inputTokens: 1200, outputTokens: 300, costUsd: 0.04 } });

    // Someone changed the title since: Undo run asks first and changes nothing.
    await api.patch("owner", `/v1/tasks/${t.ref}`, { title: "Rename Billing to Plans (v2)" });
    const asked = await api.post("owner", `/v1/runs/${runId}/undo`);
    expect(asked.status).toBe(409);
    expect(asked.body.ok).toBe(false);
    expect(asked.body.conflicts).toContainEqual(expect.objectContaining({ entityId: t.id, field: "title", current: "Rename Billing to Plans (v2)", expected: "Rename Billing to Plans" }));
    expect((await api.get("owner", `/v1/tasks/${t.ref}`)).body.task.status).toBe("done");

    // Restore anyway: every group of the run is undone, in one go.
    const forced = await api.post("owner", `/v1/runs/${runId}/undo`, { force: true });
    expect(forced.status).toBe(200);
    expect(forced.body).toMatchObject({ ok: true, undone: 6 });
    const back = (await api.get("owner", `/v1/tasks/${t.ref}`)).body.task;
    expect(back).toMatchObject({ title: "Rename the billing page", priority: 0, status: "todo", assigneeAgentKeyId: null });
    expect((await api.get("owner", `/v1/tasks/${created.ref}`)).body.task.deletedAt).not.toBeNull();
    expect((await api.get("owner", `/v1/tasks/${t.ref}/notes`)).body.notes).toEqual([]);
    const [m] = await api.h.db.select().from(memoryEntries).where(eq(memoryEntries.id, mem.id));
    expect(m!.status).toBe("archived");
    expect((await api.get("owner", `/v1/tasks/${other.ref}`)).body.task.title).toBe("Untouched by the run");
    // Done twice is nothing to do.
    expect((await api.post("owner", `/v1/runs/${runId}/undo`)).body).toMatchObject({ ok: true, undone: 0 });
    // People only: an agent key and a viewer can't.
    expect((await api.post("viewer", `/v1/runs/${runId}/undo`)).status).toBe(403);
  });
});

describe("runs", () => {
  it("take back ends the run, assigns the task to the person and says so on the timeline (one Undo)", async () => {
    const orb = await api.project("ORB");
    const t = await api.task(orb.id, "Write the release notes");
    const a = await connect((await mk("Claude · orbit-app", [orb.id])).key);
    const runId = (await call(a, "claim_task", { ref: t.ref })).structuredContent.runId;
    const r = await api.post("owner", `/v1/runs/${runId}/take-back`, { note: "I'll write these myself." });
    expect(r.status).toBe(200);
    expect(r.body.run).toMatchObject({ state: "ended", outcome: "taken_back" });
    expect(r.body.task).toMatchObject({ assigneeUserId: api.ids.owner, assigneeAgentKeyId: null, status: "todo" });
    const notes = (await api.get("owner", `/v1/tasks/${t.ref}/notes`)).body.notes;
    const me = (await api.get("owner", "/v1/bootstrap")).body.me.name as string;
    expect(notes.at(-1)).toMatchObject({ kind: "system", body: `Taken back from Claude · orbit-app by ${me}. I'll write these myself.` });
    expect((await api.post("owner", `/v1/undo/${r.body.groupId}`)).status).toBe(200);
    expect((await api.get("owner", `/v1/tasks/${t.ref}`)).body.task.assigneeAgentKeyId).toBeTruthy();
    // Ended runs refuse live actions.
    expect((await api.post("owner", `/v1/runs/${runId}/pause`)).body.code).toBe("ended");
    // The agent holds it in progress again, so it has a live run again, with a fresh lease (review fix 1): it shows
    // in mission control and expires like any claim if the agent never comes back.
    const live = (await api.get("owner", "/v1/runs")).body.live;
    expect(live).toHaveLength(1);
    expect(live[0]).toMatchObject({ task: { ref: t.ref }, state: "working" });
    expect(live[0].id).not.toBe(runId);
    later(121);
    expect(await expireLeases(api.h.db, api.clock.t)).toBe(1);
    expect((await api.get("owner", `/v1/tasks/${t.ref}`)).body.task).toMatchObject({ assigneeAgentKeyId: null, status: "todo" });
  });

  it("runs follow task visibility; viewers read but can't act; agent keys can't use mission control", async () => {
    const orb = await api.project("ORB");
    const priv = await api.project("SEC", { private: true });
    const t = await api.task(orb.id, "Public task");
    const s = await api.task(priv.id, "Private task");
    const key = await mk("Claude · orbit-app", [orb.id, priv.id]);
    const a = await connect(key.key);
    const r1 = (await call(a, "claim_task", { ref: t.ref })).structuredContent.runId;
    await call(a, "claim_task", { ref: s.ref });
    expect((await api.get("owner", "/v1/runs")).body.live).toHaveLength(2);
    expect((await api.get("member", "/v1/runs")).body.live.map((x: { id: string }) => x.id)).toEqual([r1]);
    expect((await api.get("viewer", "/v1/runs")).body.live).toHaveLength(1);
    expect((await api.post("viewer", `/v1/runs/${r1}/pause`)).status).toBe(403);
    const agentGet = await api.app.request("/v1/runs", { headers: { authorization: `Bearer ${key.key}` } }, { incoming: { socket: { remoteAddress: "203.0.113.9" } } });
    expect(agentGet.status).toBe(403);
    expect((await api.get("member", `/v1/tasks/${t.ref}/runs`)).body.runs).toHaveLength(1);
  });

  it("the change feed sends run rows only to readers that ask (include=runs)", async () => {
    const orb = await api.project("ORB");
    const t = await api.task(orb.id, "Feed test");
    const a = await connect((await mk("Claude · orbit-app", [orb.id])).key);
    const runId = (await call(a, "claim_task", { ref: t.ref })).structuredContent.runId;
    await call(a, "report_progress", { ref: t.ref, note: "Working" });
    const plain = (await api.get("owner", "/v1/changes?since=0&limit=500")).body.changes;
    expect(plain.every((c: { entityType: string }) => c.entityType === "task" || c.entityType === "project")).toBe(true);
    const withRuns = (await api.get("owner", "/v1/changes?since=0&limit=500&include=runs")).body.changes;
    const rows = withRuns.filter((c: { entityType: string }) => c.entityType === "run");
    expect(rows.length).toBeGreaterThanOrEqual(2);
    expect(rows.at(-1)).toMatchObject({ entityId: runId, entity: { id: runId, lastNote: "Working", task: { ref: t.ref } } });
  });

  it("the claim lease is an owner setting from 15 minutes to 24 hours", async () => {
    expect((await api.get("member", "/v1/workspace/settings")).body).toEqual({ claimLeaseMinutes: 120 });
    expect((await api.patch("member", "/v1/workspace/settings", { claimLeaseMinutes: 30 })).status).toBe(403);
    expect((await api.patch("owner", "/v1/workspace/settings", { claimLeaseMinutes: 10 })).status).toBe(400);
    expect((await api.patch("owner", "/v1/workspace/settings", { claimLeaseMinutes: 1441 })).status).toBe(400);
    expect((await api.patch("owner", "/v1/workspace/settings", { claimLeaseMinutes: 30 })).body).toEqual({ claimLeaseMinutes: 30 });
    const orb = await api.project("ORB");
    const t = await api.task(orb.id, "Short lease");
    const a = await connect((await mk("Claude · orbit-app", [orb.id])).key);
    expect(text(await call(a, "claim_task", { ref: t.ref }))).toContain("Your claim lasts 30m");
    later(31);
    expect(await expireLeases(api.h.db, api.clock.t)).toBe(1);
    const n = await api.h.db.select().from(taskNotes).where(and(eq(taskNotes.taskId, t.id), eq(taskNotes.kind, "system")));
    expect(n[0]!.body).toBe("Claim by Claude · orbit-app expired after 30m with no activity. Back in the queue.");
  });

  it("a paused run's lease waits; quiet shows after 15 minutes without a call", async () => {
    const orb = await api.project("ORB");
    const t = await api.task(orb.id, "Paused lease");
    const a = await connect((await mk("Claude · orbit-app", [orb.id])).key);
    const runId = (await call(a, "claim_task", { ref: t.ref })).structuredContent.runId;
    await api.post("owner", `/v1/runs/${runId}/pause`);
    later(600);
    expect(await expireLeases(api.h.db, api.clock.t)).toBe(0);
    await api.post("owner", `/v1/runs/${runId}/resume`);
    const [r] = await api.h.db.select().from(agentRuns).where(eq(agentRuns.id, runId));
    expect(r!.leaseExpiresAt.getTime()).toBe(api.clock.t.getTime() + 120 * 60_000);
  });

  it("REST: claim with meta, progress, ask, complete with usage", async () => {
    const orb = await api.project("ORB");
    const t = await api.task(orb.id, "REST agent");
    const key = await mk("Script · orbit-app", [orb.id]);
    const req = (method: string, path: string, body?: unknown) =>
      api.app.request(path, { method, headers: { authorization: `Bearer ${key.key}`, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined }, { incoming: { socket: { remoteAddress: "203.0.113.9" } } });
    const claim = await req("POST", `/v1/tasks/${t.ref}/claim`, { client: "cursor-vscode", repo: "orbit-app" });
    expect(claim.status).toBe(200);
    const runId = (await claim.json()).runId;
    expect((await req("POST", `/v1/tasks/${t.ref}/progress`, { note: "Halfway", branch: "main" })).status).toBe(200);
    expect((await req("POST", `/v1/tasks/${t.ref}/ask`, { question: "Ship today?" })).status).toBe(200);
    await api.post("owner", `/v1/runs/${runId}/answer`, { text: "Yes" });
    expect((await (await req("GET", `/v1/tasks/${t.ref}`)).json()).answer).toMatchObject({ status: "answered", answer: "Yes" });
    expect((await req("POST", `/v1/tasks/${t.ref}/complete`, { usage: { costUsd: 0.12 } })).status).toBe(200);
    const run = (await api.get("owner", `/v1/runs/${runId}`)).body.run;
    expect(run).toMatchObject({ client: "Cursor", repo: "orbit-app", branch: "main", outcome: "done", usage: { costUsd: 0.12 } });
    // Progress without a claim is refused.
    expect((await (await req("POST", `/v1/tasks/${t.ref}/progress`, { note: "x" })).json()).code).toBe("not_claimed");
  });
});

describe("revoking a key", () => {
  it("ends its live runs", async () => {
    const orb = await api.project("ORB");
    const t = await api.task(orb.id, "Revoked mid-run");
    const key = await mk("Claude · orbit-app", [orb.id]);
    const a = await connect(key.key);
    const runId = (await call(a, "claim_task", { ref: t.ref })).structuredContent.runId;
    expect((await api.del("owner", `/v1/agents/${key.keyId}`)).status).toBe(204);
    const mc = (await api.get("owner", "/v1/runs")).body;
    expect(mc.live).toHaveLength(0);
    expect(mc.recent[0]).toMatchObject({ id: runId, outcome: "revoked" });
  });
});

describe("review fixes", () => {
  it("the worker releases an agent-held in-progress task with no live run once it is older than the lease", async () => {
    const orb = await api.project("ORB");
    const t = await api.task(orb.id, "Held without a run");
    const key = await mk("Claude · orbit-app", [orb.id]);
    // A claim as an older api left it (no run), untouched for 3 hours.
    await api.h.db.update(tasks).set({ assigneeAgentKeyId: key.keyId, status: "in_progress", updatedAt: new Date(api.clock.t.getTime() - 3 * 3600_000) }).where(eq(tasks.id, t.id));
    expect(await expireLeases(api.h.db, new Date(api.clock.t.getTime() - 2 * 3600_000))).toBe(0); // not older than the lease yet
    expect(await expireLeases(api.h.db, api.clock.t)).toBe(1);
    expect((await api.get("owner", `/v1/tasks/${t.ref}`)).body.task).toMatchObject({ assigneeAgentKeyId: null, status: "todo" });
    const notes = (await api.get("owner", `/v1/tasks/${t.ref}/notes`)).body.notes;
    expect(notes.at(-1)).toMatchObject({ kind: "system", body: "Claim by Claude · orbit-app expired after 2h with no activity. Back in the queue." });
    // The agent can't undo Jade's expiry to take the task back; a person can.
    const [row] = await api.h.db.select().from(activity).where(and(eq(activity.entityType, "note"), eq(activity.entityId, notes.at(-1).id)));
    const undo = await api.app.request(`/v1/undo/${row!.groupId}`, { method: "POST", headers: { authorization: `Bearer ${key.key}`, "content-type": "application/json" }, body: "{}" }, { incoming: { socket: { remoteAddress: "203.0.113.9" } } });
    expect(undo.status).toBe(403);
    expect((await api.post("owner", `/v1/undo/${row!.groupId}`)).status).toBe(200);
  });

  it("loops: nothing counts while paused or waiting on you, and refused calls never count", async () => {
    const orb = await api.project("ORB");
    const t = await api.task(orb.id, "Polite agent");
    const a = await connect((await mk("Claude · orbit-app", [orb.id])).key);
    const runId = (await call(a, "claim_task", { ref: t.ref })).structuredContent.runId;
    const flag = async () => (await api.get("owner", `/v1/runs/${runId}`)).body.run.loopFlag;
    await api.post("owner", `/v1/runs/${runId}/pause`);
    for (let i = 0; i < 6; i++) expect((await call(a, "add_note_to_task", { ref: t.ref, text: "still here" })).structuredContent.paused).toBe(true);
    await api.post("owner", `/v1/runs/${runId}/resume`);
    await call(a, "ask_human", { ref: t.ref, question: "Which branch?" });
    for (let i = 0; i < 6; i++) await call(a, "report_progress", { ref: t.ref, note: "waiting for the answer" });
    expect(await flag()).toBeNull();
  });

  it("Undo of an answer takes it back while the agent hasn't read it; once read it is refused; Redo gives it back", async () => {
    const orb = await api.project("ORB");
    const t = await api.task(orb.id, "Pick the colour");
    const a = await connect((await mk("Claude · orbit-app", [orb.id])).key);
    const runId = (await call(a, "claim_task", { ref: t.ref })).structuredContent.runId;
    await call(a, "ask_human", { ref: t.ref, question: "Ink or stone?" });
    const ans = await api.post("owner", `/v1/runs/${runId}/answer`, { text: "Stone" });
    const undo = await api.post("owner", `/v1/undo/${ans.body.groupId}`);
    expect(undo.status).toBe(200);
    expect((await api.get("owner", `/v1/runs/${runId}`)).body.run).toMatchObject({ state: "waiting_on_you", answer: null, answeredAt: null });
    expect((await call(a, "get_task", { ref: t.ref, memory: false })).structuredContent.answer).toMatchObject({ status: "waiting" });
    // Redo gives the answer back.
    expect((await api.post("owner", `/v1/undo/${undo.body.groupId}`)).status).toBe(200);
    expect((await api.get("owner", `/v1/runs/${runId}`)).body.run).toMatchObject({ state: "working", answer: "Stone" });
    // Once the agent has read it, Undo is refused.
    expect((await call(a, "get_task", { ref: t.ref, memory: false })).structuredContent.answer).toMatchObject({ status: "answered", answer: "Stone" });
    const ans2 = await api.post("owner", `/v1/runs/${runId}/answer`, { text: "x" });
    expect(ans2.body.code).toBe("no_question");
    const notes = (await api.get("owner", `/v1/tasks/${t.ref}/notes`)).body.notes;
    const [row] = await api.h.db.select().from(activity).where(and(eq(activity.entityType, "note"), eq(activity.entityId, notes.at(-1).id), eq(activity.action, "restore")));
    const refused = await api.post("owner", `/v1/undo/${row!.groupId}`);
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ error: "conflict", code: "answer_seen" });
  });

  it("Undo run takes the run out of the Done count; REST /ops and /undo respect a pause; ambiguous writes aren't tagged", async () => {
    const orb = await api.project("ORB");
    const t = await api.task(orb.id, "Small fix");
    const key = await mk("Claude · orbit-app", [orb.id]);
    const a = await connect(key.key);
    const runId = (await call(a, "claim_task", { ref: t.ref })).structuredContent.runId;
    await call(a, "complete_task", { ref: t.ref });
    const before = (await api.get("owner", "/v1/runs/stats")).body.agents[0];
    expect(before).toMatchObject({ done: 1 });
    expect((await api.post("owner", `/v1/runs/${runId}/undo`)).status).toBe(200);
    expect((await api.get("owner", `/v1/runs/${runId}`)).body.run.outcome).toBe("undone");
    expect((await api.get("owner", "/v1/runs/stats")).body.agents[0]).toMatchObject({ runs: 1, done: 0 });
    // No phantom run: undoing the completion before the claim never gave the task back to the agent for a moment.
    const onTask = await api.h.db.select().from(agentRuns).where(eq(agentRuns.taskId, t.id));
    expect(onTask.map((r) => [r.id, r.outcome])).toEqual([[runId, "undone"]]);
    expect((await api.get("owner", "/v1/runs")).body.recent.map((r: { id: string }) => r.id)).toEqual([runId]);

    // Pause: /v1/ops and /v1/undo refuse the agent's changes to that task too.
    const t2 = await api.task(orb.id, "Paused over REST");
    const r2 = (await call(a, "claim_task", { ref: t2.ref })).structuredContent;
    const edit = await call(a, "update_task", { ref: t2.ref, title: "Renamed" });
    await api.post("owner", `/v1/runs/${r2.runId}/pause`);
    const req = (path: string, body: unknown) =>
      api.app.request(path, { method: "POST", headers: { authorization: `Bearer ${key.key}`, "content-type": "application/json" }, body: JSON.stringify(body) }, { incoming: { socket: { remoteAddress: "203.0.113.9" } } });
    const ops = await req("/v1/ops", { ops: [{ op: "task.update", id: t2.id, patch: { title: "Sneaky" } }] });
    expect(ops.status).toBe(409);
    expect((await ops.json()).code).toBe("paused");
    expect((await (await req(`/v1/undo/${edit.structuredContent.groupId}`, {})).json()).code).toBe("paused");
    await api.post("owner", `/v1/runs/${r2.runId}/resume`);

    // Two live runs: a write about no task belongs to neither (ambiguous); one about a task, to that task's run.
    const t3 = await api.task(orb.id, "Second claim");
    await call(a, "claim_task", { ref: t3.ref });
    const created = (await call(a, "create_task", { projectKey: "ORB", title: "Follow-up" })).structuredContent;
    const [c] = await api.h.db.select().from(activity).where(eq(activity.groupId, created.groupId));
    expect(c!.runId).toBeNull();
    const noted = (await call(a, "add_note_to_task", { ref: t3.ref, text: "On it" })).structuredContent;
    const [n] = await api.h.db.select().from(activity).where(eq(activity.groupId, noted.groupId));
    const [r3] = await api.h.db.select().from(agentRuns).where(and(eq(agentRuns.taskId, t3.id), isNull(agentRuns.endedAt)));
    expect(n!.runId).toBe(r3!.id);

    // A task the agent creates for itself in progress gets its own run, and the create belongs to it; so does moving
    // its own to-do task to in progress without claim_task.
    const self = await api.post("owner", "/v1/tasks", { projectId: orb.id, title: "Assigned to the agent", assigneeAgentKeyId: key.keyId });
    const moved = (await call(a, "update_task", { ref: self.body.results[0].ref, status: "in_progress" })).structuredContent;
    const [mr] = await api.h.db.select().from(agentRuns).where(and(eq(agentRuns.taskId, self.body.results[0].id), isNull(agentRuns.endedAt)));
    const [mrow] = await api.h.db.select().from(activity).where(and(eq(activity.groupId, moved.groupId), eq(activity.entityType, "task")));
    expect(mrow!.runId).toBe(mr!.id);
    const own = await api.app.request("/v1/ops", { method: "POST", headers: { authorization: `Bearer ${key.key}`, "content-type": "application/json" }, body: JSON.stringify({ ops: [{ op: "task.create", projectId: orb.id, title: "Started myself", status: "in_progress", assigneeAgentKeyId: key.keyId }] }) }, { incoming: { socket: { remoteAddress: "203.0.113.9" } } });
    const ownBody = await own.json();
    const [or] = await api.h.db.select().from(agentRuns).where(and(eq(agentRuns.taskId, ownBody.results[0].id), isNull(agentRuns.endedAt)));
    const [orow] = await api.h.db.select().from(activity).where(and(eq(activity.groupId, ownBody.groupId), eq(activity.entityType, "task")));
    expect(orow!.runId).toBe(or!.id);
  });

  it("the run-less sweep spares a key that is still making requests: it gets a run instead", async () => {
    const orb = await api.project("ORB");
    const t = await api.task(orb.id, "Held without a run, agent still around");
    const key = await mk("Claude · orbit-app", [orb.id]);
    await api.h.db.update(tasks).set({ assigneeAgentKeyId: key.keyId, status: "in_progress", updatedAt: new Date(api.clock.t.getTime() - 3 * 3600_000) }).where(eq(tasks.id, t.id));
    await api.h.db.update(agentKeys).set({ lastUsedAt: new Date(api.clock.t.getTime() - 10 * 60_000) }).where(eq(agentKeys.keyId, key.keyId));
    expect(await expireLeases(api.h.db, api.clock.t)).toBe(0);
    expect((await api.get("owner", `/v1/tasks/${t.ref}`)).body.task).toMatchObject({ assigneeAgentKeyId: key.keyId, status: "in_progress" });
    const live = (await api.get("owner", "/v1/runs")).body.live;
    expect(live).toMatchObject([{ task: { ref: t.ref }, state: "working" }]);
    const events = (await api.get("owner", `/v1/runs/${live[0].id}`)).body.events;
    expect(events[0]).toMatchObject({ kind: "claim", data: { restored: true }, actor: { type: "agent", name: "Claude · orbit-app" } });
  });
});
