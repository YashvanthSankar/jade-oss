"use client";

import { minutesText, LEASE_DEFAULT_MINUTES, type Task } from "@jade/core";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { actions } from "@/lib/actions";
import { archiveMemory, keepMemory, taskNotes, type RunView, type TaskNote } from "@/lib/api";
import { hhmm, localIsoDate, longDate, projectColor, todayTasks, compareTasks } from "@/lib/derive";
import { checkpointFields, memoryWrite, reasonLines } from "@/lib/memory";
import { hideReview, unhideReview } from "@/lib/review";
import { answer, clearFlag, pause } from "@/lib/runCommands";
import { whereFor } from "@/lib/runs";
import { useJade } from "@/lib/store";
import { ui, useUi } from "@/lib/ui";
import { useListKeys } from "@/lib/useListKeys";
import { useNeedsYou, type NeedsYouRow } from "@/lib/useNeedsYou";
import { useToday } from "@/lib/useToday";
import { useListTasks, useRowFacts } from "../TaskList";
import { TaskRow } from "../TaskRow";
import { focusQuickAdd } from "../ViewHeader";
import { requestQuickAddFocus } from "../QuickAdd";
import { AgentAvatar, canControlRuns, useHandoffTargets } from "../runs/RunControls";
import { EndedRow, LiveRow, openRun, RowsSkeleton, rowsClass } from "../runs/RunRows";
export { openRun, ringTone } from "../runs/RunRows";
import { Ago } from "../ui/Ago";
import { EmptyState } from "../ui/Art";
import { Icon } from "../ui/Icon";
import { MenuButton, MenuHead, MenuItem, MenuSep } from "../ui/Menu";
import { ProjectFilter, useProjectFilter } from "../ui/ProjectFilter";
import { StateGlyph } from "../ui/StateGlyph";
import n from "./now.module.css";

/**
 * Now (redesign Task 4, mockups/now.html): the signed-in home. What needs you first, each with its one action done in
 * place; then every live agent run with its state, step and lease; what agents finished today; then today's tasks.
 *
 * Every block comes from what the API returns (GET /runs, GET /memory/review, the task store). Not shown because the
 * data doesn't exist: "Step n of m" segments, suggested answers, PR numbers and +/− lines.
 */


/** "In the last day agents finished 3 tasks and 1 claim expired." Only what happened. */
function briefLine(recent: RunView[], live: RunView[], now: number): string | null {
  const day = recent.filter((r) => r.endedAt && now - Date.parse(r.endedAt) < 24 * 3600_000);
  const done = day.filter((r) => r.outcome === "done").length;
  const expired = day.filter((r) => r.outcome === "expired").length;
  const parts = [done && `agents finished ${done} ${done === 1 ? "task" : "tasks"}`, expired && `${expired} ${expired === 1 ? "claim" : "claims"} expired`].filter(Boolean) as string[];
  if (parts.length) return `In the last day, ${parts.join(" and ")}.`;
  if (live.length) return `${live.length} ${live.length === 1 ? "agent is" : "agents are"} on a task.`;
  return null;
}

