"use client";

import type { Task } from "@jade/core";
import { useEffect, useState } from "react";
import { isTempId } from "@/lib/actions";
import { ago } from "@/lib/agents";
import { addTaskNote, resumePrompt, type RunEvent, type RunMemory, type RunView, taskNotes, type TaskNote, taskRuns } from "@/lib/api";
import { dayMonth, hhmm, localIsoDate } from "@/lib/derive";
import { checkpointFields, copyText, memoryErrorText, receipt } from "@/lib/memory";
import { eventLine, leaseLeft, shortSince, whereFor } from "@/lib/runs";
import { store, useJade } from "@/lib/store";
import { ui } from "@/lib/ui";
import { useNow } from "@/lib/useNow";
import { CopyIcon } from "./Icons";
import { PAUSE_HELP, ReplyBox, RunActions, StateChip } from "./RunParts";
import d from "./drawer.module.css";
import rs from "./runs.module.css";

/** One line of the merged timeline: a note, or a run event or memory entry (Task 25). */
type Item = { at: string; key: string } & ({ type: "note"; note: TaskNote } | { type: "event"; event: RunEvent; run: RunView | undefined } | { type: "memory"; memory: RunMemory; run: RunView | undefined });

/**
 * The task's timeline in the drawer (Task 24): the last checkpoint ("done …, next …"), then notes, checkpoints and
 * system lines from people and agents, oldest first, and a field to add a note. "Copy resume prompt" copies a
 * paste-ready prompt (task, checkpoint, notes, project memory) for any agent, connected to Jade or not.
 * Task 25: the agent's live run sits on top (state, where, what it is doing, its question with a reply box, and the
 * actions), and the run's own events (claim, progress, questions, pause, resume, loop flags, the end) and the memory
 * it wrote are merged into the timeline. Lines Jade also wrote as notes (answer, take back, hand off, expiry) show once.
 */
