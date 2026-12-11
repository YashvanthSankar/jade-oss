"use client";

import { minutesText, LEASE_DEFAULT_MINUTES } from "@jade/core";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getRun, memoryOps, type RunEvent, type RunView } from "@/lib/api";
import { hhmm } from "@/lib/derive";
import { ESC_RANK, useEscapeLayer } from "@/lib/escape";
import { checkpointFields, KIND_ONE, memoryWrite, reasonLines } from "@/lib/memory";
import { hideReview, unhideReview } from "@/lib/review";
import { answer, clearFlag, pause, takeBack } from "@/lib/runCommands";
import { whereFor } from "@/lib/runs";
import { useJade } from "@/lib/store";
import { ui } from "@/lib/ui";
import { useListKeys } from "@/lib/useListKeys";
import { useMediaQuery } from "@/lib/useMotion";
import { useNeedsYou, type NeedsYouRow } from "@/lib/useNeedsYou";
import { archiveEntry, CodeText, giveTask, keepEntry, releaseNote, reviewLead, useReassignTargets, useTaskNotes } from "../now/NowPage";
import { openRun } from "../runs/RunRows";
import { AgentAvatar, canControlRuns } from "../runs/RunControls";
import { Ago } from "../ui/Ago";
import { EmptyState } from "../ui/Art";
import { BarSep, DetailPane } from "../ui/DetailPane";
import { Icon } from "../ui/Icon";
import { ProjectFilter, useProjectFilter } from "../ui/ProjectFilter";
import { StateGlyph } from "../ui/StateGlyph";
import type { RunDisplay } from "@jade/core";
import i from "./inbox.module.css";

/**
 * The Inbox (redesign Task 5, mockups/inbox.html): everything waiting on a person, as a list with a detail pane.
 * Agents' questions (answer them), memory to review (keep, rewrite, archive), claims that expired or were handed back
 * (give them to someone), and loops (clear or pause). J/K move, Enter opens, E archives, A keeps, R replies. On a
 * phone the list fills the screen and an item opens full screen, with Back (and the browser's back) to return.
 *
 * Built from the same list as Now (lib/useNeedsYou.ts). "Unread" is this browser's memory of what you opened.
 */

type Tab = "all" | "questions" | "rules" | "claims";
const TABS: { id: Tab; label: string }[] = [
  { id: "all", label: "All" },
  { id: "questions", label: "Questions" },
  { id: "rules", label: "Rules" },
  { id: "claims", label: "Claims" },
];
const GROUP_OF: Record<NeedsYouRow["kind"], Exclude<Tab, "all">> = { question: "questions", rule: "rules", expired: "claims", handoff: "claims", looping: "claims" };
const GROUP_TITLE: Record<Exclude<Tab, "all">, string> = { questions: "Questions", rules: "Memory to review", claims: "Claims" };
const GLYPH: Record<NeedsYouRow["kind"], RunDisplay> = { question: "waiting_on_you", rule: "waiting_on_you", expired: "expired", handoff: "paused", looping: "looping" };

/* ---------------------------------------------------------------- read state (this browser) */

const SEEN_KEY = "jade-inbox-seen";
function useSeen(): [Set<string>, (id: string) => void] {
  const [seen, setSeen] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    try {
      setSeen(new Set(JSON.parse(localStorage.getItem(SEEN_KEY) ?? "[]") as string[]));
    } catch {
      // nothing remembered
    }
  }, []);
  const mark = useCallback((id: string) => {
    setSeen((s) => {
      if (s.has(id)) return s;
      const next = new Set(s).add(id);
      try {
        localStorage.setItem(SEEN_KEY, JSON.stringify([...next].slice(-300)));
      } catch {
        // full or private: unread stays a session thing
      }
      return next;
    });
  }, []);
  return [seen, mark];
}

/* ---------------------------------------------------------------- words per item */

