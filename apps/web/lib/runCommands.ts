"use client";

import { useEffect } from "react";
import {
  answerRun,
  ApiError,
  clearRunFlag,
  handOffRun,
  listRuns,
  pauseRun,
  resumeRun,
  type RunView,
  takeBackRun,
  undoRun,
  type UndoConflict,
} from "./api";
import { errorText } from "./actions";
import { receipt } from "./memory";
import { store, useJade } from "./store";
import { ui } from "./ui";

/**
 * What a person does to an agent run from mission control or the task drawer (Task 25), and the loader that keeps
 * the run lists fresh. Each action puts the returned run into the store at once (the feed row follows), and changes
 * to tasks or notes come with Undo, like every change in Jade.
 */

let inflight: Promise<void> | null = null;
/** Loads the live and recently ended runs (one request at a time). People only; agent keys never get here. */
export function refreshRuns(): Promise<void> {
  inflight ??= listRuns()
    .then((r) => store.getState().setRuns({ live: r.live, recent: r.recent, leaseMinutes: r.leaseMinutes }))
    .catch(() => {})
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/**
 * Keeps the run lists loaded while the app is open: at start, then every minute (quiet and lease times move without
 * a feed row), and at once when the tab comes back. Live changes arrive on the feed in between.
 */
export function useRunsLoader(): void {
  const ready = useJade((s) => s.ready);
  const role = useJade((s) => s.role);
  useEffect(() => {
    if (!ready || role === "agent") return;
    void refreshRuns();
    const t = setInterval(() => document.visibilityState === "visible" && void refreshRuns(), 60_000);
    const onVis = () => document.visibilityState === "visible" && void refreshRuns();
    document.addEventListener("visibilitychange", onVis);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [ready, role]);
}

/** Words for a failed run action. */
export function runErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    const code = (e.body as { code?: unknown } | null)?.code;
    if (e.status === 409 && code === "ended") return "That run has already ended.";
    if (e.status === 409 && code === "no_question") return "That question was already answered.";
    if (e.status === 403) return "Viewers can't change runs.";
    if (e.status === 400 && (e.body as { reason?: unknown } | null)?.reason === "looks_like_secret") return "That looks like a key or token. Jade never stores secrets.";
    if (e.status === 400) return "Jade couldn't do that. Check the agent can work in this project.";
  }
  return errorText(e).replace(" Your change was put back.", "");
}

const put = (r: RunView) => store.getState().putRun(r);
const fail = (e: unknown) => ui.getState().showToast({ lead: runErrorText(e), tone: "error" });
const after = () => void refreshRuns();

export async function pause(run: RunView): Promise<boolean> {
  try {
    put((await pauseRun(run.id)).run);
    ui.getState().showToast({ lead: `Paused. ${run.agent.name} is told to stop at its next call on`, ref: run.task.ref });
    return true;
  } catch (e) {
    fail(e);
    return false;
  }
}

export async function resume(run: RunView): Promise<boolean> {
  try {
    put((await resumeRun(run.id)).run);
    ui.getState().showToast({ lead: "Resumed", ref: run.task.ref });
    return true;
  } catch (e) {
    fail(e);
    return false;
  }
}

export async function answer(run: RunView, text: string): Promise<boolean> {
  try {
    const r = await answerRun(run.id, text);
    put(r.run);
    store.getState().bumpNotes(run.task.id);
    receipt(`Answer sent to ${run.agent.name}`, r.groupId, after);
    return true;
  } catch (e) {
    fail(e);
    return false;
  }
}

export async function takeBack(run: RunView): Promise<boolean> {
  try {
    const r = await takeBackRun(run.id);
    put(r.run);
    store.getState().mergeBase([r.task]);
    store.getState().bumpNotes(run.task.id);
    receipt(`Taken back: ${run.task.ref} is yours`, r.groupId, after);
    return true;
  } catch (e) {
    fail(e);
    return false;
  }
}

export async function handOff(run: RunView, toKeyId: string, toName: string, note?: string): Promise<boolean> {
  try {
    const r = await handOffRun(run.id, toKeyId, note);
    put(r.run);
    store.getState().mergeBase([r.task]);
    store.getState().bumpNotes(run.task.id);
    receipt(`Handed ${run.task.ref} to ${toName}`, r.groupId, after);
    return true;
  } catch (e) {
    fail(e);
    return false;
  }
}

export async function clearFlag(run: RunView): Promise<void> {
  try {
    put((await clearRunFlag(run.id)).run);
  } catch (e) {
    fail(e);
  }
}

export type UndoOutcome = { ok: true; undone: number } | { ok: false; conflicts: UndoConflict[] } | null;

/** Undo the whole run. Conflicts come back for the caller to show (keep, or restore anyway). */
export async function undoWholeRun(run: RunView, force = false): Promise<UndoOutcome> {
  try {
    const r = await undoRun(run.id, force);
    if (!r.ok) return r;
    void refreshRuns();
    ui.getState().showToast({ lead: r.undone ? `Undid ${r.undone} ${r.undone === 1 ? "change" : "changes"} from this run on` : "Nothing left to undo on", ref: run.task.ref });
    return { ok: true, undone: r.undone };
  } catch (e) {
    fail(e);
    return null;
  }
}
