"use client";

import { useMemo } from "react";
import type { ReviewItem, RunView } from "./api";
import { needsYouItems, stillOpen, type NeedsYouItem } from "./now";
import { useReview } from "./review";
import { useJade } from "./store";
import { useNow } from "./useNow";

/** One item with what it points at: its run, or its memory entry (and the entry's project). */
export interface NeedsYouRow extends NeedsYouItem {
  run?: RunView;
  review?: ReviewItem;
  projectId: string | null;
}

/**
 * Everything waiting on a person right now (Now's "Needs you" and the Inbox), from the run lists and memory review in
 * the stores. `loading` until both have loaded once.
 */
export function useNeedsYou(): { items: NeedsYouRow[]; loading: boolean } {
  const runs = useJade((s) => s.runs);
  const tasks = useJade((s) => s.tasks);
  const review = useReview();
  // Expired claims age out of the list after a day: a slow clock is enough.
  const now = useNow(60_000);
  return useMemo(() => {
    const all = runs ? [...runs.live, ...runs.recent] : [];
    const byRun = new Map(all.map((r) => [r.id, r]));
    const byMemory = new Map((review ?? []).map((i) => [i.entry.id, i]));
    const items = needsYouItems(all, review ?? [], now)
      .filter((i) => stillOpen(i, i.taskId ? tasks[i.taskId] : undefined))
      .map((i): NeedsYouRow => {
        const run = i.runId ? byRun.get(i.runId) : undefined;
        const rv = i.memoryId ? byMemory.get(i.memoryId) : undefined;
        return { ...i, run, review: rv, projectId: run ? (tasks[run.task.id]?.projectId ?? run.task.projectId) : (rv?.project.id ?? null) };
      });
    return { items, loading: runs === null || review === null };
  }, [runs, review, tasks, now]);
}