function headline(r: NeedsYouRow): string {
  const agent = r.run?.agent.name ?? "";
  if (r.kind === "question") return `${agent} asks`;
  if (r.kind === "rule") return `${reviewLead(r.review?.reasons ?? []).lead} · ${r.review?.entry.source.name ?? ""}`;
  if (r.kind === "expired") return `Claim expired · ${agent}`;
  if (r.kind === "handoff") return `Handed back · ${agent}`;
  return `Looping · ${agent}`;
}
function excerpt(r: NeedsYouRow): string {
  if (r.kind === "question") return r.run?.question ?? r.title;
  if (r.kind === "rule") return r.review?.entry.text ?? r.title;
  if (r.kind === "looping") return r.run?.loopFlag?.reason ?? r.title;
  return r.title;
}

/* ---------------------------------------------------------------- the page */

export function InboxPage() {
  const router = useRouter();
  const role = useJade((s) => s.role);
  const canAct = canControlRuns(role);
  const { items, loading } = useNeedsYou();
  const [project, setProject] = useProjectFilter();
  const [tab, setTab] = useState<Tab>("all");
  const [seen, markSeen] = useSeen();
  const phone = useMediaQuery("(max-width: 760px)");
  const [open, setOpen] = useState(false);
  const pushed = useRef(false);
  // A question answered here stays in the list (as answered) for a moment, so the answer is seen to land.
  const [sent, setSent] = useState<Record<string, { row: NeedsYouRow; text: string; at: string }>>({});
  const [selId, setSelId] = useState<string | null>(null);

  useEffect(() => {
    document.title = "Jade · Inbox";
  }, []);

  const inProject = useMemo(() => items.filter((r) => !project || r.projectId === project), [items, project]);
  const counts = useMemo(() => {
    const c = { all: inProject.length, questions: 0, rules: 0, claims: 0 };
    for (const r of inProject) c[GROUP_OF[r.kind]]++;
    return c;
  }, [inProject]);

  // The list in the order it is drawn: grouped (Questions, Memory, Claims) under All, else one kind.
  const groups = useMemo(() => {
    const ghosts = Object.values(sent)
      .filter((g) => !inProject.some((r) => r.id === g.row.id))
      .map((g) => g.row);
    const all = [...inProject, ...ghosts].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    const order: Exclude<Tab, "all">[] = tab === "all" ? ["questions", "rules", "claims"] : [tab];
    return order.map((g) => ({ id: g, rows: all.filter((r) => GROUP_OF[r.kind] === g) })).filter((g) => g.rows.length > 0);
  }, [inProject, sent, tab]);
  const flat = useMemo(() => groups.flatMap((g) => g.rows), [groups]);

  // The selection follows the item, not the position, while the list changes under it.
  const keys = useListKeys(flat, {
    onOpen: (r) => openItem(r),
    onArchive: (r) => r.kind === "rule" && canAct && void archiveEntry(r.memoryId!),
    keys: {
      a: (r) => (r.kind === "rule" && canAct ? void keepEntry(r.memoryId!) : false),
      r: (r) => (r.kind === "question" && canAct ? void focusComposer() : false),
    },
  });
  const { index, setIndex } = keys;
  useEffect(() => {
    if (!selId) return;
    const at = flat.findIndex((r) => r.id === selId);
    if (at >= 0 && at !== index) setIndex(at);
  }, [flat]);
  const sel = flat[index] ?? null;
  useEffect(() => {
    // Until both sources have loaded the list is still settling: the top item stays the selection.
    if (sel && !loading) setSelId(sel.id);
  }, [sel, loading]);
  // Selected for a moment counts as read.
  useEffect(() => {
    if (!sel || phone) return;
    const t = setTimeout(() => markSeen(sel.id), 900);
    return () => clearTimeout(t);
  }, [sel, phone, markSeen]);
  // Keep the selected item in view as J/K move.
  useEffect(() => {
    if (sel) document.querySelector(`[data-inbox-item="${CSS.escape(sel.id)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [sel]);

  function focusComposer() {
    requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>("[data-composer]")?.focus());
  }
  function openItem(r: NeedsYouRow) {
    markSeen(r.id);
    if (phone && !open) {
      setOpen(true);
      if (!pushed.current) {
        history.pushState({ ...history.state, jadeInbox: r.id }, "");
        pushed.current = true;
      }
    }
    requestAnimationFrame(() => {
      const target = document.querySelector<HTMLElement>("[data-composer]") ?? document.querySelector<HTMLElement>("[data-primary]");
      target?.focus({ preventScroll: true });
    });
  }
  const close = useCallback(() => {
    setOpen(false);
    if (pushed.current) {
      pushed.current = false;
      history.back();
    }
  }, []);
  useEffect(() => {
    const onPop = () => {
      if (pushed.current) {
        pushed.current = false;
        setOpen(false);
      }
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  useEscapeLayer(open && phone, ESC_RANK.drawer, close);
  // Done with an item on the phone: back to the list.
  const after = () => phone && close();

  const markSent = (row: NeedsYouRow, text: string) => {
    setSent((s) => ({ ...s, [row.id]: { row, text, at: new Date().toISOString() } }));
    setTimeout(
      () =>
        setSent((s) => {
          const next = { ...s };
          delete next[row.id];
          return next;
        }),
      3600,
    );
  };

  const empty = !loading && flat.length === 0;

  return (
    <div className={i.page}>
      <header className={i.hdr}>
        <h1 className={i.h1}>Inbox</h1>
        <div className={i.tabs} role="tablist" aria-label="Show">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              className={i.tab}
              aria-selected={tab === t.id}
              onClick={() => {
                setTab(t.id);
                setIndex(0);
              }}
            >
              {t.label}
              <span className={i.c}>{loading ? "" : counts[t.id]}</span>
            </button>
          ))}
        </div>
        <span className={i.sp} />
        <ProjectFilter value={project} onChange={setProject} className={i.hideM} />
      </header>

      {empty ? (
        <div className={i.emptyWrap}>
          <EmptyState art="handoff" title={tab === "all" ? "Nothing waiting on you." : `No ${tab === "rules" ? "memory to review" : tab} right now.`} testId="inbox-empty">
            When an agent asks a question, hands a task back, lets a claim lapse or suggests a rule, it lands here.
          </EmptyState>
        </div>
      ) : (
        <div className={`${i.split} ${open ? i.open : ""}`}>
          <div className={i.list} role="listbox" aria-label="Inbox items" aria-activedescendant={sel ? `inbox-${sel.id}` : undefined}>
            {loading && !flat.length
              ? [0, 1, 2, 3].map((k) => (
                  <div key={k} className={`${i.item} ${i.skItem}`} aria-hidden>
                    <span className={i.skDot} />
                    <span className={i.sk} style={{ width: "58%" }} />
                    <span className={i.sk} style={{ width: 22 }} />
                    <span className={i.sk} style={{ width: "84%", gridColumn: "2 / 4" }} />
                  </div>
                ))
              : groups.map((g) => (
                  <div key={g.id} role="group" aria-label={GROUP_TITLE[g.id]}>
                    {tab === "all" && (
                      <div className={i.grp}>
                        {GROUP_TITLE[g.id]} <span className={i.c}>{g.rows.length}</span>
                      </div>
                    )}
                    {g.rows.map((r) => {
                      const on = sel?.id === r.id;
                      const done = !!sent[r.id];
                      return (
                        <div
                          key={r.id}
                          id={`inbox-${r.id}`}
                          data-inbox-item={r.id}
                          data-kind={r.kind}
                          data-testid="inbox-item"
                          role="option"
                          aria-selected={on}
                          tabIndex={-1}
                          className={`${i.item} ${on ? i.sel : ""} ${!seen.has(r.id) && !done ? i.unread : ""} ${done ? i.answered : ""}`}
                          onClick={() => {
                            setIndex(flat.indexOf(r));
                            setSelId(r.id);
                            // A click selects (J/K keep working); on a phone it opens the item full screen.
                            if (phone) openItem(r);
                            else markSeen(r.id);
                          }}
                        >
                          <span className={i.g}>{done ? <StateGlyph state="working" bare /> : <StateGlyph state={GLYPH[r.kind]} bare />}</span>
                          <span className={i.h}>{done ? `Answered · ${r.run?.agent.name ?? ""}` : headline(r)}</span>
                          <Ago iso={r.at} short className={i.tm} />
                          <span className={i.x}>
                            <span className="mono">{r.ref}</span>
                            <span className={i.ex}>{done ? `“${sent[r.id]!.text}”` : excerpt(r)}</span>
                          </span>
                          <span className={i.ud} aria-hidden />
                        </div>
                      );
                    })}
                  </div>
                ))}
          </div>
          <div className={i.detailWrap}>
            {sel ? (
              <Detail key={sel.id} row={sel} sent={sent[sel.id]} canAct={canAct} onBack={close} onSent={(t) => markSent(sel, t)} after={after} router={router} />
            ) : (
              <div className={i.choose}>Select an item</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/* ---------------------------------------------------------------- details */

type DetailProps = {
  row: NeedsYouRow;
  sent?: { text: string; at: string };
  canAct: boolean;
  onBack: () => void;
  onSent: (text: string) => void;
  after: () => void;
  router: ReturnType<typeof useRouter>;
};

function Detail(p: DetailProps) {
  if (p.row.kind === "question" && p.row.run) return <QuestionDetail {...p} run={p.row.run} />;
  if (p.row.kind === "rule" && p.row.review) return <RuleDetail {...p} />;
  if ((p.row.kind === "expired" || p.row.kind === "handoff") && p.row.run) return <ClaimDetail {...p} run={p.row.run} />;
  if (p.row.kind === "looping" && p.row.run) return <LoopDetail {...p} run={p.row.run} />;
  return null;
}

function Kind({ state, label, eyebrow }: { state: RunDisplay; label?: string; eyebrow: string }) {
  return (
    <div className={i.kind}>
      <StateGlyph state={state} bare={!!label} />
      {label && <span className={`${i.kindLabel} ${i[`k_${state}`] ?? ""}`}>{label}</span>}
      <span className="eyebrow">· {eyebrow}</span>
    </div>
  );
}

function RunMeta({ run, router, extra }: { run: RunView; router: DetailProps["router"]; extra?: React.ReactNode }) {
  const where = whereFor(run);
  return (
    <div className={i.meta}>
      <span className={i.who}>
        <AgentAvatar name={run.agent.name} />
        {run.agent.name}
      </span>
      {where && <span className="mono">{where}</span>}
      {extra}
      <button type="button" className={i.link} onClick={() => openRun(router, run)}>
        Open run <Icon name="right" size={14} />
      </button>
    </div>
  );
}

/** What the agent sent with a question: its last checkpoint and its last step. Only what exists. */
function Context({ run }: { run: RunView }) {
  const got = useTaskNotes(run.task.id);
  const cp = got?.checkpoint;
  if (!cp && !run.lastNote) return null;
  return (
    <div className={i.sec}>
      <h3>What the agent sent with it</h3>
      <ul className={i.ctx}>
        {cp && (
          <li>
            <Icon name="bookmark" />
            <span>
              Checkpoint: {checkpointFields(cp).done || cp.body}
              {checkpointFields(cp).next ? <span className={i.i3}> · next: {checkpointFields(cp).next}</span> : null}
            </span>
            <span className={i.tm}>{hhmm(cp.createdAt)}</span>
          </li>
        )}
        {run.lastNote && (
          <li>
            <Icon name="dot" />
            <span>{run.lastNote}</span>
            <Ago iso={run.lastSeenAt} short className={i.tm} />
          </li>
        )}
      </ul>
    </div>
  );
}

function QuestionDetail({ row, run, sent, canAct, onBack, onSent, after, router }: DetailProps & { run: RunView }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const send = async () => {
    const body = text.trim();
    if (!body || busy) return;
    setBusy(true);
    if (await answer(run, body)) {
      onSent(body);
      after();
    } else setBusy(false);
  };
  return (
    <DetailPane
      itemKey={row.id}
      label={`${run.agent.name} asks`}
      back="Inbox"
      onBack={onBack}
      barLeft={
        <>
          <b>{run.agent.name}</b> · {run.task.ref} · {sent ? "answered" : <Ago iso={run.askedAt} short prefix="waiting" />}
        </>
      }
      actions={
        canAct && !sent ? (
          <>
            <button type="button" className="btn ghost" data-hm onClick={() => void takeBack(run).then((ok) => ok && after())}>
              Take back
            </button>
            <BarSep />
            <button type="button" className="btn primary" data-primary onClick={() => document.querySelector<HTMLTextAreaElement>("[data-composer]")?.focus()}>
              <Icon name="reply" size={14} />
              Reply <span className="kbd">R</span>
            </button>
          </>
        ) : undefined
      }
    >
      <Kind state="waiting_on_you" eyebrow="Question" />
      <h2 className={i.title}>
        <span className="mono">{run.task.ref}</span> {run.task.title}
      </h2>
      <RunMeta run={run} router={router} extra={<Ago iso={run.askedAt} prefix="asked" />} />
      <p className={i.quote}>{run.question}</p>
      <Context run={run} />
      {canAct && (
        <div className={i.sec}>
          <h3>Your answer</h3>
          {sent ? (
            <>
              <div className={i.rulebox}>{sent.text}</div>
              <div className={i.sentline}>
                <Icon name="check" size={14} />
                Sent {hhmm(sent.at)} <span className={i.arrow}>→</span> <span className={i.i3}>{run.agent.name} reads it on its next call</span>
              </div>
            </>
          ) : (
            <form
              className={i.compose}
              onSubmit={(e) => {
                e.preventDefault();
                void send();
              }}
            >
              <textarea
                data-composer
                aria-label={`Answer ${run.agent.name}`}
                placeholder="Write an answer…"
                value={text}
                maxLength={2000}
                disabled={busy}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    void send();
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    (e.target as HTMLElement).blur();
                  }
                }}
              />
              <div className={i.cf}>
                <span className={i.tm}>It reaches the agent on its next call, and stays on the task as a note.</span>
                <button type="submit" className="btn primary" disabled={!text.trim() || busy}>
                  {busy ? "Sending…" : "Send"} <span className="kbd">⌘↵</span>
                </button>
              </div>
            </form>
          )}
        </div>
      )}
    </DetailPane>
  );
}

function ruleTitle(reasons: string[], kind: string, project: string): string {
  if (reasons.includes("agent_rule")) return `Keep this rule for ${project}?`;
  if (reasons.includes("duplicate")) return "The same idea twice?";
  if (reasons.includes("expired")) return "Is this still true?";
  return `Keep this ${kind.toLowerCase()} for ${project}?`;
}

function RuleDetail({ row, canAct, onBack, after }: DetailProps) {
  const it = row.review!;
  const { keep } = reviewLead(it.reasons);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(it.entry.text);
  const [busy, setBusy] = useState(false);
  const kind = KIND_ONE[it.entry.kind];
  const rewrite = async () => {
    const next = text.trim();
    if (!next || busy) return;
    setBusy(true);
    hideReview(it.entry.id);
    // Supersede: the new wording replaces the entry; the old one stays in its history.
    const r = await memoryWrite(() => memoryOps([{ op: "memory.supersede", id: it.entry.id, text: next }]), () => "Rewritten. Agents read the new wording from their next call.");
    if (!r) {
      unhideReview(it.entry.id);
      setBusy(false);
    } else after();
  };
  return (
    <DetailPane
      itemKey={row.id}
      label={`${kind} to review`}
      back="Inbox"
      onBack={onBack}
      barLeft={
        <>
          <b>{kind}</b> · {it.project.name} memory
        </>
      }
      actions={
        canAct ? (
          editing ? (
            <>
              <button type="button" className="btn ghost" onClick={() => setEditing(false)} disabled={busy}>
                Cancel
              </button>
              <BarSep />
              <button type="button" className="btn primary" data-primary onClick={() => void rewrite()} disabled={busy || !text.trim() || text.trim() === it.entry.text}>
                {busy ? "Saving…" : "Save new wording"}
              </button>
            </>
          ) : (
            <>
              <button type="button" className="btn ghost" data-hm onClick={() => setEditing(true)}>
                Rewrite…
              </button>
              <button type="button" className="btn ghost" onClick={() => void archiveEntry(it.entry.id).then(after)}>
                Archive <span className="kbd">E</span>
              </button>
              <BarSep />
              <button type="button" className="btn primary" data-primary onClick={() => void keepEntry(it.entry.id).then(after)}>
                {keep === "Approve rule" ? "Keep rule" : keep} <span className="kbd">A</span>
              </button>
            </>
          )
        ) : undefined
      }
    >
      <Kind state="waiting_on_you" label="Needs your OK" eyebrow={`Memory ${kind.toLowerCase()}`} />
      <h2 className={i.title}>{ruleTitle(it.reasons, kind, it.project.name)}</h2>
      <div className={i.meta}>
        <span className={i.who}>
          {it.entry.source.type === "agent" ? <AgentAvatar name={it.entry.source.name} /> : null}
          {it.entry.source.type === "agent" ? "Suggested by" : "Saved by"} {it.entry.source.name}
        </span>
        {it.entry.taskRef && (
          <button type="button" className={i.link} onClick={() => it.entry.evidence.taskId && ui.getState().openDrawer(it.entry.evidence.taskId)}>
            from <span className="mono">{it.entry.taskRef}</span>
          </button>
        )}
        <Ago iso={it.entry.createdAt} />
      </div>
      {editing ? (
        <textarea
          className={`${i.rulebox} ${i.ruleEdit}`}
          aria-label="New wording"
          value={text}
          maxLength={500}
          autoFocus
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              void rewrite();
            }
          }}
        />
      ) : (
        <div className={i.rulebox} data-testid="review-text">
          <CodeText text={it.entry.text} />
        </div>
      )}
      <div className={i.sec}>
        <h3>Why it is here</h3>
        {reasonLines(it).map((l) => (
          <p key={l} className={i.para}>
            {l}
          </p>
        ))}
        {it.similarTo.length > 1 && (
          <ul className={i.ctx}>
            {it.similarTo.slice(1).map((x) => (
              <li key={x.id}>
                <Icon name="memory" />
                <span>{x.text}</span>
                <span />
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className={i.sec}>
        <h3>Who reads it</h3>
        <div className={i.scope}>
          <span>Project: {it.project.name}</span>
          <span>Every agent with access</span>
          <span>From their next call, once kept</span>
        </div>
      </div>
    </DetailPane>
  );
}

/** A run's events, for the claim and loop details' "What happened". */
function useRunEvents(run: RunView): RunEvent[] | null {
  const [ev, setEv] = useState<RunEvent[] | null>(null);
  // Fetched again only when this run changes (a new call, a new state), not on every run in the workspace.
  const stamp = `${run.lastSeenAt}|${run.state}|${run.endedAt ?? ""}|${run.loopFlag?.at ?? ""}`;
  useEffect(() => {
    let live = true;
    getRun(run.id)
      .then((r) => live && setEv(r.events))
      .catch(() => live && setEv([]));
    return () => {
      live = false;
    };
  }, [run.id, stamp]);
  return ev;
}

function eventWords(e: RunEvent, run: RunView, lease: number): { text: string; tone?: "red" | "amber" } | null {
  switch (e.kind) {
    case "claim":
      return { text: `Claimed ${run.task.ref} with a ${minutesText(lease)} lease` };
    case "progress":
      return { text: e.body ?? "Progress" };
    case "question":
      return { text: `Asked: ${e.body ?? ""}` };
    case "answer":
      return { text: `${e.actor.name} answered` };
    case "pause":
      return { text: `Paused by ${e.actor.name}` };
    case "resume":
      return { text: `Resumed by ${e.actor.name}` };
    case "loop":
      return { text: e.body ?? "Looping", tone: "amber" };
    case "expired":
      return { text: `No call for ${minutesText(lease)}: the lease expired. The task is free again.`, tone: "red" };
    case "end":
      return { text: (e.data as { outcome?: string } | null)?.outcome === "released" ? "Released the task" : "The run ended" };
    default:
      return null;
  }
}

function ClaimDetail({ row, run, canAct, onBack, after, router }: DetailProps & { run: RunView }) {
  const lease = useJade((s) => s.runs?.leaseMinutes ?? LEASE_DEFAULT_MINUTES);
  const me = useJade((s) => s.me);
  const got = useTaskNotes(run.task.id);
  const events = useRunEvents(run);
  const targets = useReassignTargets(run);
  const handoff = row.kind === "handoff";
  const note = handoff ? releaseNote(got?.notes, run) : null;
  const cp = got?.checkpoint ?? null;
  // Default pick: another agent first, the same agent ("try again") after them, then you.
  const [to, setTo] = useState<string>("");
  const choice = to || targets[0]?.keyId || (me ? "me" : "");
  const give = () => {
    if (!choice) return;
    if (choice === "me" && me) giveTask(run.task.id, { kind: "me", id: me.id });
    else {
      const t = targets.find((x) => x.keyId === choice);
      if (t) giveTask(run.task.id, { kind: "agent", keyId: t.keyId, name: t.name });
    }
    after();
  };
  const chosenName = choice === "me" ? "me" : (targets.find((t) => t.keyId === choice)?.name ?? "");
  return (
    <DetailPane
      itemKey={row.id}
      label={handoff ? "Handed back" : "Claim expired"}
      back="Inbox"
      onBack={onBack}
      barLeft={
        <>
          <b>{run.task.ref}</b> · {handoff ? "handed back" : "expired"} {run.endedAt ? hhmm(run.endedAt) : ""}
        </>
      }
      actions={
        canAct && choice ? (
          <>
            <button type="button" className="btn ghost" data-hm onClick={() => ui.getState().openDrawer(run.task.id)}>
              Open task
            </button>
            <BarSep />
            <button type="button" className="btn primary" data-primary onClick={give}>
              {choice === "me" ? "Take it" : `Give to ${chosenName}`} <span className="kbd">↵</span>
            </button>
          </>
        ) : undefined
      }
    >
      <Kind state={handoff ? "paused" : "expired"} label={handoff ? "Handed back" : undefined} eyebrow="Claim" />
      <h2 className={i.title}>{handoff ? `${run.agent.name} handed ${run.task.ref} back` : `${run.agent.name}'s claim on ${run.task.ref} ran out`}</h2>
      <RunMeta run={run} router={router} extra={<span>{run.task.title}</span>} />
      {handoff && <p className={i.quote}>{note ? note.body : "It released the task without a note."}</p>}
      <div className={i.sec}>
        <h3>What happened</h3>
        <ul className={i.tl}>
          {(events ?? []).map((e) => {
            const w = eventWords(e, run, lease);
            if (!w) return null;
            return (
              <li key={e.id} className={w.tone ? i[w.tone] : ""}>
                <span className={i.tt}>{hhmm(e.createdAt)}</span>
                <span className={i.pt} />
                <span>{w.text}</span>
              </li>
            );
          })}
          {events === null && <li className={i.i3}>Loading…</li>}
        </ul>
      </div>
      {cp && (
        <div className={i.sec}>
          <h3>Pick up from</h3>
          <div className={i.cp}>
            <Icon name="bookmark" />
            <span>
              <b>{checkpointFields(cp).done || cp.body}</b>
              {checkpointFields(cp).next && <span className={i.i3}> · next: {checkpointFields(cp).next}</span>}
            </span>
            <span className={i.tm}>{hhmm(cp.createdAt)}</span>
          </div>
        </div>
      )}
      {canAct && (
        <div className={i.sec}>
          <h3>Give it to</h3>
          <div className={i.pick} role="radiogroup" aria-label="Give it to">
            {targets.map((t) => (
              <label key={t.keyId}>
                <input type="radio" name={`to-${run.id}`} checked={choice === t.keyId} onChange={() => setTo(t.keyId)} />
                <AgentAvatar name={t.name} />
                <span>
                  {t.name}
                  {t.keyId === run.agent.keyId && <span className={i.i3}> · try again</span>}
                </span>
                <span className={i.tm}>{cp ? "resumes from the checkpoint" : "starts fresh"}</span>
              </label>
            ))}
            {me && (
              <label>
                <input type="radio" name={`to-${run.id}`} checked={choice === "me"} onChange={() => setTo("me")} />
                <span className="av">{me.name[0]?.toUpperCase()}</span>
                <span>Me</span>
                <span className={i.tm}>moves to My tasks</span>
              </label>
            )}
          </div>
        </div>
      )}
    </DetailPane>
  );
}

function LoopDetail({ row, run, canAct, onBack, after, router }: DetailProps & { run: RunView }) {
  const lease = useJade((s) => s.runs?.leaseMinutes ?? LEASE_DEFAULT_MINUTES);
  const events = useRunEvents(run);
  return (
    <DetailPane
      itemKey={row.id}
      label="Looping"
      back="Inbox"
      onBack={onBack}
      barLeft={
        <>
          <b>{run.agent.name}</b> · {run.task.ref}
        </>
      }
      actions={
        canAct ? (
          <>
            <button type="button" className="btn ghost" data-hm onClick={() => openRun(router, run)}>
              Open run
            </button>
            <button type="button" className="btn" onClick={() => void pause(run).then((ok) => ok && after())}>
              Pause
            </button>
            <BarSep />
            <button type="button" className="btn primary" data-primary onClick={() => void clearFlag(run).then(after)}>
              Clear flag <span className="kbd">↵</span>
            </button>
          </>
        ) : undefined
      }
    >
      <Kind state="looping" eyebrow="Run" />
      <h2 className={i.title}>
        {run.agent.name} keeps repeating itself on {run.task.ref}
      </h2>
      <RunMeta run={run} router={router} extra={<span>{run.task.title}</span>} />
      <p className={`${i.quote} ${i.amber}`}>{run.loopFlag?.reason}</p>
      <p className={i.para}>Jade flags a run when it makes the same call again and again, or claims and releases the same task. Clear the flag if it isn&apos;t stuck.</p>
      <div className={i.sec}>
        <h3>Recent steps</h3>
        <ul className={i.tl}>
          {(events ?? []).slice(-8).map((e) => {
            const w = eventWords(e, run, lease);
            if (!w) return null;
            return (
              <li key={e.id} className={w.tone ? i[w.tone] : ""}>
                <span className={i.tt}>{hhmm(e.createdAt)}</span>
                <span className={i.pt} />
                <span>{w.text}</span>
              </li>
            );
          })}
        </ul>
      </div>
    </DetailPane>
  );
}
