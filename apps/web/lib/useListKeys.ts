"use client";

import { useEffect, useRef, useState } from "react";
import { sequencePending } from "./shortcuts";
import { ui } from "./ui";

/**
 * List keys (redesign Task 5; the Inbox, Now): J/K or ↓/↑ move the selection (no animation: it moves at once), Enter
 * opens, E archives, Esc goes back. Nothing fires while someone types, with ⌘/Ctrl/Alt held, or while a menu, dialog,
 * ⌘K or the task drawer is open. Pages add their own keys (A keeps a rule, R replies) through `keys`.
 */
export interface ListKeyOpts<T> {
  onOpen(item: T): void;
  onArchive?(item: T): void;
  onEscape?(): void;
  /** More single keys for the selected item ("a", "r", "1"): return false to let the key through. */
  keys?: Record<string, (item: T) => boolean | void>;
}

/** Whether a key event comes from somewhere text is typed (works on plain objects too, for tests). */
function typingTarget(t: unknown): boolean {
  const el = t as { tagName?: string; type?: string; isContentEditable?: boolean } | null;
  if (!el || typeof el !== "object") return false;
  if (el.isContentEditable) return true;
  if (el.tagName === "TEXTAREA" || el.tagName === "SELECT") return true;
  if (el.tagName !== "INPUT") return false;
  return !["checkbox", "radio", "button", "submit", "reset", "range", "color"].includes(el.type ?? "text");
}

/** The key logic on its own: `get` reads the list and the selection, `set` moves it. */
export function listKeyHandler<T>(get: () => { items: T[]; index: number }, set: (i: number) => void, opts: ListKeyOpts<T>) {
  return (e: KeyboardEvent): boolean => {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || typingTarget(e.target)) return false;
    // "G then A" is the Shell's (go to Agents), never "approve".
    if (sequencePending()) return false;
    const { items, index } = get();
    if (e.key === "Escape") {
      if (!opts.onEscape) return false;
      opts.onEscape();
      return true;
    }
    if (!items.length) return false;
    const at = Math.min(Math.max(index, 0), items.length - 1);
    const item = items[at]!;
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (k === "j" || k === "ArrowDown") {
      e.preventDefault();
      set(Math.min(items.length - 1, at + 1));
      return true;
    }
    if (k === "k" || k === "ArrowUp") {
      e.preventDefault();
      set(Math.max(0, at - 1));
      return true;
    }
    if (k === "Enter") {
      // Enter on a focused button or link is that control's own (the detail's primary action, a menu).
      const tag = (e.target as { tagName?: string } | null)?.tagName;
      if (tag === "BUTTON" || tag === "A") return false;
      e.preventDefault();
      opts.onOpen(item);
      return true;
    }
    if (k === "e" && opts.onArchive) {
      e.preventDefault();
      opts.onArchive(item);
      return true;
    }
    const extra = opts.keys?.[k];
    if (extra && extra(item) !== false) {
      e.preventDefault();
      return true;
    }
    return false;
  };
}

/** A layer above the page has the keyboard: a menu, a dialog, ⌘K, the drawer. */
function covered(): boolean {
  const u = ui.getState();
  if (u.palette || u.drawerId || u.newProject) return true;
  return !!document.querySelector('[role="menu"],[role="alertdialog"],[aria-modal="true"]');
}

export function useListKeys<T>(items: T[], opts: ListKeyOpts<T> & { enabled?: boolean; /** The first J/K only shows the selection (lists that hide it until the keyboard is used). */ firstKeyShows?: boolean }): { index: number; setIndex(n: number): void; keyed: boolean } {
  const [index, setIndexState] = useState(0);
  // Lists that don't always show a selection (Agents) show it once the keyboard is used.
  const [keyed, setKeyed] = useState(false);
  const keyedRef = useRef(false);
  const setIndex = (n: number) => setIndexState(n);
  const state = useRef({ items, index, opts });
  state.current = { items, index, opts };
  const enabled = opts.enabled ?? true;
  useEffect(() => {
    if (!enabled) return;
    const handle = listKeyHandler(
      () => state.current,
      (i) => {
        setIndexState(i);
        keyedRef.current = true;
        setKeyed(true);
      },
      {
        onOpen: (x) => state.current.opts.onOpen(x),
        onArchive: (x) => state.current.opts.onArchive?.(x),
        onEscape: () => state.current.opts.onEscape?.(),
        keys: new Proxy({} as Record<string, (item: T) => boolean | void>, { get: (_, k: string) => state.current.opts.keys?.[k] }),
      },
    );
    const onKey = (e: KeyboardEvent) => {
      if (covered()) return;
      const move = ["j", "k", "J", "K", "ArrowDown", "ArrowUp"].includes(e.key);
      if (state.current.opts.firstKeyShows && !keyedRef.current) {
        // Nothing acts on an item nobody can see selected: before the first J/K, only J/K (to show it) count.
        if (!move || e.metaKey || e.ctrlKey || e.altKey || typingTarget(e.target) || sequencePending() || !state.current.items.length) return;
        e.preventDefault();
        keyedRef.current = true;
        setKeyed(true);
        return;
      }
      if (e.key === "Escape" && !state.current.opts.onEscape) return;
      handle(e);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [enabled]);
  // The list changed under the selection (an item left): keep it inside the list.
  const clamped = items.length ? Math.min(index, items.length - 1) : 0;
  return { index: clamped, setIndex, keyed };
}
