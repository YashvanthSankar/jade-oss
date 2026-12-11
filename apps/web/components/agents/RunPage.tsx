"use client";

import { LEASE_DEFAULT_MINUTES, minutesText, runDisplay } from "@jade/core";
import Link from "next/link";
import { notFound, useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { addTaskNote, ApiError, getRun, taskRuns, type RunEvent, type RunMemory, type RunView, type TaskNote } from "@/lib/api";
import { dueInfo, hhmm, localIsoDate, projectColor } from "@/lib/derive";
import { STATUS_LABEL } from "@/lib/labels";
import { checkpointFields, KIND_ONE } from "@/lib/memory";
import { answer, handOff, pause, resume, takeBack } from "@/lib/runCommands";
import { leaseLeft, OUTCOME, shortDuration, usageText, whereFor } from "@/lib/runs";
import { isTyping, sequencePending } from "@/lib/shortcuts";
import { store, useJade } from "@/lib/store";
import { ui } from "@/lib/ui";
import { useNow } from "@/lib/useNow";
import { useTaskNotes } from "../now/NowPage";
import { AgentAvatar, canControlRuns, RunMenu, useHandoffTargets } from "../runs/RunControls";
import { runHref } from "../runs/RunRows";
import { Ago } from "../ui/Ago";
import { Icon } from "../ui/Icon";
import { LeaseRing } from "../ui/LeaseRing";
import { MenuButton, MenuHead, MenuItem, MenuSep } from "../ui/Menu";
import { StateGlyph } from "../ui/StateGlyph";
import { ringTone } from "../runs/RunRows";
import p from "./run.module.css";

/**
 * One agent run (redesign Task 6, mockups/run.html): its lease ring, state and one primary action by state (Answer
 * while it waits on you, Pause while it works, Resume while paused), Take back (T), Hand off (H), and Undo run behind a
 * confirm in the ⋯ menu. The timeline merges the run's events with the checkpoints, notes and memory it wrote, and
 * ends with a "now" line while the run is live. The aside has the task and the last checkpoint.
 *
 * Not shown because the API has no data for them: "Memory used" (memory reads), a plan with numbered steps, and Proof.
 */

/** The run in the store (kept current by the feed), else what the page fetched. */
function useRun(id: string): { run: RunView | null; events: RunEvent[] | null; missing: boolean } {
  const fromStore = useJade((s) => s.runs?.live.find((r) => r.id === id) ?? s.runs?.recent.find((r) => r.id === id) ?? null);
  const [fetched, setFetched] = useState<{ run: RunView; events: RunEvent[] } | null>(null);
  const [missing, setMissing] = useState(false);
  const run = fromStore ?? fetched?.run ?? null;
  const stamp = run ? `${run.state}|${run.lastSeenAt}|${run.endedAt ?? ""}|${run.answeredAt ?? ""}|${run.askedAt ?? ""}|${run.loopFlag?.at ?? ""}` : "";
  useEffect(() => {
    let live = true;
    getRun(id)
      .then((r) => live && setFetched(r))
      .catch((e) => live && e instanceof ApiError && (e.status === 404 || e.status === 400) && setMissing(true));
    return () => {
      live = false;
    };
  }, [id, stamp]);
  return { run, events: fetched?.events ?? null, missing };
}

type Line =
  | { kind: "event"; at: string; e: RunEvent }
  | { kind: "checkpoint"; at: string; note: TaskNote; n: number }
  | { kind: "note"; at: string; note: TaskNote }
  | { kind: "memory"; at: string; m: RunMemory };

export function RunPage({ id }: { id: string }) {
  const router = useRouter();
  const role = useJade((s) => s.role);
  const canAct = canControlRuns(role);
  const { run, events, missing } = useRun(id);
  const runs = useJade((s) => s.runs);
  const lease = runs?.leaseMinutes ?? LEASE_DEFAULT_MINUTES;
  const now = useNow(15_000);
  const got = useTaskNotes(run?.task.id);
  const [memory, setMemory] = useState<RunMemory[]>([]);
  const answerRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (run) document.title = `Jade · ${run.agent.name} on ${run.task.ref}`;
  }, [run]);
  const taskId = run?.task.id;
  const memRev = useJade((s) => s.memoryRev);
  useEffect(() => {
    if (!taskId) return;
    let live = true;
    taskRuns(taskId)
      .then((r) => live && setMemory(r.memory.filter((m) => m.runId === id)))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [taskId, id, memRev]);

  // Previous and next run: the list it sits in (live, or ended).
  const siblings = useMemo(() => {
    if (!run || !runs) return [];
    return run.state === "ended" ? runs.recent : runs.live;
  }, [run, runs]);
  const at = siblings.findIndex((r) => r.id === id);
  const prev = at > 0 ? siblings[at - 1] : null;
  const next = at >= 0 && at < siblings.length - 1 ? siblings[at + 1] : null;

  const lines = useMemo((): Line[] => {
    if (!run) return [];
    const from = Date.parse(run.startedAt) - 1000;
    const to = run.endedAt ? Date.parse(run.endedAt) + 60_000 : Infinity;
    const within = (iso: string) => Date.parse(iso) >= from && Date.parse(iso) <= to;
    const out: Line[] = (events ?? []).map((e) => ({ kind: "event", at: e.createdAt, e }));
    let n = 0;
    for (const note of [...(got?.notes ?? [])].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
      if (!within(note.createdAt) || note.deletedAt) continue;
      if (note.kind === "checkpoint") out.push({ kind: "checkpoint", at: note.createdAt, note, n: ++n });
      else if (note.kind === "note") out.push({ kind: "note", at: note.createdAt, note });
    }
    for (const m of memory) out.push({ kind: "memory", at: m.createdAt, m });
    return out.sort((a, b) => a.at.localeCompare(b.at));
  }, [run, events, got, memory]);

  // Keys (mockups/run.html): P pause or resume, T take back, H hand off, Enter answers, J / K next and previous run.
  useEffect(() => {
    if (!run) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented || isTyping(document.activeElement) || sequencePending()) return;
      const u = ui.getState();
      if (u.palette || u.drawerId || document.querySelector('[role="menu"],[role="alertdialog"],[aria-modal="true"]')) return;
      const k = e.key.toLowerCase();
      const live = run.state !== "ended";
      if (k === "j" && next) router.push(runHref(next));
      else if (k === "k" && prev) router.push(runHref(prev));
      else if (!canAct || !live) return;
      else if (k === "p") void (run.state === "paused" ? resume(run) : pause(run));
      else if (k === "t") void takeBack(run);
      else if (k === "h") document.querySelector<HTMLButtonElement>("[data-handoff] button")?.click();
      else if (e.key === "Enter" && run.state === "waiting_on_you" && !(document.activeElement instanceof HTMLButtonElement)) answerRef.current?.focus();
      else return;
      e.preventDefault();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [run, next, prev, canAct, router]);

  if (missing && !run) notFound();
  if (!run) return <RunSkeleton />;

  const d = runDisplay(run, now);
  const live = run.state !== "ended";
  const where = whereFor(run);
  const leaseText = !live
    ? `${OUTCOME[run.outcome ?? "done"]}${run.handedTo ? ` to ${run.handedTo.name}` : ""} ${run.endedAt ? `at ${hhmm(run.endedAt)}` : ""}`
    : run.state === "paused"
      ? `Paused by ${run.pausedBy?.name ?? "a person"} · the lease is held`
      : (leaseLeft(run, now) ?? "");
  const lastQuestionId = [...(events ?? [])].reverse().find((e) => e.kind === "question")?.id;

  return (
    <div className={p.page}>
      <header className={p.hdr}>
        <nav className={p.crumb} aria-label="Breadcrumb">
          <Link href="/agents">Agents</Link>
          <Icon name="right" size={14} />
          <Link href={live ? "/agents" : "/agents?tab=history"}>{live ? "Live" : "History"}</Link>
          <Icon name="right" size={14} />
          <span className="mono" title={run.id}>
            run_{run.id.slice(0, 4)}
          </span>
        </nav>
        <span className={p.sp} />
        <button type="button" className={p.iconbtn} aria-label="Previous run" title="Previous run (K)" disabled={!prev} onClick={() => prev && router.push(runHref(prev))}>
          <Icon name="up" />
        </button>
        <button type="button" className={p.iconbtn} aria-label="Next run" title="Next run (J)" disabled={!next} onClick={() => next && router.push(runHref(next))}>
          <Icon name="down" />
        </button>
      </header>

      <section className={p.head} aria-label="Run">
        <LeaseRing expiresAt={run.leaseExpiresAt} leaseMinutes={lease} size={44} tone={live ? ringTone(run) : "paused"} label={live} className={p.bigring} />
        <div className={p.headMain}>
          <h1 className={p.title}>
            <span className="mono">{run.task.ref}</span>
            <span>{run.task.title}</span>
          </h1>
          <div className={p.meta} data-testid="run-meta">
            <StateGlyph state={d} />
            <span className={p.who}>
              <AgentAvatar name={run.agent.name} />
              {run.agent.name}
            </span>
            {where && <span className="mono">{where}</span>}
            <span>
              Claimed <Ago iso={run.startedAt} />
            </span>
            <span data-testid="lease-text">{leaseText}</span>
          </div>
        </div>
        {canAct && <Actions run={run} onAnswer={() => answerRef.current?.focus()} />}
      </section>

      <nav className={p.tabs} role="tablist" aria-label="Run">
        <button type="button" role="tab" aria-selected className={p.tab}>
          Timeline <span className={p.c}>{lines.length || ""}</span>
        </button>
      </nav>

      <div className={p.body}>
        <div className={p.main}>
          <ol className={p.tl} aria-label="Timeline" data-testid="run-timeline">
            {events === null && (
              <li className={p.ev}>
                <span className={p.tt} />
                <span className={p.nd}>
                  <i />
                </span>
                <span className={p.sk} />
              </li>
            )}
            {lines.map((l) => (
              <TimelineLine key={`${l.kind}-${l.kind === "event" ? l.e.id : l.kind === "memory" ? l.m.id : l.note.id}`} line={l} run={run} lease={lease} current={l.kind === "event" && l.e.id === lastQuestionId} canAct={canAct} answerRef={answerRef} events={events ?? []} />
            ))}
            {live && (
              <li className={`${p.ev} ${p.nowline}`} data-kind="now">
                <span className={p.tt}>now</span>
                <span className={p.nd}>
                  <i className={p[`dot_${d}`]} />
                </span>
                <span className={p.tx}>
                  {d === "waiting_on_you"
                    ? "Waiting for your answer"
                    : d === "paused"
                      ? `Paused by ${run.pausedBy?.name ?? "a person"}. It stops at its next call about the task.`
                      : d === "looping"
                        ? "Looping. Look at the last steps, then pause it or clear the flag."
                        : d === "quiet"
                          ? `Quiet: no call for ${shortDuration(now - Date.parse(run.lastSeenAt))}`
                          : "Working"}
                  {d !== "paused" && (
                    <>
                      {" "}
                      · last call <Ago iso={run.lastSeenAt} />
                    </>
                  )}
                </span>
              </li>
            )}
          </ol>
          {live && canAct && run.state !== "waiting_on_you" && <Steer run={run} />}
        </div>
        <Aside run={run} checkpoint={got?.checkpoint ?? null} />
      </div>
    </div>
  );
}

