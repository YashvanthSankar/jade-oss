import type { Project, Task } from "@jade/core";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { eventFromChange, eventsFromServer, mergeEvents, pushEvent, type AgentEvent } from "./agents";
import { tasksForProject, type AgentKeyView, type AssignableAgent, type Bootstrap, type Change, type Me, type Role, type RunView, type Workspace } from "./api";
import { putRun, type RunLists, sortLive } from "./runs";

/**
 * One local, not-yet-confirmed change to one task (Ruling 30). Overlays sit on top of the server's
 * state (`base`) until the write's own response lands, so the change feed can never briefly revert
 * a local change: feed rows update `base`, and `tasks` = base with every pending overlay applied.
 */
export type Overlay =
  | { wid: number; kind: "create"; task: Task }
  | { wid: number; kind: "patch"; patch: Partial<Task> }
  | { wid: number; kind: "delete" };

/** An agent's latest change to a task, seen on the live feed (for "Claude is editing"). */
export interface AgentTouch {
  keyId: string | null;
  at: number;
}

export interface JadeState {
  me: Me | null;
  workspace: Workspace | null;
  role: Role | null;
  projects: Record<string, Project>;
  /** What the UI shows: the server's tasks with pending local changes on top. */
  tasks: Record<string, Task>;
  /** The server's tasks, as of the last bootstrap, feed row or write response. */
  base: Record<string, Task>;
  /** Pending local changes, keyed by task id (a temporary id for a task being created). */
  overlays: Record<string, Overlay[]>;
  /** A created task's server id → the temporary id it was shown under (keeps React keys stable). */
  aliases: Record<string, string>;
  /** Temporary id → server id, once a create lands. */
  resolved: Record<string, string>;
  /**
   * Server ids that arrived on the feed while a matching local create was still pending. They stay
   * hidden until that create's response says whether they are the same task, so a quick-added task
   * never shows twice.
   */
  shadowed: Record<string, true>;
  agentTouches: Record<string, AgentTouch>;
  /** Agent key names by keyId, from both key lists below (names are kept once seen, revoked keys included). */
  agents: Record<string, string>;
  /** Agents a task can be given to (GET /v1/agents/assignable): the drawer's assignee picker. */
  assignable: AssignableAgent[];
  /** The keys this person can manage (GET /v1/agents), or null before they load or when not allowed. */
  agentKeys: AgentKeyView[] | null;
  /** Each agent key's latest writes, newest first: seeded from GET /v1/agents, then from the live feed. */
  agentEvents: Record<string, AgentEvent[]>;
  /**
   * When each task we saw trashed (or leave our view) was last changed. A row for it that is not newer
   * (an edit still in flight from before the delete) is ignored, so it can't bring the task back.
   */
  tombs: Record<string, string>;
  lastActivityId: number;
  /** True once the first bootstrap has landed. */
  ready: boolean;
  /**
   * Bumped on every project-memory change on the feed (Task 24). The Memory view and the Needs review count
   * refetch when it moves; memory entries themselves are not kept here.
   */
  memoryRev: number;
  /** Per task: bumped on every change to its timeline (notes, checkpoints), so an open drawer refetches. */
  noteRev: Record<string, number>;
  /** Entries waiting for a person (GET /v1/memory/review), for the sidebar count; null before it loads. */
  reviewCount: number | null;
  /**
   * Agent runs (Task 25): live ones and those that ended in the last day, from GET /v1/runs, then kept current by
   * the feed's run rows. Null before the first load.
   */
  runs: RunLists | null;
  /** Per task: bumped on every run change on the feed, so an open drawer refetches its run timeline. */
  runRev: Record<string, number>;

