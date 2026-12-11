import type { Status, Task } from "@jade/core";
import type { AgentAction, AgentKeyView, Change } from "./api";
import { INBOX_KEY } from "./derive";
import { STATUS_LABEL } from "./labels";

/**
 * "Agents working": who wrote what, and when. An agent counts as working while its latest write is less
 * than AGENT_WORKING_MS old (Ruling 35). Events come from GET /v1/agents (each key's last writes, so a
 * reload still knows) and then from the live feed.
 */

export const AGENT_WORKING_MS = 5 * 60_000;
/** Events kept per key (the card's trail shows three). */
export const AGENT_EVENTS_KEPT = 5;

export interface AgentEvent {
  at: number;
  /** "Completed", "Added", "Moved to Blocked", "Edited", … */
  verb: string;
  ref: string | null;
  title: string | null;
}

/**
 * The verb for one write: a claim or release (the agent took or handed back the task, Ruling 42), a
 * status change says where it went; anything else is an edit.
 */
export function agentVerb(action: AgentAction["action"], statusAfter: string | null, take: "claimed" | "released" | null = null): string {
  if (action === "create") return "Added";
  if (action === "delete") return "Deleted";
  if (action === "restore") return "Restored";
  if (take === "claimed") return "Claimed";
  if (take === "released") return "Released";
  if (statusAfter === "done") return "Completed";
  if (statusAfter && statusAfter in STATUS_LABEL) return `Moved to ${STATUS_LABEL[statusAfter as Status]}`;
  return "Edited";
}

/** A key's latest writes as the server lists them. */
export function eventsFromServer(recent: AgentAction[]): AgentEvent[] {
  return recent
    .filter((r) => r.entityType === "task")
    .map((r) => {
      const status = r.action === "update" ? r.status : null;
      // A claim sets the assignee and in progress; a release clears it and goes back to to do.
      const take = r.fields.includes("assigneeAgentKeyId") ? (status === "in_progress" ? "claimed" : status === "todo" ? "released" : null) : null;
      return { at: Date.parse(r.at), verb: agentVerb(r.action, status, take), ref: r.ref, title: r.title };
    })
    .filter((e) => Number.isFinite(e.at))
    .sort((a, b) => b.at - a.at)
    .slice(0, AGENT_EVENTS_KEPT);
}

/** One feed row by an agent, given the task as it was before (null if unknown). Null for non-agent rows. */
export function eventFromChange(c: Change, before: Task | undefined): { keyId: string; event: AgentEvent } | null {
  if (c.actor.type !== "agent" || !c.actor.id || c.entityType !== "task") return null;
  const t = c.entity && "ref" in c.entity ? (c.entity as Task) : null;
  const statusAfter = c.action === "update" && t && before && before.status !== t.status ? t.status : null;
  const moved = c.action === "update" && t && before && before.assigneeAgentKeyId !== t.assigneeAgentKeyId;
  const take = moved ? (t.assigneeAgentKeyId === c.actor.id ? "claimed" : before.assigneeAgentKeyId === c.actor.id ? "released" : null) : null;
  const at = Date.parse(c.createdAt);
  return {
    keyId: c.actor.id,
    event: { at: Number.isFinite(at) ? at : Date.now(), verb: agentVerb(c.action, statusAfter, take), ref: t?.ref ?? before?.ref ?? null, title: t?.title ?? before?.title ?? null },
  };
}

/** Adds an event to a key's list: newest first, no duplicates, at most AGENT_EVENTS_KEPT. */
export function pushEvent(list: AgentEvent[] | undefined, e: AgentEvent): AgentEvent[] {
  const same = (x: AgentEvent) => x.at === e.at && x.ref === e.ref && x.verb === e.verb;
  if (list?.some(same)) return list;
  return [e, ...(list ?? [])].sort((a, b) => b.at - a.at).slice(0, AGENT_EVENTS_KEPT);
}

/** Merges server events into what the feed already gave us. */
export function mergeEvents(have: AgentEvent[] | undefined, incoming: AgentEvent[]): AgentEvent[] {
  let out = have ?? [];
  for (const e of incoming) out = pushEvent(out, e);
  return out;
}

