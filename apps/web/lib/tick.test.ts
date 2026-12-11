import type { Task } from "@jade/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createActions } from "./actions";
import type { Bootstrap, OpsResult } from "./api";
import { createJadeStore } from "./store";
import { project, task } from "./test-fixtures";
import { TICK_FILL_MS, TICK_LEAVE_MS, ui } from "./ui";

// Ruling 39: animation never delays state. Ticking a task changes the store at once (the optimistic
// update); the circle, the fade and the glide only decorate it afterwards.
const uns = project({ key: "UNS", name: "Unsung" });
const boot = (tasks: Task[]): Bootstrap => ({ me: { id: "u", name: "Y", email: null }, workspace: { id: "w", name: "W" }, role: "owner", projects: [uns], tasks, lastActivityId: 1 });

describe("the tick sequence", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    ui.setState({ ticking: {}, toast: null });
  });
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("updates the store first; the row's fill, fade and exit follow on timers", () => {
    const a = task(uns, { title: "Upload" });
    const store = createJadeStore({ fetchProjectTasks: async () => [] });
    store.getState().load(boot([a]));
    const sent: unknown[] = [];
    const actions = createActions({
      store,
      ui,
      applyOps: (ops) => {
        sent.push(ops);
        return new Promise<OpsResult>(() => {}); // the server hasn't answered: still optimistic
      },
      undoGroup: async () => ({ ok: true, groupId: "g" }),
      getTask: async (id) => ({ task: store.getState().base[id]! }),
      now: () => new Date(),
    });

    actions.complete(a.id);
    // Same tick, before any animation time passes: the store says done and the write is out.
    expect(store.getState().tasks[a.id]?.status).toBe("done");
    expect(sent).toHaveLength(1);
    // The list keeps drawing the row (its pre-tick copy) while the check pops in.
    expect(ui.getState().ticking[a.id]?.phase).toBe("filled");

    vi.advanceTimersByTime(TICK_FILL_MS);
    expect(ui.getState().ticking[a.id]?.phase).toBe("leaving");
    expect(store.getState().tasks[a.id]?.status).toBe("done");

    vi.advanceTimersByTime(TICK_LEAVE_MS - TICK_FILL_MS);
    expect(ui.getState().ticking[a.id]).toBeUndefined(); // the row leaves; its siblings glide up
    expect(store.getState().tasks[a.id]?.status).toBe("done");
  });
});
