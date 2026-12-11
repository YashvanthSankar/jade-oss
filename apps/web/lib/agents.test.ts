import type { Task } from "@jade/core";
import { describe, expect, it } from "vitest";
import type { Change } from "./api";
import { AGENT_WORKING_MS, CLAUDE_MD_SNIPPET, accessLabel, agentVerb, ago, apiOrigin, canSeeLabel, eventFromChange, eventsFromServer, mergeEvents, pushEvent, setupSnippets, snippetProjectKey, workingAgentName, workingAgents } from "./agents";
import { project, task } from "./test-fixtures";

const uns = project({ key: "UNS" });
const NOW = Date.parse("2026-12-09T10:00:00.000Z");
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();

describe("agent verbs", () => {
  it("names creates, deletes, restores, completions, moves and edits", () => {
    expect(agentVerb("create", "todo")).toBe("Added");
    expect(agentVerb("delete", null)).toBe("Deleted");
    expect(agentVerb("restore", null)).toBe("Restored");
    expect(agentVerb("update", "done")).toBe("Completed");
    expect(agentVerb("update", "blocked")).toBe("Moved to Blocked");
    expect(agentVerb("update", null)).toBe("Edited");
  });
});

describe("events from GET /v1/agents and the live feed", () => {
  it("server rows: tasks only, newest first, verb from the status change", () => {
    const ev = eventsFromServer([
      { at: iso(60_000), action: "update", entityType: "task", fields: ["title"], status: null, ref: "UNS-2", title: "B" },
      { at: iso(10_000), action: "update", entityType: "task", fields: ["status"], status: "done", ref: "UNS-1", title: "A" },
      { at: iso(5_000), action: "create", entityType: "project", fields: [], status: null, ref: null, title: null },
    ]);
    expect(ev.map((e) => [e.verb, e.ref])).toEqual([
      ["Completed", "UNS-1"],
      ["Edited", "UNS-2"],
    ]);
  });

  it("a feed row by an agent becomes an event; people's rows don't", () => {
    const before = task(uns, { status: "in_progress", title: "Ship it" });
    const after: Task = { ...before, status: "done" };
    const row = (actor: Change["actor"], entity: Task = after): Change => ({
      activityId: 1,
      groupId: "g",
      undoOf: null,
      actor,
      entityType: "task",
      entityId: before.id,
      action: "update",
      entity,
      createdAt: iso(1000),
    });
    expect(eventFromChange(row({ type: "agent", id: "k1" }), before)).toEqual({ keyId: "k1", event: { at: NOW - 1000, verb: "Completed", ref: before.ref, title: "Ship it" } });
    expect(eventFromChange(row({ type: "agent", id: "k1" }, { ...before, title: "Renamed" }), before)!.event.verb).toBe("Edited");
    expect(eventFromChange(row({ type: "user", id: "u" }), before)).toBeNull();
    expect(eventFromChange(row({ type: "ai", id: "u" }), before)).toBeNull();
  });

  it("push and merge keep newest first, drop duplicates and cap at 5", () => {
    let list = pushEvent(undefined, { at: 1, verb: "Added", ref: "UNS-1", title: null });
    list = pushEvent(list, { at: 1, verb: "Added", ref: "UNS-1", title: null });
    expect(list).toHaveLength(1);
    list = mergeEvents(list, [2, 3, 4, 5, 6, 7].map((at) => ({ at, verb: "Edited", ref: `UNS-${at}`, title: null })));
    expect(list.map((e) => e.at)).toEqual([7, 6, 5, 4, 3]);
  });
});

describe("workingAgents (a write in the last 5 minutes)", () => {
  const ev = (msAgo: number, ref = "UNS-1") => ({ at: NOW - msAgo, verb: "Edited", ref, title: null });
  it("counts only keys whose latest write is under 5 minutes old, newest first, never revoked keys", () => {
    const events = {
      a: [ev(4 * 60_000)],
      b: [ev(30_000)],
      c: [ev(AGENT_WORKING_MS)],
      d: [ev(1000)],
      e: [],
    };
    const w = workingAgents(events, { a: "Claude", b: "Codex", d: "Old bot" }, NOW, new Set(["d"]));
    expect(w.map((x) => [x.keyId, x.name])).toEqual([
      ["b", "Codex"],
      ["a", "Claude"],
    ]);
    expect(workingAgents({ z: [ev(10)] }, {}, NOW)[0]!.name).toBe("An agent");
    // Time passing ends "working" without any new event.
    expect(workingAgents(events, {}, NOW + 5 * 60_000)).toEqual([]);
  });
});

