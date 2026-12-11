"use client";

import { useCallback, useSyncExternalStore } from "react";

/** List or Board, remembered per view (Ruling 32): "today", "inbox", "p:UNS". */
export type ViewMode = "list" | "board";

const KEY = "jade-view";
const listeners = new Set<() => void>();
let cache: Record<string, ViewMode> | null = null;

function readAll(): Record<string, ViewMode> {
  if (cache) return cache;
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "{}") as unknown;
    cache = raw && typeof raw === "object" ? (raw as Record<string, ViewMode>) : {};
  } catch {
    cache = {};
  }
  return cache;
}

export function getViewMode(view: string): ViewMode {
  return readAll()[view] === "board" ? "board" : "list";
}

export function setViewMode(view: string, mode: ViewMode) {
  cache = { ...readAll(), [view]: mode };
  try {
    localStorage.setItem(KEY, JSON.stringify(cache));
  } catch {
    // private mode: the choice lasts for this page only
  }
  listeners.forEach((l) => l());
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  const onStorage = (e: StorageEvent) => {
    if (e.key !== KEY) return;
    cache = null;
    fn();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(fn);
    window.removeEventListener("storage", onStorage);
  };
}

/** The view's mode and a setter. Views that have no Board pass null and always get "list". */
export function useViewMode(view: string | null): [ViewMode, (m: ViewMode) => void] {
  const mode = useSyncExternalStore(
    subscribe,
    () => (view ? getViewMode(view) : "list"),
    () => "list" as ViewMode,
  );
  const set = useCallback((m: ViewMode) => view && setViewMode(view, m), [view]);
  return [mode, set];
}

/** The view id of a path, if that view has a Board: My tasks (Today, No date) and project pages; `view` is the ?view= of /tasks. */
export function boardViewOf(pathname: string, view: string | null = null): string | null {
  const [, a, b] = pathname.split("/");
  if (a === "today") return a;
  // My tasks: Today keeps its Board; No date is the old task Inbox (its remembered choice too); Upcoming is list-only.
  if (a === "tasks") return view === "upcoming" ? null : view === "nodate" ? "inbox" : "today";
  if (a === "p" && b) return `p:${b.toUpperCase()}`;
  return null;
}