  /** Replaces the server state with a fresh bootstrap (pending overlays stay on top). */
  load(b: Bootstrap): void;
  /** Applies one change row. Resolves once a resync fetch (if any) has merged. */
  applyChange(change: Change): Promise<void>;
  /** Applies a page of change rows in order and moves the cursor. */
  applyChanges(changes: Change[], lastActivityId: number): Promise<void>;
  /** Puts local changes on top of the server state; returns the write id to settle them with. */
  stage(entries: { id: string; overlay: OverlayInput }[]): number;
  /**
   * The write landed. `tasks` (the server's state after it) go into `base`; `created` maps the
   * temporary ids of creates in this write to their server ids. Then the write's overlays are dropped.
   */
  settle(wid: number, tasks: Task[], created?: Record<string, string>): void;
  /** The write failed: drop its overlays, which puts back what the server has. */
  rollback(wid: number): void;
  /** Merges fetched tasks into `base` (newer wins). */
  mergeBase(tasks: Task[]): void;
  setAgents(agents: Record<string, string>): void;
  /** Stores the listed keys: their names, and their latest writes merged into agentEvents. */
  setAgentKeys(keys: AgentKeyView[]): void;
  /** Stores the agents tasks can be given to, and their names. */
  setAssignable(agents: AssignableAgent[]): void;
  /** Adds or replaces projects (a project this user just created, before its feed row arrives). */
  putProjects(projects: Project[]): void;
  /** Memory or a task's timeline changed here (a write's own response), before its feed row arrives. */
  bumpMemory(): void;
  bumpNotes(taskId: string): void;
  setReviewCount(n: number | null): void;
  /** Replaces the run lists (a fresh GET /v1/runs). */
  setRuns(runs: RunLists): void;
  /** Puts one run (a feed row, or an action's response) into the lists. */
  putRun(run: RunView): void;
  /** Clears everything (logout). */
  reset(): void;
}

export type OverlayInput =
  | { kind: "create"; task: Task }
  | { kind: "patch"; patch: Partial<Task> }
  | { kind: "delete" };

type Data = Pick<
  JadeState,
  | "me"
  | "workspace"
  | "role"
  | "projects"
  | "tasks"
  | "base"
  | "overlays"
  | "aliases"
  | "resolved"
  | "shadowed"
  | "agentTouches"
  | "agents"
  | "assignable"
  | "agentKeys"
  | "agentEvents"
  | "tombs"
  | "lastActivityId"
  | "ready"
  | "memoryRev"
  | "noteRev"
  | "reviewCount"
  | "runs"
  | "runRev"
>;
const empty = (): Data => ({
  me: null,
  workspace: null,
  role: null,
  projects: {},
  tasks: {},
  base: {},
  overlays: {},
  aliases: {},
  resolved: {},
  shadowed: {},
  agentTouches: {},
  agents: {},
  assignable: [],
  agentKeys: null,
  agentEvents: {},
  tombs: {},
  lastActivityId: 0,
  ready: false,
  memoryRev: 0,
  noteRev: {},
  reviewCount: null,
  runs: null,
  runRev: {},
});

const byId = <T extends { id: string }>(xs: T[]) => Object.fromEntries(xs.map((x) => [x.id, x])) as Record<string, T>;
const isTask = (e: Task | Project): e is Task => "projectId" in e;

function without<T>(rec: Record<string, T>, keys: Iterable<string>): Record<string, T> {
  const out = { ...rec };
  for (const k of keys) delete out[k];
  return out;
}

/** True if `next` is at least as new as `prev` (or there is no prev). Keeps a slow response from regressing newer feed state. */
const fresher = (prev: Task | undefined, next: Task) => !prev || next.updatedAt >= prev.updatedAt;

/**
 * Folds server tasks into `base` (newer wins): a trashed one leaves and leaves a tombstone; a live one
 * no newer than its tombstone is ignored. Mutates the copies it is given.
 */
function foldTasks(base: Record<string, Task>, tombs: Record<string, string>, list: Task[]) {
  for (const t of list) {
    if (t.deletedAt) {
      if (!tombs[t.id] || t.updatedAt > tombs[t.id]!) tombs[t.id] = t.updatedAt;
      if (fresher(base[t.id], t)) delete base[t.id];
      continue;
    }
    const tomb = tombs[t.id];
    if (tomb !== undefined && t.updatedAt <= tomb) continue;
    if (fresher(base[t.id], t)) base[t.id] = t;
  }
}

