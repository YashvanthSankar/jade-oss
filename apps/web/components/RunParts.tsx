"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { RunView, UndoConflict } from "@/lib/api";
import { answer, clearFlag, handOff, pause, resume, takeBack, undoWholeRun } from "@/lib/runCommands";
import { runChip } from "@/lib/runs";
import { useJade } from "@/lib/store";
import r from "./runs.module.css";

/**
 * The pieces of an agent run that mission control and the task drawer share (Task 25): the state chip, the reply box
 * for a question, and the actions (pause or resume, take back, hand off, undo the run, clear a loop flag). Colour
 * only where it means something: green while working, amber when it waits on you, red when it loops.
 */

export function StateChip({ run, now }: { run: RunView; now: number }) {
  const c = runChip(run, now);
  return (
    <span className={`${r.chip} ${r[c.tone]}`} data-state={c.display}>
      {c.tone === "live" ? <span className="live" aria-hidden /> : <i className={r.mark} aria-hidden />}
      {c.label}
    </span>
  );
}

/** Words that never overclaim: Jade asks the agent to stop; it can't reach into someone's computer. */
export const PAUSE_HELP = "Jade tells the agent at its next call about this task, and it stops there. It can't stop a process on someone's computer.";

/** The reply box under an agent's question. Enter sends; Shift+Enter starts a new line. */
export function ReplyBox({ run, autoFocus = false }: { run: RunView; autoFocus?: boolean }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (autoFocus) ref.current?.focus();
  }, [autoFocus]);
  const send = async () => {
    const body = text.trim();
    if (!body || busy) return;
    setBusy(true);
    if (await answer(run, body)) setText("");
    setBusy(false);
  };
  return (
    <form
      className={r.reply}
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <textarea
        ref={ref}
        rows={1}
        className={r.replyIn}
        aria-label={`Answer ${run.agent.name}`}
        placeholder={`Answer ${run.agent.name}…`}
        value={text}
        maxLength={2000}
        disabled={busy}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            void send();
          }
        }}
      />
      <button type="submit" className="btn primary" disabled={!text.trim() || busy}>
        {busy ? "Sending…" : "Send"}
      </button>
    </form>
  );
}

type Panel = null | "handoff" | "undo" | { conflicts: UndoConflict[] };

/**
 * A run's actions. Live runs: Pause or Resume, Take back, Hand off (to an agent that can work in the task's project),
 * Undo run, and Clear flag when it loops. Ended runs: Undo run only. Viewers see none.
 */
export function RunActions({ run, align = "end" }: { run: RunView; align?: "start" | "end" }) {
  const role = useJade((s) => s.role);
  const assignable = useJade((s) => s.assignable);
  const tasks = useJade((s) => s.tasks);
  const [panel, setPanel] = useState<Panel>(null);
  const [busy, setBusy] = useState(false);
  const [to, setTo] = useState("");
  const [note, setNote] = useState("");
  const projectId = tasks[run.task.id]?.projectId ?? run.task.projectId;
  const targets = useMemo(() => assignable.filter((a) => a.keyId !== run.agent.keyId && a.projectIds.includes(projectId)), [assignable, run.agent.keyId, projectId]);
  if (role === "viewer" || role === "agent") return null;
  const live = run.state !== "ended";
  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    await fn();
    setBusy(false);
  };
  const undo = async (force: boolean) => {
    setBusy(true);
    const res = await undoWholeRun(run, force);
    setBusy(false);
    if (res && !res.ok) setPanel({ conflicts: res.conflicts });
    else if (res) setPanel(null);
  };

  if (panel === "handoff") {
    const target = targets.find((t) => t.keyId === to);
    return (
      <form
        className={r.panel}
        aria-label={`Hand ${run.task.ref} to another agent`}
        onSubmit={(e) => {
          e.preventDefault();
          if (!target) return;
          void act(async () => {
            if (await handOff(run, target.keyId, target.name, note.trim() || undefined)) setPanel(null);
          });
        }}
      >
        <p className={r.panelLead}>
          Hand <span className="mono">{run.task.ref}</span> to another agent. It gets a handoff note built from this run: progress, the last checkpoint and the memory it wrote.
        </p>
        {targets.length === 0 ? (
          <p className={r.panelHelp}>No other agent can work in this project. Give a key access to it on the Agents page.</p>
        ) : (
          <div className={r.panelRow}>
            <select className={r.select} aria-label="Agent" value={to} onChange={(e) => setTo(e.target.value)}>
              <option value="">Choose an agent</option>
              {targets.map((t) => (
                <option key={t.keyId} value={t.keyId}>
                  {t.name}
                </option>
              ))}
            </select>
            <input className={r.noteIn} aria-label="Note for the next agent" placeholder="Note for the next agent (optional)" value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} />
          </div>
        )}
        <div className={r.panelFoot}>
          <button type="button" className="btn" onClick={() => setPanel(null)} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={!target || busy}>
            {busy ? "Handing off…" : "Hand off"}
          </button>
        </div>
      </form>
    );
  }

  if (panel === "undo" || (panel && typeof panel === "object")) {
    const conflicts = typeof panel === "object" ? panel.conflicts : null;
    return (
      <div className={r.panel} role="group" aria-label={`Undo run on ${run.task.ref}`}>
        {conflicts ? (
          <p className={r.panelLead}>
            {conflicts.length === 1 ? "One thing this run changed was" : `${conflicts.length} things this run changed were`} changed again since ({[...new Set(conflicts.map((c) => c.field))].join(", ")}).
            Restoring puts this run&apos;s before-values back over them.
          </p>
        ) : (
          <p className={r.panelLead}>
            Undo everything this run changed in Jade: the claim, statuses, edits, new tasks, notes and memory. Code and commits are not touched.
          </p>
        )}
        <div className={r.panelFoot}>
          <button type="button" className="btn" onClick={() => setPanel(null)} disabled={busy}>
            {conflicts ? "Keep current" : "Cancel"}
          </button>
          <button type="button" className={`btn ${r.dangerBtn}`} onClick={() => void undo(!!conflicts)} disabled={busy}>
            {busy ? "Undoing…" : conflicts ? "Restore anyway" : "Undo run"}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className={`${r.actions} ${align === "start" ? r.start : ""}`}>
      {live && run.loopFlag && (
        <button type="button" className={r.act} onClick={() => void act(() => clearFlag(run))} disabled={busy} title="You looked: it isn't stuck">
          Clear flag
        </button>
      )}
      {live &&
        (run.state === "paused" ? (
          <button type="button" className={r.act} onClick={() => void act(() => resume(run))} disabled={busy}>
            Resume
          </button>
        ) : (
          <button type="button" className={r.act} onClick={() => void act(() => pause(run))} disabled={busy} title={PAUSE_HELP}>
            Pause
          </button>
        ))}
      {live && (
        <button type="button" className={r.act} onClick={() => void act(() => takeBack(run))} disabled={busy} title="Release the claim and assign the task to you">
          Take back
        </button>
      )}
      {live && (
        <button type="button" className={r.act} onClick={() => setPanel("handoff")} disabled={busy}>
          Hand off
        </button>
      )}
      <button type="button" className={`${r.act} ${r.quietAct}`} onClick={() => setPanel("undo")} disabled={busy}>
        Undo run
      </button>
    </div>
  );
}
