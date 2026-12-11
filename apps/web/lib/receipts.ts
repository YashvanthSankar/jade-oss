import { ApiError, undoGroup as apiUndoGroup, type UndoResult } from "./api";

/**
 * Undo and Redo on Ask Jade receipts (Ruling 35). Undo asks the server to undo the receipt's group;
 * that makes a new group, which Redo undoes in turn, and so on: `current` is always the group the next
 * click undoes. A 409 conflict (someone edited a field since) holds the receipt in a "Keep current /
 * Restore" choice; Restore repeats the undo with force. The state lives here, keyed by the receipt's own
 * groupId, so it survives the panel re-rendering, closing and reopening; where it ended up (undone or
 * not, and the group the next click undoes) is also kept in this browser, so a reload still says Redo.
 */

export interface ReceiptState {
  /** applied: the change stands (button says Undo). undone: it was undone (button says Redo). */
  phase: "applied" | "undone";
  /** The group the next Undo / Redo click undoes. */
  current: string;
  busy: boolean;
  /** Someone changed a field since: offer Keep current / Restore. */
  conflict: boolean;
  /** A short line under the receipt when the last click failed. */
  error: string | null;
  /** No further Undo / Redo is possible (it was undone somewhere else). */
  final: boolean;
}

export interface ReceiptDeps {
  undoGroup: (groupId: string, force?: boolean) => Promise<UndoResult>;
  storage?: Pick<Storage, "getItem" | "setItem"> | null;
}

const STORE_KEY = "jade:receipt:";

export function initialReceipt(groupId: string): ReceiptState {
  return { phase: "applied", current: groupId, busy: false, conflict: false, error: null, final: false };
}

export function receiptErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 0) return "Couldn't reach Jade. Try again.";
    if (e.status === 403) return "You can't undo this change.";
    if (e.status === 404) return "That change is no longer there to undo.";
    if (e.status === 429) return "Too many changes at once. Try again in a moment.";
  }
  return "Couldn't undo that. Try again.";
}

export function createReceipts(deps: ReceiptDeps = { undoGroup: apiUndoGroup, storage: typeof window === "undefined" ? null : window.localStorage }) {
  const states = new Map<string, ReceiptState>();
  /** A receipt's remembered outcome from an earlier visit, read once. */
  const misses = new Set<string>();
  const restore = (groupId: string): ReceiptState | undefined => {
    if (misses.has(groupId)) return undefined;
    try {
      const raw = deps.storage?.getItem(STORE_KEY + groupId);
      if (!raw) {
        misses.add(groupId);
        return undefined;
      }
      const v = JSON.parse(raw) as { phase?: unknown; current?: unknown; final?: unknown };
      if ((v.phase !== "applied" && v.phase !== "undone") || typeof v.current !== "string") return undefined;
      const st = { ...initialReceipt(groupId), phase: v.phase, current: v.current, final: v.final === true } as ReceiptState;
      states.set(groupId, st);
      return st;
    } catch {
      return undefined;
    }
  };
  const persist = (groupId: string, st: ReceiptState) => {
    try {
      deps.storage?.setItem(STORE_KEY + groupId, JSON.stringify({ phase: st.phase, current: st.current, final: st.final }));
    } catch {
      // private mode: remembered for this page only
    }
  };
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach((l) => l());
  const get = (groupId: string) => states.get(groupId) ?? restore(groupId) ?? initialReceipt(groupId);
  const put = (groupId: string, patch: Partial<ReceiptState>) => {
    states.set(groupId, { ...get(groupId), ...patch });
    emit();
  };

  /** Undo (or Redo, when undone). With force after the person chose Restore. */
  async function toggle(groupId: string, force = false): Promise<void> {
    const st = get(groupId);
    if (st.busy || st.final) return;
    put(groupId, { busy: true, error: null });
    try {
      const r = await deps.undoGroup(st.current, force);
      if (!r.ok) {
        put(groupId, { busy: false, conflict: true });
        return;
      }
      put(groupId, { busy: false, conflict: false, phase: st.phase === "applied" ? "undone" : "applied", current: r.groupId });
      persist(groupId, get(groupId));
    } catch (e) {
      if (e instanceof ApiError && e.code === "already_undone") {
        put(groupId, { busy: false, conflict: false, final: true, error: st.phase === "applied" ? "Already undone." : "Already redone." });
        persist(groupId, get(groupId));
        return;
      }
      put(groupId, { busy: false, error: receiptErrorText(e) });
    }
  }

  return {
    get,
    /** The stored state, or undefined while untouched (a stable snapshot for useSyncExternalStore). */
    peek: (groupId: string) => states.get(groupId) ?? restore(groupId),
    toggle,
    /** Keep current: drop the conflict and leave things as they are. */
    keep(groupId: string) {
      put(groupId, { conflict: false });
    },
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    /** For tests. */
    reset() {
      states.clear();
      misses.clear();
      emit();
    },
  };
}

export type Receipts = ReturnType<typeof createReceipts>;
export const receipts = createReceipts();