/** A task as the UI should see it: the server's copy with this entity's overlays applied in order. */
export function compose(base: Task | undefined, overlays: Overlay[] | undefined): Task | undefined {
  let t = base;
  for (const o of overlays ?? []) {
    if (o.kind === "create") t = t ?? o.task;
    else if (o.kind === "delete") t = undefined;
    else if (t) t = { ...t, ...o.patch };
  }
  return t && !t.deletedAt ? t : undefined;
}

/** Recomputes `tasks` for the given ids from base + overlays (and the shadow list). */
function recompute(s: Data, ids: Iterable<string>): Record<string, Task> {
  const tasks = { ...s.tasks };
  for (const id of ids) {
    const t = s.shadowed[id] ? undefined : compose(s.base[id], s.overlays[id]);
    if (t) tasks[id] = t;
    else delete tasks[id];
  }
  return tasks;
}

function recomputeAll(s: Data): Record<string, Task> {
  const ids = new Set([...Object.keys(s.base), ...Object.keys(s.overlays)]);
  return recompute({ ...s, tasks: {} }, ids);
}

/** A pending create this server task could be the result of (same project and title). */
function pendingCreateFor(s: Data, t: Task): string | undefined {
  for (const [id, os] of Object.entries(s.overlays)) {
    if (s.base[id]) continue;
    const c = os.find((o) => o.kind === "create");
    if (c && c.kind === "create" && c.task.projectId === t.projectId && c.task.title === t.title) return id;
  }
  return undefined;
}

export interface StoreDeps {
  /** Fetches every task of a project (done included); swapped in tests. */
  fetchProjectTasks: (projectKey: string) => Promise<Task[]>;
  now?: () => number;
}

const defaultDeps: StoreDeps = {
  fetchProjectTasks: async (key) => (await tasksForProject(key)).tasks,
};

let nextWid = 1;