export function NowPage() {
  const router = useRouter();
  const runs = useJade((s) => s.runs);
  const role = useJade((s) => s.role);
  const keys = useJade((s) => s.agentKeys);
  const today = useToday();
  const { items, loading } = useNeedsYou();
  const [project, setProject] = useProjectFilter();
  const now = Date.now();

  useEffect(() => {
    document.title = "Jade · Now";
  }, []);

  const live = useMemo(() => (runs?.live ?? []).filter((r) => !project || r.task.projectId === project), [runs, project]);
  const midnight = useMemo(() => new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime(), [today]);
  const done = useMemo(
    () => (runs?.recent ?? []).filter((r) => r.outcome !== "expired" && r.endedAt && Date.parse(r.endedAt) >= midnight && (!project || r.task.projectId === project)),
    [runs, midnight, project],
  );
  const needs = useMemo(() => items.filter((i) => !project || i.projectId === project), [items, project]);
  const brief = runs ? briefLine(runs.recent, runs.live, now) : null;
  const hasKeys = (keys ?? []).some((k) => !k.revokedAt);

  // Keys (mockups/now.html): J/K move through what needs you, then the live runs; Enter opens (an item's field or
  // primary action, a run's page); A approves and E archives a rule; R answers a question. The selection shows once
  // the keyboard is used, and moves with no animation.
  type Pick = { id: string; item?: NeedsYouRow; run?: RunView };
  const picks = useMemo<Pick[]>(() => [...needs.map((i) => ({ id: i.id, item: i })), ...live.map((r) => ({ id: `run:${r.id}`, run: r }))], [needs, live]);
  const focusIn = (id: string, what: "field" | "primary") => {
    const el = document.querySelector(`[data-item="${CSS.escape(id)}"]`);
    const target = (what === "field" ? el?.querySelector<HTMLElement>("input,textarea") : null) ?? el?.querySelector<HTMLElement>(".btn.primary, input");
    target?.focus();
    el?.scrollIntoView({ block: "nearest" });
  };
  const nav = useListKeys(picks, {
    firstKeyShows: true,
    onOpen: (x) => (x.run ? openRun(router, x.run) : focusIn(x.id, "field")),
    onArchive: (x) => x.item?.kind === "rule" && canControlRuns(role) && void archiveEntry(x.item.memoryId!),
    keys: {
      a: (x) => (x.item?.kind === "rule" && canControlRuns(role) ? void keepEntry(x.item.memoryId!) : false),
      r: (x) => (x.item?.kind === "question" ? void focusIn(x.id, "field") : false),
    },
  });
  const selId = nav.keyed ? picks[nav.index]?.id : undefined;
  useEffect(() => {
    document.querySelectorAll("[data-now-sel]").forEach((el) => el.removeAttribute("data-now-sel"));
    if (!selId) return;
    const el = selId.startsWith("run:") ? document.querySelector(`[data-testid="live-agents"] [data-run="${CSS.escape(selId.slice(4))}"]`) : document.querySelector(`[data-item="${CSS.escape(selId)}"]`);
    el?.setAttribute("data-now-sel", "");
    el?.scrollIntoView({ block: "nearest" });
  }, [selId, picks]);

  const newTask = () => {
    if (!focusQuickAdd()) {
      requestQuickAddFocus();
      router.push("/tasks");
    }
  };

  return (
    <div className={n.page}>
      <header className={n.hdr}>
        <h1 className={n.h1}>Now</h1>
        <span className={n.sub} data-testid="mission-finding">
          {brief ?? longDate(today)}
        </span>
        <span className={n.sp} />
        <ProjectFilter value={project} onChange={setProject} className={n.hideM} />
        {role !== "viewer" && (
          <button type="button" className={`btn primary ${n.newBtn}`} onClick={newTask} aria-keyshortcuts="C">
            <Icon name="plus" size={14} />
            <span>New task</span>
            <span className="kbd">C</span>
          </button>
        )}
      </header>

      {(loading || needs.length > 0) && <NeedsYou items={needs} loading={loading} canAct={canControlRuns(role)} />}
      <LiveAgents runs={live} loading={runs === null} lease={runs?.leaseMinutes ?? LEASE_DEFAULT_MINUTES} done={done} hasKeys={hasKeys} canAct={canControlRuns(role)} />

      <TodaySection today={today} project={project} />
    </div>
  );
}

/* ---------------------------------------------------------------- Needs you */