describe("words and snippets", () => {
  it("ago", () => {
    expect(ago(null, NOW)).toBe("Never");
    expect(ago(NOW - 20_000, NOW)).toBe("Just now");
    expect(ago(iso(4 * 60_000), NOW)).toBe("4 min ago");
    expect(ago(NOW - 3 * 3600_000, NOW)).toBe("3 h ago");
    expect(ago(NOW - 26 * 3600_000, NOW)).toBe("Yesterday");
    expect(ago(NOW - 5 * 86400_000, NOW)).toBe("5 days ago");
  });
  it("access labels", () => {
    expect(accessLabel(["tasks:read", "tasks:write"])).toBe("Read and write");
    expect(accessLabel(["tasks:read"])).toBe("Read only");
  });
  it("the origin agents use, and the Claude Code and curl lines", () => {
    expect(apiOrigin({ origin: "http://localhost:3000" }, undefined)).toBe("http://localhost:3000/api");
    expect(apiOrigin({ origin: "http://localhost:3000" }, "https://api.example.com/")).toBe("https://api.example.com");
    const s = setupSnippets("https://x.test/api", "jade_live_abc_def", "ORB");
    expect(s.claude).toBe('claude mcp add --transport http jade https://x.test/api/mcp --header "Authorization: Bearer jade_live_abc_def"');
    expect(s.curl).toContain("curl -X POST https://x.test/api/v1/tasks");
    // A readable project key the key can reach, never a uuid (Ruling 47).
    expect(s.curl).toContain(`-d '{"projectKey":"ORB","title":"Hello from my agent"}'`);
    expect(s.curl).not.toContain("projectId");
    expect(setupSnippets("https://x.test/api", "k", undefined).curl).toContain('"projectKey":"<project key>"');
    // A read-only key gets a read example: it can't add tasks.
    const r = setupSnippets("https://x.test/api", "jade_live_abc_def", "ORB", ["tasks:read"]);
    expect(r.curl).toBe('curl https://x.test/api/v1/tasks \\\n  -H "Authorization: Bearer jade_live_abc_def"');
    expect(r.curl).not.toContain("POST");
  });
});

describe("what a key can see (Ruling 47)", () => {
  const k = { allProjects: false, createdBy: "me", revokedAt: null };
  it("lists the keys of the projects it reaches right now", () => {
    expect(canSeeLabel({ ...k, canSee: [{ id: "a", key: "ORB" }, { id: "b", key: "LUM" }] })).toBe("Can see: ORB, LUM");
    expect(canSeeLabel({ ...k, canSee: [] })).toBe("Can see no projects");
    expect(canSeeLabel({ ...k, canSee: [], revokedAt: "2026-12-09T10:00:00Z" })).toBe("Can see nothing (revoked)");
  });
  it("a key for all projects says so, in the reader's words (Task 17b)", () => {
    const all = { ...k, allProjects: true, canSee: [{ id: "a", key: "ORB" }] };
    expect(canSeeLabel(all, "me")).toBe("Can see: all your projects");
    expect(canSeeLabel(all)).toBe("Can see: all your projects");
    expect(canSeeLabel(all, "owner")).toBe("Can see: all its creator's projects");
    expect(canSeeLabel({ ...all, revokedAt: "2026-12-09T10:00:00Z" }, "me")).toBe("Can see nothing (revoked)");
  });
  it("the curl example names a real project before the Inbox", () => {
    expect(snippetProjectKey([{ id: "i", key: "INB" }, { id: "a", key: "ORB" }])).toBe("ORB");
    expect(snippetProjectKey([{ id: "i", key: "INB" }])).toBe("INB");
    expect(snippetProjectKey([])).toBeUndefined();
  });
});