function Actions({ run, onAnswer }: { run: RunView; onAnswer: () => void }) {
  const targets = useHandoffTargets(run);
  const live = run.state !== "ended";
  if (!live)
    return (
      <div className={p.acts}>
        <button type="button" className="btn" onClick={() => ui.getState().openDrawer(run.task.id)}>
          Open {run.task.ref}
        </button>
        <RunMenu run={run} label="More" onOpenTask={() => ui.getState().openDrawer(run.task.id)} />
      </div>
    );
  const primary =
    run.state === "waiting_on_you" ? (
      <button type="button" className="btn primary" onClick={onAnswer} data-primary>
        Answer <span className="kbd">↵</span>
      </button>
    ) : run.state === "paused" ? (
      <button type="button" className="btn primary" onClick={() => void resume(run)} data-primary>
        <Icon name="play" size={14} />
        Resume <span className="kbd">P</span>
      </button>
    ) : (
      <button type="button" className="btn primary" onClick={() => void pause(run)} data-primary>
        <Icon name="pause" size={14} />
        Pause <span className="kbd">P</span>
      </button>
    );
  return (
    <div className={p.acts}>
      <button type="button" className={`btn ghost ${p.hideM}`} onClick={() => void takeBack(run)} title="Release the claim and give the task to you">
        <Icon name="takeback" size={14} />
        Take back <span className="kbd">T</span>
      </button>
      <span data-handoff>
        <MenuButton
          label="Hand off"
          className="btn"
          trigger={
            <>
              <Icon name="handoff" size={14} />
              Hand off <span className="kbd">H</span>
            </>
          }
        >
          {(close) => (
            <>
              <MenuHead>Hand off to</MenuHead>
              {targets.length === 0 ? (
                <MenuItem close={close} disabled onSelect={() => {}}>
                  No other agent can work here
                </MenuItem>
              ) : (
                targets.map((t) => (
                  <MenuItem key={t.keyId} icon={<AgentAvatar name={t.name} />} close={close} onSelect={() => void handOff(run, t.keyId, t.name)}>
                    {t.name}
                  </MenuItem>
                ))
              )}
              <MenuSep />
              <MenuItem icon="person" close={close} right="My tasks" onSelect={() => void takeBack(run)}>
                Me
              </MenuItem>
            </>
          )}
        </MenuButton>
      </span>
      {run.state === "waiting_on_you" && (
        <button type="button" className={`btn ${p.hideM}`} onClick={() => void pause(run)}>
          Pause <span className="kbd">P</span>
        </button>
      )}
      {primary}
      <RunMenu run={run} label="More" keys onOpenTask={() => ui.getState().openDrawer(run.task.id)} />
    </div>
  );
}

