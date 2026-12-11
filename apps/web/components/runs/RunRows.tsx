"use client";

import { runDisplay } from "@jade/core";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { memo } from "react";
import type { RunView } from "@/lib/api";
import { hhmm } from "@/lib/derive";
import { OUTCOME, shortDuration, usageText, whereFor } from "@/lib/runs";
import { ui } from "@/lib/ui";
import { Ago } from "../ui/Ago";
import { LeaseRing, type LeaseTone } from "../ui/LeaseRing";
import { StateGlyph } from "../ui/StateGlyph";
import { RunMenu } from "./RunControls";
import r from "./runRows.module.css";

/**
 * One dense row per agent run (mockups/now.html "Live agents"), shared by Now and Agents: state, agent and
 * repo @ branch, task, the agent's step, last call, the lease ring and the run menu. A row opens the run's page.
 */

export const runHref = (run: Pick<RunView, "id">) => `/agents/runs/${run.id}`;

/** Opens a run's page. */
export function openRun(router: ReturnType<typeof useRouter>, run: Pick<RunView, "id">) {
  router.push(runHref(run));
}

/** The ring's tone for a run: held (amber) while it waits on you, quiet while paused. */
export const ringTone = (run: RunView): LeaseTone => (run.state === "paused" ? "paused" : run.state === "waiting_on_you" ? "held" : "live");

/** What the agent is doing, in one line (the step column). */
export function stepLine(run: RunView): { text: string; tone?: "amber" | "quiet" } {
  if (run.state === "paused") return { text: `Paused by ${run.pausedBy?.name ?? "a person"}${run.pausedAt ? ` · ${hhmm(run.pausedAt)}` : ""}`, tone: "quiet" };
  if (run.state === "waiting_on_you") return { text: "Waiting for your answer", tone: "amber" };
  if (run.loopFlag) return { text: run.loopFlag.reason, tone: "amber" };
  if (run.lastNote) return { text: run.lastNote };
  return { text: "No progress reported yet", tone: "quiet" };
}

function rowClick(router: ReturnType<typeof useRouter>, run: RunView) {
  return (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest("button,a,[role=menu]")) return;
    openRun(router, run);
  };
}

export const LiveRow = memo(function LiveRow({ run, lease, selected }: { run: RunView; lease: number; selected?: boolean }) {
  const router = useRouter();
  const d = runDisplay(run, Date.now());
  const where = whereFor(run);
  const step = stepLine(run);
  return (
    <div className={`${r.row} ${selected ? r.sel : ""}`} role="listitem" data-run={run.id} data-state={d} onClick={rowClick(router, run)}>
      <span className={r.stc}>
        <StateGlyph state={d} />
      </span>
      <span className={r.who}>
        <b>{run.agent.name}</b>
        {where && <span className="mono">{where}</span>}
      </span>
      <Link className={r.task} href={runHref(run)} title={run.task.title}>
        <span className="mono">{run.task.ref}</span>
        <span className={r.title}>{run.task.title}</span>
      </Link>
      <span className={`${r.step} ${step.tone ? r[step.tone] : ""}`}>{step.text}</span>
      <span className={r.meta}>{run.state === "waiting_on_you" ? <Ago iso={run.askedAt ?? run.lastSeenAt} prefix="asked" short /> : <Ago iso={run.lastSeenAt} />}</span>
      <LeaseRing expiresAt={run.leaseExpiresAt} leaseMinutes={lease} tone={ringTone(run)} label />
      <RunMenu run={run} onOpenTask={() => ui.getState().openDrawer(run.task.id)} />
    </div>
  );
});

/** A run that ended: how (done, handed off, expired, …), when, and any usage the agent reported. */
export function EndedRow({ run, when = "time", selected }: { run: RunView; when?: "time" | "ago"; selected?: boolean }) {
  const router = useRouter();
  const usage = usageText(run.usage);
  const where = whereFor(run);
  const expired = run.outcome === "expired";
  const outcome = OUTCOME[run.outcome ?? "done"];
  const took = run.endedAt ? shortDuration(Date.parse(run.endedAt) - Date.parse(run.startedAt)) : "";
  const detail = [run.handedTo ? `${outcome} to ${run.handedTo.name}` : `after ${took}`, usage ? `reported ${usage}` : ""].filter(Boolean).join(" · ");
  return (
    <div className={`${r.row} ${selected ? r.sel : ""}`} role="listitem" data-run={run.id} data-state={expired ? "expired" : "ended"} onClick={rowClick(router, run)}>
      <span className={r.stc}>
        <StateGlyph state={expired ? "expired" : "ended"} label={outcome} />
      </span>
      <span className={r.who}>
        <b>{run.agent.name}</b>
        {where && <span className="mono">{where}</span>}
      </span>
      <Link className={r.task} href={runHref(run)} title={run.task.title}>
        <span className="mono">{run.task.ref}</span>
        <span className={r.title}>{run.task.title}</span>
      </Link>
      <span className={`${r.step} ${r.quiet}`}>{detail}</span>
      <span className={r.meta}>{run.endedAt ? when === "ago" ? <Ago iso={run.endedAt} /> : hhmm(run.endedAt) : ""}</span>
      <span />
      <RunMenu run={run} onOpenTask={() => ui.getState().openDrawer(run.task.id)} />
    </div>
  );
}

/** Rows' own shapes while the runs load. */
export function RowsSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className={`${r.row} ${r.skRow}`} aria-hidden>
          <span className={r.sk} style={{ width: 84 }} />
          <span className={r.sk} style={{ width: 120 }} />
          <span className={r.sk} style={{ width: "80%" }} />
          <span className={r.sk} style={{ width: "70%" }} />
          <span className={r.sk} style={{ width: 48 }} />
          <span className={r.skDot} />
          <span />
        </div>
      ))}
    </>
  );
}

export const rowsClass = r.rows;
