import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";

/**
 * The Ask Jade sheet (⌘J): whether it is open, and the composer's draft. One sheet, mounted once in the app layout, so
 * the conversation survives route changes; hiding it keeps everything (the draft, the conversation).
 */
export interface AskSheetState {
  open: boolean;
  /** The composer's text. ⌘K's Ask mode (`?` or Tab) opens the sheet with the typed text here. */
  draft: string;
  /** Bumped to ask the composer to take focus (with the cursor at the end). */
  focus: number;
  /** A message ⌘K asked to send (the sheet sends it once it is ready). */
  outbox: { id: number; text: string } | null;

  /** Opens the sheet; with a non-empty `draft`, puts it in the composer (it does not send; an empty one keeps what was typed). */
  show(draft?: string): void;
  hide(): void;
  toggle(): void;
  setDraft(text: string): void;
  /** Opens the sheet and sends `text` (⌘K "Ask …"). */
  send(text: string): void;
  /** The sheet took the outbox message. */
  takeOutbox(id: number): void;
}

export function createAskSheet() {
  return createStore<AskSheetState>()((set, get) => ({
    open: false,
    draft: "",
    focus: 0,
    outbox: null,
    show(draft) {
      set((s) => ({ open: true, focus: s.focus + 1, ...(draft ? { draft } : {}) }));
    },
    hide() {
      if (get().open) set({ open: false });
    },
    toggle() {
      if (get().open) get().hide();
      else get().show();
    },
    setDraft(draft) {
      set({ draft });
    },
    send(text) {
      set((s) => ({ open: true, outbox: { id: (s.outbox?.id ?? 0) + 1, text } }));
    },
    takeOutbox(id) {
      if (get().outbox?.id === id) set({ outbox: null });
    },
  }));
}

export const askSheet = createAskSheet();

/** The sheet's state and actions; pass a selector to re-render on part of it only. */
export function useAskSheet(): AskSheetState;
export function useAskSheet<T>(selector: (s: AskSheetState) => T): T;
export function useAskSheet<T>(selector?: (s: AskSheetState) => T) {
  return useStore(askSheet, selector ?? ((s) => s as unknown as T));
}
