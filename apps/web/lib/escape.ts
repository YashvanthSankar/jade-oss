"use client";

import { useEffect, useRef } from "react";

/**
 * One Esc closes one layer: the topmost open one. Layers rank (high first): a menu or ⌘K, a dialog, the task drawer,
 * the Ask sheet, the phone sidebar. Among equals the one opened last wins. A field that uses Esc itself (clearing
 * quick-add, cancelling an edit) calls preventDefault, and then no layer closes.
 *
 * One listener on window, in the bubble phase: it runs after React's handlers (which sit on the document), so it sees
 * their preventDefault.
 */
export const ESC_RANK = { guard: 5, sidebar: 10, ask: 20, drawer: 30, dialog: 35, menu: 40 } as const;

interface Layer {
  rank: number;
  seq: number;
  close: () => void;
}

const layers = new Map<number, Layer>();
let seq = 0;
let blocked: () => boolean = () => false;
let listening = false;

/** The layer Esc would close now (for tests and for components that need to know). */
export function topLayer(): Layer | null {
  let top: Layer | null = null;
  for (const l of layers.values()) if (!top || l.rank > top.rank || (l.rank === top.rank && l.seq > top.seq)) top = l;
  return top;
}

/** Runs the topmost layer's close for an Esc that nothing else took. Returns whether one closed. */
export function handleEscape(e: Pick<KeyboardEvent, "key" | "defaultPrevented" | "preventDefault">): boolean {
  if (e.key !== "Escape" || e.defaultPrevented || blocked()) return false;
  const top = topLayer();
  if (!top) return false;
  e.preventDefault();
  top.close();
  return true;
}

function listen() {
  if (listening || typeof window === "undefined") return;
  listening = true;
  window.addEventListener("keydown", (e) => void handleEscape(e));
}

/** Esc is someone else's right now (a Board drag cancels with it). */
export function setEscapeBlocked(fn: () => boolean) {
  blocked = fn;
}

/** Registers a layer while `open`; Esc calls `close` when it is the topmost one. */
export function registerLayer(rank: number, close: () => void): () => void {
  listen();
  const id = ++seq;
  layers.set(id, { rank, seq: id, close });
  return () => void layers.delete(id);
}

export function useEscapeLayer(open: boolean, rank: number, close: () => void) {
  const latest = useRef(close);
  useEffect(() => {
    latest.current = close;
  });
  useEffect(() => {
    if (!open) return;
    return registerLayer(rank, () => latest.current());
  }, [open, rank]);
}

/**
 * A guard on a page: while `active` (a one-time key on show, an inline "Revoke?" confirm, a form with unsaved
 * changes), Esc does `onEsc` (cancel the confirm or the form) instead of leaving the page. With no `onEsc`, Esc only
 * leaves the field the cursor is in, and nothing is lost.
 */
export function useEscGuard(active: boolean, onEsc?: () => void) {
  useEscapeLayer(active, ESC_RANK.guard, () => {
    if (onEsc) return onEsc();
    const a = document.activeElement;
    if (a instanceof HTMLElement && a.matches("input,textarea,select,[contenteditable]")) a.blur();
  });
}