export interface WorkingAgent {
  keyId: string;
  name: string;
  latest: AgentEvent;
  events: AgentEvent[];
}

/**
 * Agents whose latest write is under 5 minutes old, most recent first. Revoked keys never count; a key
 * this reader can't list (viewers) shows as "An agent".
 */
export function workingAgents(
  events: Record<string, AgentEvent[]>,
  names: Record<string, string>,
  now: number,
  revoked: ReadonlySet<string> = new Set(),
): WorkingAgent[] {
  const out: WorkingAgent[] = [];
  for (const [keyId, list] of Object.entries(events)) {
    const latest = list[0];
    if (!latest || revoked.has(keyId) || now - latest.at >= AGENT_WORKING_MS) continue;
    out.push({ keyId, name: names[keyId] ?? "An agent", latest, events: list });
  }
  return out.sort((a, b) => b.latest.at - a.latest.at);
}

/** "Just now", "4 min ago", "2 h ago", "3 days ago", or "Never". */
export function ago(at: number | string | null, now: number): string {
  if (at === null) return "Never";
  const t = typeof at === "number" ? at : Date.parse(at);
  if (!Number.isFinite(t)) return "Never";
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return "Just now";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.floor(h / 24);
  return d === 1 ? "Yesterday" : `${d} days ago`;
}

/** The access a key's scopes give, in words. */
export function accessLabel(scopes: AgentKeyView["scopes"]): string {
  const read = scopes.includes("tasks:read");
  const write = scopes.includes("tasks:write");
  if (read && write) return "Read and write";
  if (write) return "Write only";
  if (read) return "Read only";
  return "No task access";
}

/**
 * "Can see: ORB, LUM" for a key row: the keys of the projects it reaches right now. A key for all projects
 * (Task 17b) says so, in the words of whoever reads it: "all your projects" for its creator.
 */
export function canSeeLabel(k: Pick<AgentKeyView, "canSee" | "revokedAt" | "allProjects" | "createdBy">, meId?: string | null): string {
  if (k.revokedAt) return "Can see nothing (revoked)";
  if (k.allProjects) return !meId || k.createdBy === meId ? "Can see: all your projects" : "Can see: all its creator's projects";
  return k.canSee.length ? `Can see: ${k.canSee.map((p) => p.key).join(", ")}` : "Can see no projects";
}

/** The project the curl example names: the first one the key reaches that isn't the Inbox, else the Inbox. */
export function snippetProjectKey(canSee: AgentKeyView["canSee"]): string | undefined {
  return (canSee.find((p) => p.key !== INBOX_KEY) ?? canSee[0])?.key;
}

/** Where agents reach the API: NEXT_PUBLIC_API_URL when set, else this origin's /api proxy. */
export function apiOrigin(location: { origin: string }, env: string | undefined = process.env.NEXT_PUBLIC_API_URL): string {
  const v = env?.trim().replace(/\/+$/, "");
  return v ? v : `${location.origin}/api`;
}

/**
 * The one-time setup snippets shown with a new key. The curl example names its project by the readable key
 * ("ORB") of a project the key can reach right now, never by a uuid (Ruling 47).
 */
export function setupSnippets(origin: string, key: string, projectKey: string | undefined, scopes: AgentKeyView["scopes"] = ["tasks:read", "tasks:write"]) {
  const claude = `claude mcp add --transport http jade ${origin}/mcp --header "Authorization: Bearer ${key}"`;
  // A key that can't write gets an example it can actually run: list its tasks.
  if (!scopes.includes("tasks:write")) return { claude, curl: `curl ${origin}/v1/tasks \\\n  -H "Authorization: Bearer ${key}"` };
  return {
    claude,
    curl:
      `curl -X POST ${origin}/v1/tasks \\\n` +
      `  -H "Authorization: Bearer ${key}" \\\n` +
      `  -H "content-type: application/json" \\\n` +
      `  -d '${JSON.stringify({ projectKey: projectKey ?? "<project key>", title: "Hello from my agent" })}'`,
  };
}

/**
 * What to paste into a repo's CLAUDE.md so its Claude Code session works from Jade (Ruling 42):
 * take the next task, claim it, read the memory and checkpoint, note and checkpoint progress, remember what the
 * next agent needs (Task 24), finish or hand it back. No key in it: the key lives in the `claude mcp add` command.
 */