function TimelineLine({
  line,
  run,
  lease,
  current,
  canAct,
  answerRef,
  events,
}: {
  line: Line;
  run: RunView;
  lease: number;
  current: boolean;
  canAct: boolean;
  answerRef: React.RefObject<HTMLInputElement | null>;
  events: RunEvent[];
}) {
  const time = <span className={p.tt}>{hhmm(line.at)}</span>;
  if (line.kind === "checkpoint") {
    const f = checkpointFields(line.note);
    return (
      <li className={`${p.ev} ${p.cp}`} data-kind="checkpoint">
        {time}
        <span className={p.nd}>
          <Icon name="bookmark" size={14} />
        </span>
        <span className={p.tx}>
          <b>Checkpoint {line.n}</b> · {f.done || line.note.body}
          {(f.next || f.files.length > 0 || f.blockers) && (
            <span className={p.sub}>
              {f.next && <span>Next: {f.next}</span>}
              {f.files.length > 0 && <span className="mono">{f.files.slice(0, 4).join(", ")}{f.files.length > 4 ? ` and ${f.files.length - 4} more` : ""}</span>}
              {f.blockers && <span className={p.amber}>Blocked: {f.blockers}</span>}
            </span>
          )}
        </span>
      </li>
    );
  }
  if (line.kind === "note") {
    const mine = line.note.author.type !== "agent";
    return (
      <li className={p.ev} data-kind="note">
        {time}
        <span className={p.nd}>{mine ? <span className={`av ${p.tinyAv}`}>{line.note.author.name[0]?.toUpperCase()}</span> : <i />}</span>
        <span className={p.tx}>
          <b>{mine ? `${line.note.author.name}:` : "Note:"}</b> {line.note.body}
        </span>
      </li>
    );
  }
  if (line.kind === "memory") {
    return (
      <li className={p.ev} data-kind="memory">
        {time}
        <span className={p.nd}>
          <Icon name="memory" size={14} />
        </span>
        <span className={p.tx}>
          <b>Saved a {KIND_ONE[line.m.kind as keyof typeof KIND_ONE]?.toLowerCase() ?? "memory entry"}</b> · {line.m.text}
          {line.m.status === "needs_review" && <span className={p.meta2}> waits for your OK in the Inbox</span>}
        </span>
      </li>
    );
  }
  const e = line.e;
  switch (e.kind) {
    case "claim": {
      const restored = !!(e.data as { restored?: unknown } | null)?.restored;
      return (
        <li className={p.ev} data-kind="claim">
          {time}
          <span className={p.nd}>
            <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden>
              <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeDasharray="1.5 2.25" strokeLinecap="round" />
            </svg>
          </span>
          <span className={p.tx}>
            <b>{restored ? `Holds ${run.task.ref} again` : `Claimed ${run.task.ref}`}</b>
            <span className={p.meta2}>{minutesText(lease)} lease, renews on every call</span>
          </span>
        </li>
      );
    }
    case "progress":
      return (
        <li className={p.ev} data-kind="progress">
          {time}
          <span className={p.nd}>
            <i />
          </span>
          <span className={p.tx}>{e.body}</span>
        </li>
      );
    case "question": {
      const ans = events.find((x) => x.kind === "answer" && x.createdAt >= e.createdAt);
      const waiting = current && run.state === "waiting_on_you";
      return (
        <li className={p.ev} data-kind="question">
          {time}
          <span className={p.nd}>
            <StateGlyph state={waiting ? "waiting_on_you" : "ended"} bare />
          </span>
          <span className={p.tx}>
            <b>Asked you</b>
            <div className={`${p.qcard} ${waiting ? p.waiting : ""}`}>
              <p>{e.body}</p>
              {waiting && canAct ? (
                <AnswerForm run={run} inputRef={answerRef} />
              ) : ans ? (
                <div className={p.ans}>
                  <span>
                    <b>{ans.actor.name}:</b> {ans.body ?? (current ? run.answer : "")}
                  </span>
                  <span className={p.meta2}>
                    <Icon name="check" size={14} />
                    Answered {hhmm(ans.createdAt)}
                  </span>
                </div>
              ) : null}
            </div>
          </span>
        </li>
      );
    }
    case "answer":
      return null;
    case "pause":
    case "resume":
      return (
        <li className={p.ev} data-kind={e.kind}>
          {time}
          <span className={p.nd}>
            <StateGlyph state={e.kind === "pause" ? "paused" : "working"} bare />
          </span>
          <span className={p.tx}>
            <b>{e.kind === "pause" ? "Paused" : "Resumed"}</b> by {e.actor.name}
            {e.kind === "pause" && <span className={p.meta2}>It stops at its next call about the task.</span>}
          </span>
        </li>
      );
    case "loop": {
      const cleared = !!(e.data as { cleared?: unknown } | null)?.cleared;
      return (
        <li className={`${p.ev} ${cleared ? "" : p.amberLine}`} data-kind="loop">
          {time}
          <span className={p.nd}>
            <StateGlyph state={cleared ? "working" : "looping"} bare />
          </span>
          <span className={p.tx}>{cleared ? `${e.actor.name} cleared the loop flag` : e.body}</span>
        </li>
      );
    }
    case "expired":
      return (
        <li className={`${p.ev} ${p.redLine}`} data-kind="expired">
          {time}
          <span className={p.nd}>
            <StateGlyph state="expired" bare />
          </span>
          <span className={p.tx}>No call for {minutesText(lease)}: the lease expired and the task went back to the queue.</span>
        </li>
      );
    case "handoff":
      return (
        <li className={p.ev} data-kind="handoff">
          {time}
          <span className={p.nd}>
            <Icon name="handoff" size={14} />
          </span>
          <span className={p.tx}>
            <b>Handed to {(e.data as { toName?: string } | null)?.toName ?? "another agent"}</b> by {e.actor.name}
            {e.body && <span className={p.sub}>“{e.body}”</span>}
          </span>
        </li>
      );
    case "take_back":
      return (
        <li className={p.ev} data-kind="take_back">
          {time}
          <span className={p.nd}>
            <Icon name="takeback" size={14} />
          </span>
          <span className={p.tx}>
            <b>Taken back</b> by {e.actor.name}
          </span>
        </li>
      );
    case "end": {
      const o = (e.data as { outcome?: keyof typeof OUTCOME } | null)?.outcome ?? "done";
      const usage = usageText(run.usage);
      return (
        <li className={p.ev} data-kind="end">
          {time}
          <span className={p.nd}>
            <StateGlyph state={o === "expired" ? "expired" : "ended"} bare />
          </span>
          <span className={p.tx}>
            <b>{o === "done" ? "Finished: the task is done" : o === "released" ? "Released the task" : OUTCOME[o]}</b>
            {usage && <span className={p.meta2}>reported {usage}</span>}
          </span>
        </li>
      );
    }
    default:
      return null;
  }
}