export function Timeline({ task: t }: { task: Task }) {
  const rev = useJade((s) => s.noteRev[t.id] ?? 0);
  const runRev = useJade((s) => s.runRev[t.id] ?? 0);
  const liveFromFeed = useJade((s) => s.runs?.live.find((x) => x.task.id === t.id));
  const [runData, setRunData] = useState<{ runs: RunView[]; events: RunEvent[]; memory: RunMemory[] } | null>(null);
  const role = useJade((s) => s.role);
  const me = useJade((s) => s.me);
  const [notes, setNotes] = useState<TaskNote[] | null>(null);
  const [checkpoint, setCheckpoint] = useState<TaskNote | null>(null);
  const [failed, setFailed] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const now = useNow();
  const temp = isTempId(t.id);
  const today = localIsoDate(new Date(now));

  useEffect(() => {
    if (temp) return;
    let live = true;
    taskNotes(t.id)
      .then((r) => {
        if (!live) return;
        setNotes(r.notes);
        setCheckpoint(r.checkpoint);
        setFailed(false);
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [t.id, rev, temp]);

  useEffect(() => {
    if (temp) return;
    let live = true;
    taskRuns(t.id)
      .then((r) => live && setRunData(r))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [t.id, runRev, rev, temp]);

  useEffect(() => {
    if (!copied) return;
    const x = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(x);
  }, [copied]);

  async function copyPrompt() {
    try {
      const r = await resumePrompt(t.id);
      if (await copyText(r.prompt)) {
        setCopied(true);
        ui.getState().showToast({ lead: "Resume prompt copied. Paste it into any agent." });
      } else ui.getState().showToast({ lead: "Your browser didn't allow copying.", tone: "error" });
    } catch (e) {
      ui.getState().showToast({ lead: memoryErrorText(e), tone: "error" });
    }
  }

  async function add() {
    const body = text.trim();
    if (!body || busy) return;
    setBusy(true);
    try {
      const r = await addTaskNote(t.id, body);
      setText("");
      const bump = () => store.getState().bumpNotes(t.id);
      bump();
      receipt("Note added", r.groupId, bump);
    } catch (e) {
      ui.getState().showToast({ lead: memoryErrorText(e), tone: "error" });
    } finally {
      setBusy(false);
    }
  }

  const when = (iso: string) => (localIsoDate(new Date(iso)) === today ? hhmm(iso) : dayMonth(new Date(iso)));
  const who = (n: TaskNote) => (n.author.type === "user" && n.author.id === me?.id ? "You" : n.author.name);
  const cp = checkpoint ? checkpointFields(checkpoint) : null;
  // The latest checkpoint is the box above; the list keeps the earlier ones as history.
  const shown = notes?.filter((n) => n.id !== checkpoint?.id) ?? null;
  const runById = new Map((runData?.runs ?? []).map((x) => [x.id, x]));
  const liveRun = liveFromFeed ?? runData?.runs.find((x) => x.state !== "ended");
  const items: Item[] | null = shown
    ? [
        ...shown.map((n): Item => ({ type: "note", note: n, at: n.createdAt, key: `n${n.id}` })),
        ...(runData?.events ?? [])
          .filter((e) => !["answer", "handoff", "take_back", "expired"].includes(e.kind))
          .map((e): Item => ({ type: "event", event: e, run: runById.get(e.runId), at: e.createdAt, key: `e${e.id}` })),
        ...(runData?.memory ?? []).map((m): Item => ({ type: "memory", memory: m, run: runById.get(m.runId), at: m.createdAt, key: `m${m.id}` })),
      ].sort((a, b) => a.at.localeCompare(b.at))
    : null;

  return (
    <div className={d.sec} data-testid="timeline">
      <div className={d.tlHead}>
        <span className={d.sh}>Timeline</span>
        {!temp && (
          <button className={d.tlCopy} onClick={() => void copyPrompt()} title="A paste-ready prompt with this task, its last checkpoint, notes and the project's memory">
            <CopyIcon size={12} />
            {copied ? "Copied" : "Copy resume prompt"}
          </button>
        )}
      </div>

      {liveRun && <RunBox run={liveRun} now={now} />}

      {checkpoint && cp && (
        <div className={d.cp} data-testid="last-checkpoint">
          <div className={d.cpHead}>
            Last checkpoint · <span title={new Date(checkpoint.createdAt).toLocaleString()}>{ago(checkpoint.createdAt, now)}</span> by <b>{who(checkpoint)}</b>
          </div>
          <dl className={d.cpGrid}>
            <dt>Done</dt>
            <dd>{cp.done}</dd>
            <dt>Next</dt>
            <dd>{cp.next}</dd>
            {cp.files.length > 0 && (
              <>
                <dt>Files</dt>
                <dd className={d.cpFiles}>{cp.files.join(", ")}</dd>
              </>
            )}
            {cp.blockers && (
              <>
                <dt>Blocked</dt>
                <dd>{cp.blockers}</dd>
              </>
            )}
          </dl>
        </div>
      )}

      {failed && !notes && <div className={d.line}>Couldn&apos;t load the timeline.</div>}
      {items && items.length > 0 && (
        <ol className={d.notes} aria-label="Notes">
          {items.map((it) => {
            if (it.type === "note") {
              const n = it.note;
              return (
                <li key={it.key} className={`${d.note} ${n.kind === "system" ? d.sys : ""}`} data-kind={n.kind}>
                  <span className={`av ${n.author.type === "agent" ? "c" : "y"} ${d.nav}`}>{(n.author.name[0] ?? "?").toUpperCase()}</span>
                  <div className={d.nbody}>
                    <div className={d.nhead}>
                      <b>{who(n)}</b>
                      {n.kind === "checkpoint" && <span className={d.ntag}>checkpoint</span>}
                      {(n.data as { type?: unknown } | null)?.type === "answer" && <span className={d.ntag}>answer</span>}
                      <span className={d.when}>{when(n.createdAt)}</span>
                    </div>
                    {n.kind === "checkpoint" ? (
                      <div className={d.ntext}>
                        {checkpointFields(n).done}
                        <span className={d.nnext}> Next: {checkpointFields(n).next}</span>
                      </div>
                    ) : (
                      <div className={d.ntext}>{n.body}</div>
                    )}
                  </div>
                </li>
              );
            }
            const line = it.type === "event" ? eventLine(it.event, it.run) : { who: it.run?.agent.name ?? "Agent", tag: "remembered", text: it.memory.text, tone: "note" as const };
            const byAgent = it.type === "memory" || it.event.actor.type === "agent";
            return (
              <li key={it.key} className={`${d.note} ${line.tone === "quiet" ? d.sys : ""} ${line.tone === "alert" ? d.alert : ""}`} data-kind={it.type === "event" ? `run-${it.event.kind}` : "run-memory"}>
                <span className={`av ${byAgent ? "c" : "y"} ${d.nav}`}>{(line.who[0] ?? "?").toUpperCase()}</span>
                <div className={d.nbody}>
                  <div className={d.nhead}>
                    <b>{line.who === me?.name && !byAgent ? "You" : line.who}</b>
                    <span className={d.ntag}>{line.tag}</span>
                    <span className={d.when}>{when(it.at)}</span>
                  </div>
                  {line.text && <div className={d.ntext}>{line.text}</div>}
                </div>
              </li>
            );
          })}
        </ol>
      )}
      {notes && notes.length === 0 && !checkpoint && !(items && items.length) && <div className={d.tlEmpty}>No notes yet. Agents add notes and checkpoints here as they work.</div>}

      {role !== "viewer" && !temp && (
        <input
          className={`${d.input} ${d.noteIn}`}
          aria-label="Add a note"
          placeholder="Add a note and press Enter"
          value={text}
          maxLength={4000}
          disabled={busy}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void add();
            } else if (e.key === "Escape" && text) {
              e.preventDefault();
              e.stopPropagation();
              setText("");
            }
          }}
        />
      )}
    </div>
  );
}

/** The agent's live run on this task, on top of the timeline: what it is doing now, and what you can do. */
function RunBox({ run, now }: { run: RunView; now: number }) {
  const role = useJade((s) => s.role);
  const where = whereFor(run);
  const left = leaseLeft(run, now);
  const waiting = run.state === "waiting_on_you";
  return (
    <div className={`${rs.box} ${waiting ? rs.boxWaiting : ""}`} data-testid="run-box" data-state={run.state}>
      <div className={rs.head}>
        <div className={rs.who}>
          <span className={rs.agent}>{run.agent.name}</span>
          {where && <span className={rs.where}>{where}</span>}
        </div>
        <StateChip run={run} now={now} />
        <span className={rs.since} title="Since the claim">
          {shortSince(run.startedAt, now)}
        </span>
      </div>
      {run.state === "paused" ? (
        <p className={`${rs.line} ${rs.full}`}>Paused by {run.pausedBy?.name ?? "a person"}. {PAUSE_HELP}</p>
      ) : run.loopFlag ? (
        <p className={`${rs.line} ${rs.alertLine}`}>{run.loopFlag.reason}</p>
      ) : run.lastNote ? (
        <p className={rs.line}>
          <span className={rs.progress}>{run.lastNote}</span>
        </p>
      ) : null}
      {waiting && run.question && (
        <>
          <blockquote className={rs.question}>
            <span className={rs.qLabel}>Asked {run.askedAt ? ago(run.askedAt, now).toLowerCase() : ""}</span>
            {run.question}
          </blockquote>
          {role !== "viewer" && <ReplyBox run={run} />}
        </>
      )}
      <div className={rs.foot}>
        <span className={rs.hint}>
          Last call {ago(run.lastSeenAt, now).toLowerCase()}
          {left ? ` · ${left}` : ""}
        </span>
        <RunActions run={run} align="start" />
      </div>
    </div>
  );
}
