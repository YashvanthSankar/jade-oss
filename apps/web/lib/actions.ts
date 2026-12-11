import { billingErrorText, isPlanLimit } from "./billing";
import type { Op, Project, Status, Task, TaskPatch } from "@jade/core";
import type { DropPlan } from "./board";
import { STATUS_LABEL } from "./labels";
import { ApiError, applyOps, getTask, undoGroup, type OpsResult, type UndoResult } from "./api";
import { localIsoDate, shortDate, todayTasks } from "./derive";
import { store as defaultStore, type OverlayInput, type JadeStore } from "./store";
import { ui as defaultUi, type UiState } from "./ui";
import type { StoreApi } from "zustand/vanilla";

/**
 * Every task write from the UI: applied locally at once (an overlay in the store), sent as one ops
 * group, and settled or rolled back when the response lands. Toasts carry Undo, which asks the
 * server to undo the group; a 409 conflict offers "Keep current / Restore".
 */
export interface ActionDeps {
  store: JadeStore;
  ui: StoreApi<UiState>;
  applyOps: (ops: Op[]) => Promise<OpsResult>;
  undoGroup: (groupId: string, force?: boolean) => Promise<UndoResult>;
  getTask: (id: string) => Promise<{ task: Task }>;
  now: () => Date;
}

const TEMP = "tmp-";
export const isTempId = (id: string) => id.startsWith(TEMP);
const isTask = (e: Task | Project): e is Task => "projectId" in e;

/**
 * A landed (or landing) change group that can be undone. Undo asks the server to undo `groupId`; that
 * makes a new group, which Redo undoes in turn (with the same conflict checks), and so on.
 */
interface Undoable {
  id: string;
  ref: string;
  groupId: Promise<string | null>;
  /** Puts the change back locally while the undo is in flight. */
  inverse: OverlayInput;
  /** Re-applies the change locally (the inverse of the inverse), for the next link in the chain. */
  forward: OverlayInput;
  /** Other tasks in the same group (a Board drop that renumbered its column). */
  more: { id: string; inverse: OverlayInput; forward: OverlayInput }[];
  /** In flight or done: further clicks do nothing (no double undo, no stray 409 toast). */
  state: "ready" | "busy" | "done";
  /** Clicks before this time are ignored: the second click of a double click lands on the next button. */
  armedAt: number;
}

/** How long a freshly shown Redo / Undo ignores clicks (a double click's second click). */
export const ARM_MS = 400;

/** Plain words for a failed write. */
export function errorText(e: unknown): string {
  // Billing (Task 27): Free's limit in its own words, or read-only on Free.
  const billing = billingErrorText(e);
  if (billing) return isPlanLimit(e) ? billing : `${billing} Your change was put back.`;
  if (e instanceof ApiError) {
    if (e.status === 0) return "Couldn't reach Jade. Your change was put back.";
    if (e.status === 403) return "You can't change this. Your change was put back.";
    if (e.status === 404) return "That task is gone. Your change was put back.";
    if (e.status === 400) return "Jade couldn't save that. Your change was put back.";
    if (e.status === 429) return "Too many changes at once. Try again in a moment.";
  }
  return "Couldn't save. Your change was put back.";
}