function AnswerForm({ run, inputRef }: { run: RunView; inputRef: React.RefObject<HTMLInputElement | null> }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <form
      className={p.row2}
      onSubmit={async (e) => {
        e.preventDefault();
        const body = text.trim();
        if (!body || busy) return;
        setBusy(true);
        if (await answer(run, body)) setText("");
        setBusy(false);
      }}
    >
      <input ref={inputRef} className={p.field} placeholder="Write an answer…" aria-label={`Answer ${run.agent.name}`} value={text} maxLength={2000} disabled={busy} onChange={(e) => setText(e.target.value)} />
      <button type="submit" className="btn primary" disabled={!text.trim() || busy}>
        {busy ? "Sending…" : "Answer"} <span className="kbd">↵</span>
      </button>
    </form>
  );
}

/** A note to the agent: it goes on the task's timeline, and the agent sees it the next time it reads the task. */
function Steer({ run }: { run: RunView }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <form
      className={p.steer}
      onSubmit={async (e) => {
        e.preventDefault();
        const body = text.trim();
        if (!body || busy) return;
        setBusy(true);
        try {
          await addTaskNote(run.task.id, body);
          setText("");
          store.getState().bumpNotes(run.task.id);
          ui.getState().showToast({ lead: `Note added to`, ref: run.task.ref });
        } catch {
          ui.getState().showToast({ lead: "Couldn't add the note. Try again.", tone: "error" });
        } finally {
          setBusy(false);
        }
      }}
    >
      <input className={p.field} placeholder={`Add a note for ${run.agent.name}…`} aria-label={`Note for ${run.agent.name}`} value={text} maxLength={2000} disabled={busy} onChange={(e) => setText(e.target.value)} />
      <span className={p.meta2}>It goes on {run.task.ref}&apos;s timeline. The agent sees it the next time it reads the task.</span>
    </form>
  );
}