describe("agents take tasks (Ruling 42)", () => {
  it("'is working' comes from the task: in progress and held by a live agent that reaches the project", () => {
    const names = { k1: "Claude", k2: "Codex" };
    const live = [
      { keyId: "k1", projectIds: ["p1"] },
      { keyId: "zz", projectIds: ["p1"] },
    ];
    const w = (status: Task["status"], assigneeAgentKeyId: string | null, projectId = "p1") => workingAgentName({ status, assigneeAgentKeyId, projectId }, names, live);
    expect(w("in_progress", "k1")).toBe("Claude");
    expect(w("in_progress", "zz")).toBe("An agent");
    expect(w("todo", "k1")).toBeNull();
    expect(w("in_progress", null)).toBeNull();
    // Revoked (not in the live list) or no longer reaching the project: hidden (Ruling 46).
    expect(w("in_progress", "k2")).toBeNull();
    expect(w("in_progress", "k1", "p2")).toBeNull();
  });

  it("claims and releases read as Claimed / Released, from the feed and from the server", () => {
    const before = task(uns, { status: "todo", assigneeAgentKeyId: null });
    const claimed = { ...before, status: "in_progress" as const, assigneeAgentKeyId: "k1" };
    const row = (entity: Task): Change => ({ activityId: 1, groupId: "g", undoOf: null, actor: { type: "agent", id: "k1" }, entityType: "task", entityId: before.id, action: "update", createdAt: iso(0), entity });
    expect(eventFromChange(row(claimed), before)!.event.verb).toBe("Claimed");
    expect(eventFromChange(row({ ...claimed, status: "todo", assigneeAgentKeyId: null }), claimed)!.event.verb).toBe("Released");
    expect(eventFromChange(row({ ...claimed, status: "done" }), claimed)!.event.verb).toBe("Completed");
    const server = (fields: string[], status: string | null) => eventsFromServer([{ at: iso(0), action: "update", entityType: "task", fields, status, ref: "UNS-1", title: "T" }])[0]!.verb;
    expect(server(["assigneeAgentKeyId", "status"], "in_progress")).toBe("Claimed");
    expect(server(["assigneeAgentKeyId", "status", "description"], "todo")).toBe("Released");
    expect(server(["status"], "in_progress")).toBe("Moved to In progress");
  });

  it("the CLAUDE.md snippet is short, names the MCP server and only tools that exist", () => {
    expect(CLAUDE_MD_SNIPPET).toMatch(/^## Jade\n/);
    expect(CLAUDE_MD_SNIPPET).toContain("MCP server `jade`");
    const tools = [...new Set([...CLAUDE_MD_SNIPPET.matchAll(/`([a-z_]+)`/g)].map((m) => m[1]).filter((x) => x !== "jade" && x !== "claimed"))];
    expect(tools).toEqual(["next_task", "claim_task", "report_progress", "add_note_to_task", "checkpoint", "ask_human", "get_task", "remember", "complete_task", "release_task", "create_task"]);
    // Task 25: obey a pause (the exact words the server sends start the same way).
    expect(CLAUDE_MD_SNIPPET).toContain("If any call answers `paused: stop work on …`, stop work on that task at once");
    // Task 24: checkpoint early and often, remember what the next agent needs, never write secrets.
    expect(CLAUDE_MD_SNIPPET).toContain("as soon as you sense a limit, compaction or the end of the session");
    expect(CLAUDE_MD_SNIPPET).toContain("Never write keys, tokens or passwords into Jade");
    expect(CLAUDE_MD_SNIPPET.split("\n").length).toBeLessThan(16);
    // Scoped (Ruling 46): only when asked or idle; claim what you'll do now; retry on claimed; leave nothing held.
    expect(CLAUDE_MD_SNIPPET).toContain("when you're asked to work on Jade tasks, or when you have no other instruction");
    expect(CLAUDE_MD_SNIPPET).toContain("Claim only what you'll work on now");
    expect(CLAUDE_MD_SNIPPET).toMatch(/fails with `claimed`.*call `next_task` again/);
    expect(CLAUDE_MD_SNIPPET).toContain("Before the session ends, complete or release every task you claimed");
    expect(CLAUDE_MD_SNIPPET).not.toMatch(/jade_live_|Bearer/);
  });
});

describe("clientSnippet (Settings → Agents & keys first run)", () => {
  it("is the docs' setup for each client, with the key in", async () => {
    const { clientSnippet } = await import("./agents");
    const o = "https://jade.example.com/api";
    expect(clientSnippet("claude", o, "jade_live_x").text).toBe('claude mcp add --transport http jade https://jade.example.com/api/mcp --header "Authorization: Bearer jade_live_x"');
    expect(JSON.parse(clientSnippet("cursor", o, "jade_live_x").text)).toEqual({ mcpServers: { jade: { url: `${o}/mcp`, headers: { Authorization: "Bearer jade_live_x" } } } });
    expect(clientSnippet("codex", o, "jade_live_x").text).toContain('bearer_token_env_var = "JADE_KEY"');
    expect(clientSnippet("codex", o, "jade_live_x").text).toContain('export JADE_KEY="jade_live_x"');
    expect(clientSnippet("other", o, "k").text).toContain(`${o}/mcp`);
    // Never a command that doesn't exist.
    for (const c of ["claude", "cursor", "codex", "other"] as const) expect(clientSnippet(c, o, "k").text).not.toContain("npx jade");
  });
});
