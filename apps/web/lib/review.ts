"use client";

import { useEffect, useMemo } from "react";
import { create } from "zustand";
import { memoryReview, type ReviewItem } from "./api";
import { store, useJade } from "./store";

/**
 * Project memory waiting for a person (GET /memory/review), shared by Now and the Inbox so moving between them never
 * refetches into a blank list. Reloads whenever memory changes (the feed bumps memoryRev). Viewers get none: they
 * can't keep or archive memory, and the sidebar doesn't count it for them.
 */
interface ReviewState {
  items: ReviewItem[] | null;
  failed: boolean;
  /** Entries hidden at once after Keep or Archive, until the next load says where they are. */
  gone: Record<string, true>;
}

const NONE: ReviewItem[] = [];

export const reviewStore = create<ReviewState>(() => ({ items: null, failed: false, gone: {} }));

let inflight: Promise<void> | null = null;
export function loadReview(): Promise<void> {
  inflight ??= memoryReview()
    .then((r) => {
      reviewStore.setState({ items: r.items, failed: false, gone: {} });
      store.getState().setReviewCount(r.count);
    })
    .catch(() => reviewStore.setState((s) => ({ failed: s.items === null })))
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/** Hides an entry now (Keep, Archive); the reload that follows the write settles it, and an Undo brings it back. */
export const hideReview = (memoryId: string) => reviewStore.setState((s) => ({ gone: { ...s.gone, [memoryId]: true } }));

/** The review list as it should show: loaded, minus what was just acted on. Empty for viewers. */
export function useReview(): ReviewItem[] | null {
  const role = useJade((s) => s.role);
  const rev = useJade((s) => s.memoryRev);
  const ready = useJade((s) => s.ready);
  const items = reviewStore((s) => s.items);
  const gone = reviewStore((s) => s.gone);
  const viewer = role === "viewer" || role === "agent";
  useEffect(() => {
    if (!ready || viewer) return;
    // Many memory changes at once (an import, a burst on the feed) make one request.
    if (!rev) return void loadReview();
    const t = setTimeout(() => void loadReview(), 150);
    return () => clearTimeout(t);
  }, [ready, viewer, rev]);
  return useMemo(() => {
    if (viewer) return NONE;
    if (!items) return null;
    return Object.keys(gone).length ? items.filter((i) => !gone[i.entry.id]) : items;
  }, [viewer, items, gone]);
}

/** Shows an entry again (a Keep or Archive that failed). */
export const unhideReview = (memoryId: string) =>
  reviewStore.setState((s) => {
    const gone = { ...s.gone };
    delete gone[memoryId];
    return { gone };
  });
