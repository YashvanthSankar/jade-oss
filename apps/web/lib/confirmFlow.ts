import { confirmChat as apiConfirm } from "./api";
import { CONFIRM_FOLLOW_UP, confirmErrorText, type LocalConfirm } from "./chat";

/**
 * The Confirm / Cancel card (Rulings 29 and 35). Confirm records the agreement on the server first
 * (POST /v1/chat/confirm), and only then sends a short follow-up so the model repeats the gated call.
 * Cancel changes nothing and costs no model call; it is remembered in this browser so the card stays
 * cancelled after a reload. Everything here is keyed by the card's own tool-call id: the same call
 * asked again later is a new card with live buttons.
 */

export interface ConfirmFlowDeps {
  confirmChat: (key: string) => Promise<unknown>;
  /** Sends a chat message (the follow-up). */
  send: (text: string) => void;
  storage?: Pick<Storage, "getItem" | "setItem"> | null;
}

const STORE_KEY = "jade:confirm:";

export function createConfirmFlow(deps: ConfirmFlowDeps) {
  const local = new Map<string, LocalConfirm>();
  const errors = new Map<string, string>();
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach((l) => l());
  const remember = (callId: string, s: LocalConfirm) => {
    local.set(callId, s);
    if (s === "cancelled") {
      try {
        deps.storage?.setItem(STORE_KEY + callId, s);
      } catch {
        // private mode: remembered for this page only
      }
    }
    emit();
  };

  return {
    get(callId: string): LocalConfirm | undefined {
      const s = local.get(callId);
      if (s) return s;
      try {
        const v = deps.storage?.getItem(STORE_KEY + callId);
        if (v === "cancelled") {
          local.set(callId, v);
          return v;
        }
      } catch {
        // ignore
      }
      return undefined;
    },
    error: (callId: string) => errors.get(callId) ?? null,
    /** Confirm on the card `callId`, which asks for the agreement `key`. */
    async confirm(callId: string, key: string): Promise<void> {
      const cur = local.get(callId);
      if (cur === "confirming" || cur === "confirmed") return;
      errors.delete(callId);
      remember(callId, "confirming");
      try {
        await deps.confirmChat(key);
      } catch (e) {
        errors.set(callId, confirmErrorText(e));
        remember(callId, "failed");
        return;
      }
      remember(callId, "confirmed");
      deps.send(CONFIRM_FOLLOW_UP);
    },
    cancel(callId: string) {
      if (local.get(callId) === "confirming" || local.get(callId) === "confirmed") return;
      errors.delete(callId);
      remember(callId, "cancelled");
    },
    /** Clear: forget every card. */
    reset() {
      local.clear();
      errors.clear();
      emit();
    },
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
  };
}

export type ConfirmFlow = ReturnType<typeof createConfirmFlow>;

export const defaultConfirmDeps = (send: (text: string) => void): ConfirmFlowDeps => ({
  confirmChat: apiConfirm,
  send,
  storage: typeof window === "undefined" ? null : window.localStorage,
});
