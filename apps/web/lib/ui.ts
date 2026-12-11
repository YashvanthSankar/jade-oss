import type { Task } from "@jade/core";
import type { AiSettings } from "./api";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";

/** One toast line: "<lead> <ref><tail>" plus up to two buttons. */
export interface Toast {
  id: number;
  lead: string;
  ref?: string;
  tail?: string;
  actions?: { label: string; run: () => void }[];
  /** Stays until dismissed or replaced (used for the undo-conflict choice). */
  sticky?: boolean;
  tone?: "error";
}

/** A row being ticked: shown from this snapshot (filled circle, then fading) until it leaves the list. */
export interface Ticking {
  task: Task;
  phase: "filled" | "leaving";
}

export interface UiState {
  /** The task open in the drawer (a task id, possibly a temporary one). */
  drawerId: string | null;
  /** Tasks added with quick-add this session: Today keeps them even without a date. */
  added: Record<string, true>;
  /** Rows to play the arrival highlight on. */
  arrived: Record<string, true>;
  ticking: Record<string, Ticking>;
  toast: Toast | null;
  /** ⌘K: closed, everything, or the project picker (G then P). */
  palette: null | "all" | "projects";
  /** The New project dialog. */
  newProject: boolean;
  /** The workspace's AI settings (GET /v1/ai), shared by Ask Jade and Settings; null until loaded. */
  ai: AiSettings | null;
  /** A Board card is being dragged: Esc belongs to the drag (cancel), not to sheets or the drawer. */
  dragging: boolean;

  openDrawer(id: string | null): void;
  markAdded(id: string): void;
  tick(task: Task): void;
  untick(id: string): void;
  showToast(t: Omit<Toast, "id">): number;
  hideToast(id?: number): void;
  setPalette(p: UiState["palette"]): void;
  setNewProject(open: boolean): void;
  setAi(ai: AiSettings | null): void;
  setDragging(on: boolean): void;
}

let toastSeq = 0;
/** How long a ticked row shows the filled circle before it fades, and when it leaves (prototype timings). */
export const TICK_FILL_MS = 650;
export const TICK_LEAVE_MS = 950;

export const ui = createStore<UiState>()((set, get) => ({
  drawerId: null,
  added: {},
  arrived: {},
  ticking: {},
  toast: null,
  palette: null,
  newProject: false,
  ai: null,
  dragging: false,

  setDragging(dragging) {
    set({ dragging });
  },

  setPalette(palette) {
    set({ palette });
  },
  setNewProject(newProject) {
    set({ newProject });
  },
  setAi(ai) {
    set({ ai });
  },

  openDrawer(id) {
    set({ drawerId: id });
  },

  markAdded(id) {
    set((s) => ({ added: { ...s.added, [id]: true }, arrived: { ...s.arrived, [id]: true } }));
    setTimeout(() => set((s) => ({ arrived: Object.fromEntries(Object.entries(s.arrived).filter(([k]) => k !== id)) })), 1400);
  },

  tick(task) {
    set((s) => ({ ticking: { ...s.ticking, [task.id]: { task, phase: "filled" } } }));
    setTimeout(() => {
      const cur = get().ticking[task.id];
      if (cur) set((s) => ({ ticking: { ...s.ticking, [task.id]: { ...cur, phase: "leaving" } } }));
    }, TICK_FILL_MS);
    setTimeout(() => get().untick(task.id), TICK_LEAVE_MS);
  },

  untick(id) {
    if (!get().ticking[id]) return;
    set((s) => {
      const ticking = { ...s.ticking };
      delete ticking[id];
      return { ticking };
    });
  },

  showToast(t) {
    const id = ++toastSeq;
    set({ toast: { ...t, id } });
    return id;
  },

  hideToast(id) {
    if (id === undefined || get().toast?.id === id) set({ toast: null });
  },
}));

export function useUi<T>(selector: (s: UiState) => T): T {
  return useStore(ui, selector);
}