function Aside({ run, checkpoint }: { run: RunView; checkpoint: TaskNote | null }) {
  const task = useJade((s) => s.tasks[run.task.id]);
  const project = useJade((s) => (task ? s.projects[task.projectId] : s.projects[run.task.projectId]));
  const agents = useJade((s) => s.agents);
  const me = useJade((s) => s.me);
  const today = localIsoDate(new Date());
  const due = task?.due ? dueInfo(task.due, today) : null;
  const status = (task?.status ?? run.task.status) as keyof typeof STATUS_LABEL;
  const owner = task?.assigneeAgentKeyId ? (agents[task.assigneeAgentKeyId] ?? "An agent") : task?.assigneeUserId ? (task.assigneeUserId === me?.id ? "You" : "Someone else") : "No one";
  const f = checkpoint ? checkpointFields(checkpoint) : null;
  const usage = usageText(run.usage);
  return (
    <aside className={p.aside}>
      <div className={p.box}>
        <h3>Task</h3>
        <div className={p.card}>
          <button type="button" className={p.cardTitle} onClick={() => ui.getState().openDrawer(run.task.id)}>
            {task?.title ?? run.task.title}
          </button>
          <dl className={p.kv}>
            <dt>Status</dt>
            <dd>{STATUS_LABEL[status] ?? status}</dd>
            {project && (
              <>
                <dt>Project</dt>
                <dd>
                  <span className="dot" style={{ background: projectColor(project.color) }} />
                  {project.name}
                </dd>
              </>
            )}
            <dt>Due</dt>
            <dd className={due?.tone === "late" ? p.red : ""}>{due ? due.text : <span className={p.i3}>No date</span>}</dd>
            <dt>Assignee</dt>
            <dd>{owner}</dd>
            {usage && (
              <>
                <dt>Usage</dt>
                <dd>{usage}</dd>
              </>
            )}
          </dl>
        </div>
      </div>
      {f && (
        <div className={p.box}>
          <h3>Last checkpoint</h3>
          <div className={p.card}>
            <div className={p.cpHead}>
              <Icon name="bookmark" size={14} />
              <b>{f.done || checkpoint!.body}</b>
            </div>
            {f.next && <p className={p.cpNext}>Next: {f.next}</p>}
            <span className={p.meta2}>
              {hhmm(checkpoint!.createdAt)} · by {checkpoint!.author.name}
            </span>
          </div>
        </div>
      )}
    </aside>
  );
}

function RunSkeleton() {
  return (
    <div className={p.page} aria-busy>
      <header className={p.hdr}>
        <span className={p.sk} style={{ width: 180 }} />
      </header>
      <section className={p.head}>
        <span className={p.skRing} />
        <div className={p.headMain}>
          <span className={p.sk} style={{ width: "48%", height: 22 }} />
          <span className={p.sk} style={{ width: "70%", marginTop: 12 }} />
        </div>
      </section>
    </div>
  );
}