function NeedsYou({ items, loading, canAct }: { items: NeedsYouRow[]; loading: boolean; canAct: boolean }) {
  // An answer stays in place for a moment as "Sent", so the person sees it land before the item leaves.
  const [sent, setSent] = useState<Record<string, { row: NeedsYouRow; text: string }>>({});
  const shown = useMemo(() => {
    const ids = new Set(items.map((i) => i.id));
    const ghosts = Object.values(sent)
      .filter((s) => !ids.has(s.row.id))
      .map((s) => s.row);
    return [...items, ...ghosts].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  }, [items, sent]);
  const count = items.length;

  return (
    <section className={n.sec} aria-label="Needs you" data-testid="needs-you">
      <div className={n.secH}>
        <h2>Needs you</h2>
        <span className={n.count} data-testid="needs-count">
          {loading && !count ? "" : count}
        </span>
        <span className={n.sp} />
        <Link className={`btn ghost sm ${n.hideM}`} href="/inbox">
          Open Inbox <span className="kbd">G</span>
          <span className="kbd">I</span>
        </Link>
      </div>
      {loading && !shown.length ? (
        <div className={n.needs} aria-hidden>
          {[0, 1].map((i) => (
            <div key={i} className={n.need}>
              <div className={n.needH}>
                <span className={n.skDot} />
                <span className={n.sk} style={{ width: 140 }} />
                <span className={n.sk} style={{ width: 220 }} />
              </div>
              <div className={n.needBody}>
                <span className={n.sk} style={{ width: "62%", height: 12, marginTop: 10 }} />
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className={n.needs}>
          {shown.map((row) => {
            const s = sent[row.id];
            if (s) return <SentItem key={row.id} row={row} text={s.text} />;
            if (row.kind === "question" && row.run) return <QuestionItem key={row.id} row={row} run={row.run} canAct={canAct} onSent={(text) => markSent(row, text)} />;
            if (row.kind === "rule" && row.review) return <RuleItem key={row.id} row={row} canAct={canAct} />;
            if ((row.kind === "expired" || row.kind === "handoff") && row.run) return <ClaimItem key={row.id} row={row} run={row.run} canAct={canAct} />;
            if (row.kind === "looping" && row.run) return <LoopItem key={row.id} row={row} run={row.run} canAct={canAct} />;
            return null;
          })}
        </div>
      )}
    </section>
  );

  function markSent(row: NeedsYouRow, text: string) {
    setSent((s) => ({ ...s, [row.id]: { row, text } }));
    setTimeout(
      () =>
        setSent((s) => {
          const next = { ...s };
          delete next[row.id];
          return next;
        }),
      3200,
    );
  }
}

function ItemHead({ glyph, lead, by, row, time, where }: { glyph: React.ReactNode; lead: string; by?: string; row: NeedsYouRow; time: string; where?: string }) {
  return (
    <div className={n.needH}>
      {glyph}
      <b>{lead}</b>
      {by && <span className={n.by}>{by}</span>}
      <button type="button" className={n.ref} onClick={() => row.taskId && ui.getState().openDrawer(row.taskId)} disabled={!row.taskId} title="Open the task">
        <span className="mono">{row.ref}</span>
        <span className={n.t}>{row.kind === "rule" ? (row.run?.task.title ?? "") : row.title}</span>
      </button>
      <span className={n.sp} />
      {where && <span className={`mono ${n.where}`}>{where}</span>}
      <Ago iso={time} short className={n.time} />
    </div>
  );
}

function QuestionItem({ row, run, canAct, onSent }: { row: NeedsYouRow; run: RunView; canAct: boolean; onSent: (text: string) => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const send = async () => {
    const body = text.trim();
    if (!body || busy) return;
    setBusy(true);
    if (await answer(run, body)) onSent(body);
    else setBusy(false);
  };
  return (
    <article className={n.need} data-kind="question" data-run={run.id} data-item={row.id}>
      <ItemHead glyph={<StateGlyph state="waiting_on_you" bare />} lead={`${run.agent.name} asks`} row={row} time={run.askedAt ?? run.lastSeenAt} where={whereFor(run) || undefined} />
      <div className={n.needBody}>
        <p className={n.q}>{run.question}</p>
        {canAct && (
          <form
            className={n.answer}
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
          >
            <input
              className={n.field}
              placeholder="Write an answer…"
              aria-label={`Answer ${run.agent.name}`}
              value={text}
              maxLength={2000}
              disabled={busy}
              onChange={(e) => setText(e.target.value)}
            />
            <button type="submit" className="btn primary" disabled={!text.trim() || busy}>
              {busy ? "Sending…" : "Answer"} <span className="kbd">↵</span>
            </button>
          </form>
        )}
      </div>
    </article>
  );
}

function SentItem({ row, text }: { row: NeedsYouRow; text: string }) {
  return (
    <article className={`${n.need} ${n.sentItem}`} data-item={row.id} aria-live="polite">
      <div className={n.needH}>
        <StateGlyph state="working" bare />
        <b>Answer sent</b>
        <span className="mono">{row.ref}</span>
        <span className={n.t}>{row.title}</span>
      </div>
      <div className={n.needBody}>
        <p className={n.sentText}>“{text}”</p>
        <div className={n.sent}>
          <Icon name="check" size={14} />
          Sent · {row.run?.agent.name ?? "the agent"} reads it on its next call
        </div>
      </div>
    </article>
  );
}

/** Text with `code` spans (memory entries often name commands). */
export function CodeText({ text }: { text: string }) {
  const parts = text.split(/(`[^`]+`)/g);
  return (
    <>
      {parts.map((p, i) =>
        p.startsWith("`") && p.endsWith("`") && p.length > 2 ? (
          <code key={i} className={n.code}>
            {p.slice(1, -1)}
          </code>
        ) : (
          p
        ),
      )}
    </>
  );
}

/** What a memory item asks of you, by why it waits. */
export function reviewLead(reasons: string[]): { lead: string; keep: string } {
  if (reasons.includes("agent_rule")) return { lead: "Rule to approve", keep: "Approve rule" };
  if (reasons.includes("duplicate")) return { lead: "Possible duplicate", keep: "Keep both" };
  if (reasons.includes("expired")) return { lead: "Still true?", keep: "Still true" };
  return { lead: "Memory to check", keep: "Keep" };
}

/** Keep or Archive a memory entry: it leaves the list at once; the receipt has Undo. */
export async function keepEntry(id: string) {
  hideReview(id);
  const r = await memoryWrite(() => keepMemory(id), () => "Kept. Agents read it from their next call.");
  if (!r) unhideReview(id);
}
export async function archiveEntry(id: string) {
  hideReview(id);
  const r = await memoryWrite(() => archiveMemory(id), () => "Archived. Agents won't see it.");
  if (!r) unhideReview(id);
}

function RuleItem({ row, canAct }: { row: NeedsYouRow; canAct: boolean }) {
  const it = row.review!;
  const { lead, keep } = reviewLead(it.reasons);
  const why = reasonLines(it)[0];
  const isRule = it.reasons.includes("agent_rule");
  return (
    <article className={n.need} data-kind="rule" data-memory={it.entry.id} data-item={row.id}>
      <div className={n.needH}>
        <StateGlyph state="waiting_on_you" bare />
        <b>{lead}</b>
        <span className={n.by}>from {it.entry.source.name}</span>
        {it.entry.taskRef ? (
          <button type="button" className={n.ref} onClick={() => it.entry.evidence.taskId && ui.getState().openDrawer(it.entry.evidence.taskId)} title="Open the task">
            <span className="mono">{it.entry.taskRef}</span>
          </button>
        ) : (
          <span className="mono">{it.project.key}</span>
        )}
        <span className={n.sp} />
        <Ago iso={it.entry.createdAt} short className={n.time} />
      </div>
      <div className={n.needBody}>
        <div className={n.rule}>
          <CodeText text={it.entry.text} />
        </div>
        <div className={n.needF}>
          <span className={n.meta}>{isRule ? `Every agent working in ${it.project.name} will read this.` : why}</span>
          <span className={n.sp} />
          {canAct && (
            <>
              <button type="button" className="btn ghost" onClick={() => void archiveEntry(it.entry.id)}>
                Archive
              </button>
              <button type="button" className="btn primary" onClick={() => void keepEntry(it.entry.id)}>
                {keep}
              </button>
            </>
          )}
        </div>
      </div>
    </article>
  );
}

/** A task's notes and last checkpoint, loaded when an item that names it shows (null while loading). */
export function useTaskNotes(taskRefOrId: string | undefined): { notes: TaskNote[]; checkpoint: TaskNote | null } | null {
  const [got, setGot] = useState<{ notes: TaskNote[]; checkpoint: TaskNote | null } | null>(null);
  const rev = useJade((s) => (taskRefOrId ? (s.noteRev[taskRefOrId] ?? 0) : 0));
  useEffect(() => {
    if (!taskRefOrId) return;
    let live = true;
    taskNotes(taskRefOrId)
      .then((r) => live && setGot(r))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [taskRefOrId, rev]);
  return got;
}

/** The note an agent left when it handed a task back (its last note up to a minute after the run ended). */
export function releaseNote(notes: TaskNote[] | undefined, run: RunView): TaskNote | null {
  const until = run.endedAt ? Date.parse(run.endedAt) + 60_000 : Infinity;
  const mine = (notes ?? []).filter((x) => x.kind === "note" && x.author.type === "agent" && x.author.id === run.agent.keyId && Date.parse(x.createdAt) <= until);
  return mine.sort((a, b) => a.createdAt.localeCompare(b.createdAt)).at(-1) ?? null;
}

/** Give a task to an agent (or yourself), as a task change with Undo. */
export function giveTask(taskId: string, to: { kind: "agent"; keyId: string; name: string } | { kind: "me"; id: string }) {
  if (to.kind === "me") void actions.update(taskId, { assigneeUserId: to.id, assigneeAgentKeyId: null }, { toast: { lead: "It's yours:", tail: () => " in My tasks" } });
  else void actions.update(taskId, { assigneeAgentKeyId: to.keyId, assigneeUserId: null }, { toast: { lead: `Gave it to ${to.name}:` } });
}

/** A claim that ended without the work done: the lease expired, or the agent handed the task back. */
function ClaimItem({ row, run, canAct }: { row: NeedsYouRow; run: RunView; canAct: boolean }) {
  const lease = useJade((s) => s.runs?.leaseMinutes ?? LEASE_DEFAULT_MINUTES);
  const me = useJade((s) => s.me);
  const got = useTaskNotes(run.task.id);
  const targets = useReassignTargets(run);
  const done = got?.checkpoint ? checkpointFields(got.checkpoint).done : "";
  const handoff = row.kind === "handoff";
  const note = handoff ? releaseNote(got?.notes, run) : null;
  return (
    <article className={n.need} data-kind={row.kind} data-run={run.id} data-item={row.id}>
      <ItemHead
        glyph={<StateGlyph state={handoff ? "paused" : "expired"} bare />}
        lead={handoff ? "Handed back" : "Claim expired"}
        by={`${run.agent.name} on`}
        row={row}
        time={run.endedAt ?? run.lastSeenAt}
      />
      <div className={n.needBody}>
        <p className={n.p}>
          {handoff ? (
            note ? (
              <>“{note.body}”</>
            ) : (
              <>{run.agent.name} released the task without finishing it. It is back in the queue.</>
            )
          ) : (
            <>
              No call for {minutesText(lease)}, so the lease ran out{run.endedAt ? ` at ${hhmm(run.endedAt)}` : ""} and the task went back to the queue.
            </>
          )}
          {done && (
            <>
              {" "}
              Last checkpoint: <b>{done}</b>
            </>
          )}
        </p>
        {canAct && (
          <div className={n.needF}>
            <span className={n.sp} />
            {me && (
              <button type="button" className={`btn ghost ${n.hideM}`} onClick={() => giveTask(run.task.id, { kind: "me", id: me.id })}>
                Take it myself
              </button>
            )}
            <MenuButton
              label={`Reassign ${run.task.ref}`}
              className="btn primary"
              trigger={
                <>
                  Reassign
                  <Icon name="down" size={14} />
                </>
              }
            >
              {(close) => (
                <>
                  <MenuHead>Give {run.task.ref} to</MenuHead>
                  {targets.map((t) => (
                    <MenuItem key={t.keyId} icon={<AgentAvatar name={t.name} />} close={close} right={t.keyId === run.agent.keyId ? "try again" : undefined} onSelect={() => giveTask(run.task.id, { kind: "agent", keyId: t.keyId, name: t.name })}>
                      {t.name}
                    </MenuItem>
                  ))}
                  {me && (
                    <>
                      <MenuSep />
                      <MenuItem icon="person" close={close} right="My tasks" onSelect={() => giveTask(run.task.id, { kind: "me", id: me.id })}>
                        Me
                      </MenuItem>
                    </>
                  )}
                </>
              )}
            </MenuButton>
          </div>
        )}
      </div>
    </article>
  );
}

/** Who an expired task can go to: every assignable agent in its project, its last agent included (try again). */
export function useReassignTargets(run: RunView) {
  const assignable = useJade((s) => s.assignable);
  const others = useHandoffTargets(run);
  const self = assignable.find((a) => a.keyId === run.agent.keyId && a.projectIds.includes(run.task.projectId));
  return self ? [...others, self] : others;
}

function LoopItem({ row, run, canAct }: { row: NeedsYouRow; run: RunView; canAct: boolean }) {
  const router = useRouter();
  return (
    <article className={n.need} data-kind="looping" data-run={run.id} data-item={row.id}>
      <ItemHead glyph={<StateGlyph state="looping" bare />} lead="Looping" by={`${run.agent.name} on`} row={row} time={run.loopFlag?.at ?? run.lastSeenAt} where={whereFor(run) || undefined} />
      <div className={n.needBody}>
        <p className={`${n.p} ${n.amber}`}>{run.loopFlag?.reason}</p>
        <div className={n.needF}>
          <span className={n.meta}>Jade flags the same call again and again. Look at the run, then pause it or clear the flag.</span>
          <span className={n.sp} />
          <button type="button" className={`btn ghost ${n.hideM}`} onClick={() => openRun(router, run)}>
            Open run
          </button>
          {canAct && (
            <>
              <button type="button" className="btn" onClick={() => void pause(run)}>
                Pause
              </button>
              <button type="button" className="btn primary" onClick={() => void clearFlag(run)} title="You looked: it isn't stuck">
                Clear flag
              </button>
            </>
          )}
        </div>
      </div>
    </article>
  );
}

/* ---------------------------------------------------------------- Live agents */

function LiveAgents({ runs, loading, lease, done, hasKeys, canAct }: { runs: RunView[]; loading: boolean; lease: number; done: RunView[]; hasKeys: boolean; canAct: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <section className={`${n.sec} ${n.live}`} aria-label="Live agents" data-testid="live-agents">
      <div className={n.secH}>
        <h2>Live agents</h2>
        <span className={n.count}>{loading ? "" : runs.length}</span>
        <span className={n.sp} />
        <span className={`${n.meta} ${n.hideM}`}>Leases renew on every call · {minutesText(lease)} lease</span>
      </div>
      <div className={rowsClass} role="list">
        {loading ? <RowsSkeleton /> : runs.map((r) => <LiveRow key={r.id} run={r} lease={lease} />)}
      </div>
      {!loading && runs.length === 0 && (
        <EmptyState
          art="lease"
          testId="now-empty"
          title={hasKeys ? "No agent is on a task right now." : "No agents are working yet."}
          action={
            <>
              {canAct && (
                <Link className="btn primary" href="/settings/agents">
                  Connect an agent
                </Link>
              )}
              <Link className="btn ghost" href="/docs/mission-control">
                How claims work
              </Link>
            </>
          }
        >
          When an agent claims a task it shows up here, live: its step, its lease, and any question it has for you.
        </EmptyState>
      )}
      {done.length > 0 && (
        <>
          <button type="button" className={n.doneToggle} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            <Icon name="right" size={14} />
            Ended today · {done.length}
          </button>
          {open && (
            <div className={`${rowsClass} ${n.doneRows}`} role="list" aria-label="Ended today">
              {done.map((r) => (
                <EndedRow key={r.id} run={r} />
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}

/* ---------------------------------------------------------------- Today */

function TodaySection({ today, project }: { today: Date; project: string | null }) {
  const listTasks = useListTasks();
  const projects = useJade((s) => s.projects);
  const added = useUi((u) => u.added);
  const facts = useRowFacts(today);
  const day = localIsoDate(today);
  const list = useMemo(() => {
    const ts = todayTasks(listTasks, day, new Set(Object.keys(added))).filter((t) => !project || t.projectId === project);
    return [...ts].sort((a: Task, b: Task) => lateFirst(a, b, day) || compareTasks(a, b));
  }, [listTasks, day, added, project]);
  const late = list.filter((t) => t.due && t.due < day && t.status !== "done").map((t) => t.ref);
  return (
    <section className={n.sec} aria-label="Today" id="today">
      <div className={n.secH}>
        <h2>Today</h2>
        <span className={n.count}>{list.length}</span>
        {late.length > 0 && (
          <span className={n.late}>
            · {late.slice(0, 3).join(", ")}
            {late.length > 3 ? ` and ${late.length - 3} more` : ""} {late.length > 1 ? "are" : "is"} late
          </span>
        )}
        <span className={n.sp} />
        <Link className={`btn ghost sm ${n.hideM}`} href="/tasks?view=upcoming">
          Upcoming
        </Link>
      </div>
      <div className={n.today}>
        {list.map((t) => {
          const { key, ...f } = facts(t);
          const p = projects[t.projectId];
          return <TaskRow key={key} task={t} today={day} onToday {...f} project={p ? { name: p.name, color: projectColor(p.color) } : null} />;
        })}
        {list.length === 0 && <p className={n.none}>Nothing due today, late or in progress.</p>}
      </div>
    </section>
  );
}

const lateFirst = (a: Task, b: Task, day: string) => Number(!!b.due && b.due < day) - Number(!!a.due && a.due < day);