export function createJadeStore(deps: StoreDeps = defaultDeps) {
  const now = deps.now ?? (() => Date.now());
  return createStore<JadeState>()((set, store_get) => {
    /** Writes server tasks into base (newer wins; trashed ones leave) and recomputes them. */
    function putBase(list: Task[], opts: { fromFeed?: boolean } = {}) {
      set((s) => {
        const base = { ...s.base };
        const tombs = { ...s.tombs };
        let shadowed = s.shadowed;
        for (const t of list) {
          // A brand-new task on the feed that looks like one we are creating right now: hide it until our
          // create's response says whether it is the same task (no double row in between).
          if (opts.fromFeed && !t.deletedAt && !base[t.id] && !s.aliases[t.id] && pendingCreateFor(s, t)) shadowed = { ...shadowed, [t.id]: true };
        }
        foldTasks(base, tombs, list);
        const next = { ...s, base, tombs, shadowed };
        return { base, tombs, shadowed, tasks: recompute(next, list.map((t) => t.id)) };
      });
    }

    function dropProject(projectId: string) {
      set((s) => {
        const gone = Object.values(s.base)
          .filter((t) => t.projectId === projectId)
          .map((t) => t.id);
        const next = { ...s, projects: without(s.projects, [projectId]), base: without(s.base, gone) };
        return { projects: next.projects, base: next.base, tasks: recompute(next, gone) };
      });
    }

    async function applyChange(c: Change): Promise<void> {
      // Project memory and task timelines (Task 24): views refetch; nothing of them lives in the task store.
      if (c.entityType === "memory") {
        set((s) => ({ memoryRev: s.memoryRev + 1 }));
        return;
      }
      if (c.entityType === "note") {
        const taskId = (c.entity as { taskId?: string } | null)?.taskId;
        if (taskId) set((s) => ({ noteRev: { ...s.noteRev, [taskId]: (s.noteRev[taskId] ?? 0) + 1 } }));
        return;
      }
      // Agent runs (Task 25): the row carries the run as it is now; mission control and the drawer follow it.
      if (c.entityType === "run") {
        const r = c.entity as RunView | null;
        if (r?.task?.id) {
          set((s) => ({ runs: s.runs ? putRun(s.runs, r, now()) : s.runs, runRev: { ...s.runRev, [r.task.id]: (s.runRev[r.task.id] ?? 0) + 1 } }));
        }
        return;
      }
      if (c.gone || !c.entity) {
        if (c.entityType === "task") {
          const agentEvent = c.action === "delete" ? eventFromChange(c, store_get().base[c.entityId]) : null;
          if (agentEvent) set((s) => ({ agentEvents: { ...s.agentEvents, [agentEvent.keyId]: pushEvent(s.agentEvents[agentEvent.keyId], agentEvent.event) } }));
          set((s) => {
            const prev = s.tombs[c.entityId];
            const tombs = !prev || c.createdAt > prev ? { ...s.tombs, [c.entityId]: c.createdAt } : s.tombs;
            const next = { ...s, tombs, base: without(s.base, [c.entityId]) };
            return { base: next.base, tombs, tasks: recompute(next, [c.entityId]) };
          });
        } else dropProject(c.entityId);
        return;
      }
      const e = c.entity as Task | Project;
      if (isTask(e)) {
        const agentEvent = eventFromChange(c, store_get().base[e.id]);
        if (agentEvent) set((s) => ({ agentEvents: { ...s.agentEvents, [agentEvent.keyId]: pushEvent(s.agentEvents[agentEvent.keyId], agentEvent.event) } }));
        putBase([e], { fromFeed: true });
        if (c.actor.type === "agent") {
          const at = Date.parse(c.createdAt);
          set((s) => ({ agentTouches: { ...s.agentTouches, [e.id]: { keyId: c.actor.id, at: Number.isFinite(at) ? at : now() } } }));
        }
        return;
      }
      set((s) => ({ projects: { ...s.projects, [e.id]: e } }));
      if (c.resync) {
        const tasks = await deps.fetchProjectTasks(e.key);
        // These are the project's live tasks right now; anything else we hold for it is stale.
        const fresh = new Set(tasks.map((t) => t.id));
        set((s) => {
          const stale = Object.values(s.base)
            .filter((t) => t.projectId === e.id && !fresh.has(t.id))
            .map((t) => t.id);
          const base = without(s.base, stale);
          const tombs = { ...s.tombs };
          foldTasks(base, tombs, tasks);
          const next = { ...s, base, tombs };
          return { base, tombs, tasks: recompute(next, [...stale, ...tasks.map((t) => t.id)]) };
        });
      }
    }

    return {
      ...empty(),

      load(b) {
        set((s) => {
          const next = {
            ...s,
            me: b.me,
            workspace: b.workspace,
            role: b.role,
            projects: byId(b.projects),
            base: byId(b.tasks.filter((t) => !t.deletedAt && !(s.tombs[t.id] !== undefined && t.updatedAt <= s.tombs[t.id]!))),
            lastActivityId: b.lastActivityId,
            ready: true,
          };
          return { ...next, tasks: recomputeAll(next) };
        });
      },

      applyChange,

      async applyChanges(changes, lastActivityId) {
        for (const c of changes) await applyChange(c);
        set((s) => ({ lastActivityId: Math.max(s.lastActivityId, lastActivityId) }));
      },

      stage(entries) {
        const wid = nextWid++;
        set((s) => {
          const overlays = { ...s.overlays };
          // A temporary id whose create has landed means the server id now.
          const ids = entries.map((e) => s.resolved[e.id] ?? e.id);
          entries.forEach(({ overlay }, i) => (overlays[ids[i]!] = [...(overlays[ids[i]!] ?? []), { ...overlay, wid } as Overlay]));
          const next = { ...s, overlays };
          return { overlays, tasks: recompute(next, ids) };
        });
        return wid;
      },

      settle(wid, tasks, created = {}) {
        set((s) => {
          const base = { ...s.base };
          const tombs = { ...s.tombs };
          const touched = new Set<string>(tasks.map((t) => t.id));
          foldTasks(base, tombs, tasks);
          let overlays = { ...s.overlays };
          const aliases = { ...s.aliases };
          const resolved = { ...s.resolved };
          let shadowed = { ...s.shadowed };
          // Creates: later overlays queued on the temporary id now belong to the server id.
          for (const [temp, real] of Object.entries(created)) {
            const moved = (overlays[temp] ?? []).filter((o) => o.wid !== wid);
            overlays = without(overlays, [temp]);
            if (moved.length) overlays[real] = [...(overlays[real] ?? []), ...moved];
            aliases[real] = temp;
            resolved[temp] = real;
            touched.add(temp);
            touched.add(real);
          }
          // Shadows whose pending create is gone: they were someone else's tasks after all.
          for (const id of Object.keys(shadowed)) {
            if (Object.values(created).includes(id) || !base[id] || !pendingCreateFor({ ...s, overlays }, base[id])) {
              shadowed = without(shadowed, [id]);
              touched.add(id);
            }
          }
          for (const [id, os] of Object.entries(overlays)) {
            if (!os.some((o) => o.wid === wid)) continue;
            const rest = os.filter((o) => o.wid !== wid);
            overlays = rest.length ? { ...overlays, [id]: rest } : without(overlays, [id]);
            touched.add(id);
          }
          const next = { ...s, base, tombs, overlays, aliases, resolved, shadowed };
          return { base, tombs, overlays, aliases, resolved, shadowed, tasks: recompute(next, touched) };
        });
      },

      rollback(wid) {
        set((s) => {
          let overlays = s.overlays;
          const touched = new Set<string>();
          for (const [id, os] of Object.entries(s.overlays)) {
            if (!os.some((o) => o.wid === wid)) continue;
            // A failed create takes the whole temporary task (and anything queued on it) with it.
            const failedCreate = os.some((o) => o.wid === wid && o.kind === "create") && !s.base[id];
            const rest = failedCreate ? [] : os.filter((o) => o.wid !== wid);
            overlays = rest.length ? { ...overlays, [id]: rest } : without(overlays, [id]);
            touched.add(id);
          }
          let shadowed = s.shadowed;
          for (const id of Object.keys(s.shadowed)) {
            if (!s.base[id] || !pendingCreateFor({ ...s, overlays }, s.base[id])) {
              shadowed = without(shadowed, [id]);
              touched.add(id);
            }
          }
          const next = { ...s, overlays, shadowed };
          return { overlays, shadowed, tasks: recompute(next, touched) };
        });
      },

      mergeBase(tasks) {
        putBase(tasks);
      },

      setAgents(agents) {
        set({ agents });
      },

      setAgentKeys(keys) {
        set((s) => {
          const agentEvents = { ...s.agentEvents };
          for (const k of keys) agentEvents[k.keyId] = mergeEvents(agentEvents[k.keyId], eventsFromServer(k.recent ?? []));
          return { agentKeys: keys, agents: { ...s.agents, ...Object.fromEntries(keys.map((k) => [k.keyId, k.name])) }, agentEvents };
        });
      },

      setAssignable(list) {
        set((s) => ({ assignable: list, agents: { ...s.agents, ...Object.fromEntries(list.map((a) => [a.keyId, a.name])) } }));
      },

      putProjects(list) {
        set((s) => {
          const projects = { ...s.projects };
          for (const p of list) if (!projects[p.id] || p.updatedAt >= projects[p.id]!.updatedAt) projects[p.id] = p;
          return { projects };
        });
      },

      bumpMemory() {
        set((s) => ({ memoryRev: s.memoryRev + 1 }));
      },

      bumpNotes(taskId) {
        set((s) => ({ noteRev: { ...s.noteRev, [taskId]: (s.noteRev[taskId] ?? 0) + 1 } }));
      },

      setReviewCount(n) {
        set({ reviewCount: n });
      },

      setRuns(runs) {
        set({ runs: { ...runs, live: sortLive(runs.live) } });
      },

      putRun(r) {
        set((s) => ({ runs: s.runs ? putRun(s.runs, r, now()) : s.runs, runRev: { ...s.runRev, [r.task.id]: (s.runRev[r.task.id] ?? 0) + 1 } }));
      },

      reset() {
        set(empty());
      },
    };
  });
}

export type JadeStore = ReturnType<typeof createJadeStore>;

/** The app's one store. */
export const store = createJadeStore();

export function useJade<T>(selector: (s: JadeState) => T): T {
  return useStore(store, selector);
}