export function createActions(deps: ActionDeps) {
  const { store, ui } = deps;
  let tempSeq = 0;
  /** Temporary id → the server id, once its create lands (null if it failed). */
  const pendingCreates = new Map<string, Promise<string | null>>();

  async function resolveId(id: string): Promise<string | null> {
    if (!isTempId(id)) return id;
    const done = store.getState().resolved[id];
    if (done) return done;
    return pendingCreates.get(id) ?? null;
  }

  /** The id a task is shown under now (a temporary id becomes the server id once its create lands). */
  const current = (id: string) => store.getState().resolved[id] ?? id;
  const taskOf = (id: string): Task | undefined => store.getState().tasks[current(id)];

  const errorToast = (e: unknown) => ui.getState().showToast({ lead: errorText(e), tone: "error" });

  /** Stages `overlay` on `id`, sends the op (built once the id is real), settles or rolls back. */
  async function send(id: string, overlay: OverlayInput, op: (realId: string) => Op): Promise<OpsResult | null> {
    const wid = store.getState().stage([{ id, overlay }]);
    try {
      // Known ids go out in this same tick; a temporary one waits for its create to land.
      const now = current(id);
      const real = isTempId(now) ? await resolveId(now) : now;
      if (!real) throw new ApiError(404, "not_found");
      const res = await deps.applyOps([op(real)]);
      store.getState().settle(wid, res.results.filter(isTask));
      return res;
    } catch (e) {
      store.getState().rollback(wid);
      errorToast(e);
      return null;
    }
  }

  const stamp = () => deps.now().toISOString();

  /** The fields of `t` that `patch` would change, as they are now (for Undo). */
  function beforeOf(t: Task, patch: Partial<Task>): Partial<Task> {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(patch)) if (k !== "updatedAt") out[k] = (t as Record<string, unknown>)[k];
    return out as Partial<Task>;
  }

  function leftToday(): number {
    const s = store.getState();
    const added = new Set(Object.keys(ui.getState().added));
    return todayTasks(s.tasks, localIsoDate(deps.now()), added).length;
  }

  const undoable = (
    id: string,
    ref: string,
    groupId: Promise<string | null>,
    inverse: OverlayInput,
    forward: OverlayInput,
    armed = false,
    more: Undoable["more"] = [],
  ): Undoable => ({
    id,
    ref,
    groupId,
    inverse,
    forward,
    more,
    state: "ready",
    armedAt: armed ? deps.now().getTime() + ARM_MS : 0,
  });

  function undoToast(lead: string, u: Undoable, tail?: string) {
    ui.getState().showToast({ lead, ref: u.ref, tail, actions: [{ label: "Undo", run: () => void undo(u) }] });
  }

  /**
   * Undoes a group: puts it back locally at once, then asks the server (force after the conflict
   * choice). On success the toast offers the next link: Redo undoes this undo's own group.
   */
  async function undo(u: Undoable, force = false, label: "Undone" | "Redone" = "Undone"): Promise<void> {
    if (u.state !== "ready" || (!force && deps.now().getTime() < u.armedAt)) return;
    u.state = "busy";
    ui.getState().untick(current(u.id));
    const groupId = await u.groupId;
    if (!groupId) {
      u.state = "ready";
      return;
    }
    const wid = store.getState().stage([{ id: u.id, overlay: u.inverse }, ...u.more.map((m) => ({ id: m.id, overlay: m.inverse }))]);
    try {
      const r = await deps.undoGroup(groupId, force);
      if (!r.ok) {
        store.getState().rollback(wid);
        u.state = "ready";
        const t = ui.getState().showToast({
          lead: "Someone changed this since.",
          sticky: true,
          actions: [
            { label: "Keep current", run: () => ui.getState().hideToast(t) },
            { label: "Restore", run: () => void undo(u, true, label) },
          ],
        });
        return;
      }
      u.state = "done";
      const next = undoable(
        u.id,
        u.ref,
        Promise.resolve(r.groupId),
        u.forward,
        u.inverse,
        true,
        u.more.map((m) => ({ id: m.id, inverse: m.forward, forward: m.inverse })),
      );
      const nextLabel = label === "Undone" ? "Redone" : "Undone";
      ui.getState().showToast({ lead: label, actions: [{ label: label === "Undone" ? "Redo" : "Undo", run: () => void undo(next, false, nextLabel) }] });
      // The undo's own rows come on the feed; fetch the task now so dropping the overlay can't flicker.
      const fetchOne = async (id: string) => {
        const real = await resolveId(id);
        return real ? await deps.getTask(real).then((x) => x.task).catch(() => null) : null;
      };
      const fresh = await Promise.all([u.id, ...u.more.map((m) => m.id)].map(fetchOne));
      store.getState().settle(wid, fresh.filter((t): t is Task => t !== null));
    } catch (e) {
      store.getState().rollback(wid);
      u.state = "ready";
      errorToast(e);
    }
  }

  /** Changes fields of a task. Returns the change's groupId (null if it failed). */
  function update(id: string, patch: TaskPatch, opts: { toast?: { lead: string; tail?: () => string } } = {}): Promise<string | null> {
    const t = taskOf(id);
    if (!t) return Promise.resolve(null);
    const before = beforeOf(t, patch as Partial<Task>);
    const result = send(id, { kind: "patch", patch: { ...(patch as Partial<Task>), updatedAt: stamp() } }, (real) => ({ op: "task.update", id: real, patch }));
    const groupId = result.then((r) => r?.groupId ?? null);
    if (opts.toast) {
      const u = undoable(id, t.ref, groupId, { kind: "patch", patch: { ...before, updatedAt: stamp() } }, { kind: "patch", patch: { ...(patch as Partial<Task>), updatedAt: stamp() } });
      undoToast(opts.toast.lead, u, opts.toast.tail?.());
    }
    return groupId;
  }

  return {
    resolveId,

    /** Quick-add: shows the task at once under a temporary id; returns that id. */
    create(op: Extract<Op, { op: "task.create" }>, provisional: (tempId: string) => Task): string {
      const tempId = `${TEMP}${Date.now().toString(36)}-${++tempSeq}`;
      const task = provisional(tempId);
      const wid = store.getState().stage([{ id: tempId, overlay: { kind: "create", task } }]);
      const result = (async () => {
        try {
          const res = await deps.applyOps([op]);
          const created = res.results.find(isTask);
          if (!created) throw new Error("no task in the create result");
          store.getState().settle(wid, [created], { [tempId]: created.id });
          return { res, created };
        } catch (e) {
          store.getState().rollback(wid);
          errorToast(e);
          return null;
        }
      })();
      pendingCreates.set(
        tempId,
        result.then((r) => r?.created.id ?? null),
      );
      const project = store.getState().projects[op.projectId];
      const u = undoable(tempId, task.ref, result.then((r) => r?.res.groupId ?? null), { kind: "delete" }, { kind: "create", task });
      ui.getState().markAdded(tempId);
      undoToast("Added", u, ` to ${project?.name ?? "Inbox"}${op.due ? ` · ${shortDate(op.due)}` : ""}`);
      // The toast names the provisional ref; swap in the real one if it differs.
      void result.then((r) => {
        if (r) ui.setState((s) => ({ added: { ...s.added, [r.created.id]: true } }));
        const cur = ui.getState().toast;
        if (r && cur?.ref === task.ref && r.created.ref !== task.ref) ui.setState({ toast: { ...cur, ref: r.created.ref } });
      });
      return tempId;
    },

    update,

    /** Ticks a task: the circle fills now, the row fades out, and the toast offers Undo. */
    complete(id: string, opts: { onToday?: boolean } = {}) {
      const t = taskOf(id);
      if (!t) return;
      ui.getState().tick(t);
      void update(id, { status: "done" }, { toast: { lead: "Completed", tail: () => (opts.onToday ? ` · ${leftToday()} left today` : "") } });
    },

    /** A status change from the drawer, with Undo. */
    setStatus(id: string, status: Status): Promise<string | null> {
      return update(id, { status }, { toast: { lead: "Moved", tail: () => ` to ${STATUS_LABEL[status]}` } });
    },

    /** Unticks a done task (back to To do). */
    reopen(id: string) {
      void update(id, { status: "todo" }, { toast: { lead: "Reopened" } });
    },

    /** Moves a task to another project (it gets a new ref there once the server answers), with Undo. */
    move(id: string, projectId: string): Promise<string | null> {
      const t = taskOf(id);
      if (!t || t.projectId === projectId) return Promise.resolve(null);
      const result = send(id, { kind: "patch", patch: { projectId, updatedAt: stamp() } }, (real) => ({ op: "task.move", id: real, projectId }));
      const groupId = result.then((r) => r?.groupId ?? null);
      // Undo puts back the old project and the exact old number and ref (the server's revert does the same).
      const back: OverlayInput = { kind: "patch", patch: { projectId: t.projectId, number: t.number, ref: t.ref, updatedAt: stamp() } };
      const there: OverlayInput = { kind: "patch", patch: { projectId, updatedAt: stamp() } };
      undoToast("Moved", undoable(id, t.ref, groupId, back, there), ` to ${store.getState().projects[projectId]?.name ?? "another project"}`);
      return groupId;
    },

    /**
     * A Board drop: the status and sortOrder change at once, as one group (one op, or one batch when
     * the column is renumbered), with Undo that puts every card back.
     */
    drop(plan: DropPlan): Promise<string | null> {
      const t = taskOf(plan.id);
      if (!t || !plan.entries.length) return Promise.resolve(null);
      const at = stamp();
      const entries = plan.entries.map((e) => ({
        id: e.id,
        forward: { kind: "patch", patch: { ...e.after, updatedAt: at } } as OverlayInput,
        inverse: { kind: "patch", patch: { ...e.before, updatedAt: at } } as OverlayInput,
      }));
      const wid = store.getState().stage(entries.map((e) => ({ id: e.id, overlay: e.forward })));
      const result = (async (): Promise<OpsResult | null> => {
        try {
          // Known ids go out in this same tick; temporary ones wait for their creates to land.
          const now = plan.entries.map((e) => current(e.id));
          const real = now.some(isTempId) ? await Promise.all(now.map(resolveId)) : now;
          if (real.some((r) => !r)) throw new ApiError(404, "not_found");
          const res = await deps.applyOps(plan.ops.map((op, i) => ({ ...op, id: real[i]! })));
          store.getState().settle(wid, res.results.filter(isTask));
          return res;
        } catch (e) {
          store.getState().rollback(wid);
          errorToast(e);
          return null;
        }
      })();
      const groupId = result.then((r) => r?.groupId ?? null);
      const [head, ...rest] = entries;
      const u = undoable(plan.id, t.ref, groupId, head!.inverse, head!.forward, false, rest);
      if (plan.from !== plan.to) undoToast("Moved", u, ` to ${STATUS_LABEL[plan.to]}`);
      else undoToast("Reordered", u, ` in ${STATUS_LABEL[plan.to]}`);
      return groupId;
    },

    /** Sends a task to Trash (30 days), with Undo. */
    remove(id: string) {
      const t = taskOf(id);
      if (!t) return;
      const result = send(id, { kind: "delete" }, (real) => ({ op: "task.delete", id: real }));
      undoToast("Moved", undoable(id, t.ref, result.then((r) => r?.groupId ?? null), { kind: "create", task: t }, { kind: "delete" }), " to Trash");
    },

    undo,
  };
}

export type Actions = ReturnType<typeof createActions>;

export const actions = createActions({
  store: defaultStore,
  ui: defaultUi,
  applyOps,
  undoGroup,
  getTask,
  now: () => new Date(),
});