export const CLAUDE_MD_SNIPPET = `## Jade

This repo's tasks and project memory live in Jade (MCP server \`jade\`). Work from it when you're asked to work on Jade tasks, or when you have no other instruction.

- Call \`next_task\`. Before you start on the task it gives you, call \`claim_task\` with its ref (and your repo and branch). Claim only what you'll work on now.
- If the claim fails with \`claimed\`, another agent has it: call \`next_task\` again.
- Read the project memory and the last checkpoint that come with the task: follow the rules, and continue from "Next" without redoing "Done".
- As you work, say what you're doing with \`report_progress\` and add notes worth keeping with \`add_note_to_task\`. Call \`checkpoint\` (done, next) after each meaningful step, and as soon as you sense a limit, compaction or the end of the session.
- If you need a person's decision, call \`ask_human\`; the answer comes back on \`get_task\`.
- If any call answers \`paused: stop work on …\`, stop work on that task at once and make no more changes to it. Call \`get_task\` later to check; continue only when it no longer says paused.
- When you learn something the next agent would need (a gotcha, where something is, a decision and why), save it with \`remember\`. Never write keys, tokens or passwords into Jade.
- When it's done, add a note with the PR link, then call \`complete_task\`. If you get stuck, call \`checkpoint\`, then \`release_task\` with a note saying why.
- Before the session ends, complete or release every task you claimed.
- Put follow-up work in new tasks with \`create_task\` instead of doing it unasked.
`;

/**
 * "Claude is working" (Ruling 42): the assigned agent's name while the task is in progress. It comes
 * from the task itself (not the live feed), so it is still there after a reload. Hidden when the holder
 * no longer counts (Ruling 46): its key is revoked or can't reach the task's project, i.e. it is not
 * among the `live` agents (GET /v1/agents/assignable). Null otherwise.
 */
export function workingAgentName(
  task: Pick<Task, "status" | "assigneeAgentKeyId" | "projectId">,
  names: Record<string, string>,
  live: { keyId: string; projectIds: string[] }[],
): string | null {
  if (task.status !== "in_progress" || !task.assigneeAgentKeyId) return null;
  const holder = live.find((a) => a.keyId === task.assigneeAgentKeyId);
  if (!holder?.projectIds.includes(task.projectId)) return null;
  return names[task.assigneeAgentKeyId] ?? "An agent";
}

/** The clients the first-run picker offers (docs/agents.md: "Connect your agents"). */
export const CLIENTS = [
  { id: "claude", label: "Claude Code" },
  { id: "codex", label: "Codex" },
  { id: "cursor", label: "Cursor" },
  { id: "other", label: "Other MCP" },
] as const;
export type ClientId = (typeof CLIENTS)[number]["id"];

/**
 * The real setup for one client, from docs/agents.md, with the key filled in (or a placeholder before there is one).
 * `where` says where it goes; `lang` is for the code frame. Every client talks to the same MCP endpoint.
 */
export function clientSnippet(client: ClientId, origin: string, key: string): { where: string; text: string; lang: "bash" | "json" | "toml" } {
  const url = `${origin}/mcp`;
  switch (client) {
    case "claude":
      return { where: "Run in the repo", lang: "bash", text: `claude mcp add --transport http jade ${url} --header "Authorization: Bearer ${key}"` };
    case "cursor":
      return {
        where: "Add to ~/.cursor/mcp.json",
        lang: "json",
        text: JSON.stringify({ mcpServers: { jade: { url, headers: { Authorization: `Bearer ${key}` } } } }, null, 2),
      };
    case "codex":
      return { where: "Add to ~/.codex/config.toml, then set JADE_KEY in your shell", lang: "toml", text: `[mcp_servers.jade]\nurl = "${url}"\nbearer_token_env_var = "JADE_KEY"\n\n# in your shell:\nexport JADE_KEY="${key}"` };
    default:
      return { where: "Any MCP client (streamable HTTP)", lang: "bash", text: `URL     ${url}\nHeader  Authorization: Bearer ${key}` };
  }
}
