"use client";

import { LEASE_DEFAULT_MINUTES, minutesText } from "@jade/core";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { type AgentStats, runStats, type RunView } from "@/lib/api";
import { minutesLabel, usageText } from "@/lib/runs";
import { useJade } from "@/lib/store";
import { useListKeys } from "@/lib/useListKeys";
import { canControlRuns } from "../runs/RunControls";
import { EndedRow, LiveRow, openRun, RowsSkeleton, rowsClass } from "../runs/RunRows";
import { EmptyState } from "../ui/Art";
import { Icon } from "../ui/Icon";
import { ProjectFilter, useProjectFilter } from "../ui/ProjectFilter";
import a from "./agents.module.css";

/**
 * Agents (redesign Task 6): every agent run, Live and History. Live is one dense row per run (state, agent and repo,
 * task, step, last call, lease ring, run menu); J/K and Enter open a run. History is what ended in the last day and
 * the last 7 days per agent, counted from runs. Keys live in Settings → Agents & keys.
 */
export function AgentsPage() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const tab = params.get("tab") === "history" ? "history" : "live";
  const runs = useJade((s) => s.runs);
  const keys = useJade((s) => s.agentKeys);
  const role = useJade((s) => s.role);
  const [project, setProject] = useProjectFilter();
  const lease = runs?.leaseMinutes ?? LEASE_DEFAULT_MINUTES;
  const live = useMemo(() => (runs?.live ?? []).filter((r) => !project || r.task.projectId === project), [runs, project]);
  const ended = useMemo(() => (runs?.recent ?? []).filter((r) => !project || r.task.projectId === project), [runs, project]);
  const hasKeys = (keys ?? []).some((k) => !k.revokedAt);

  useEffect(() => {
    document.title = "Jade · Agents";
  }, []);

  const list = tab === "live" ? live : ended;
  const { index, keyed } = useListKeys(list, { firstKeyShows: true, onOpen: (r) => openRun(router, r) });
  const setTab = (t: "live" | "history") => router.replace(t === "live" ? pathname : `${pathname}?tab=history`, { scroll: false });

  return (
    <div className={a.page}>
      <header className={a.hdr}>
        <h1 className={a.h1}>Agents</h1>
        <div className={a.tabs} role="tablist" aria-label="Runs">
          <button type="button" role="tab" className={a.tab} aria-selected={tab === "live"} onClick={() => setTab("live")}>
            Live <span className={a.c}>{runs ? live.length : ""}</span>
          </button>
          <button type="button" role="tab" className={a.tab} aria-selected={tab === "history"} onClick={() => setTab("history")}>
            History <span className={a.c}>{runs ? ended.length : ""}</span>
          </button>
        </div>
        <span className={a.sp} />
        <ProjectFilter value={project} onChange={setProject} className={a.hideM} />
        {canControlRuns(role) && (
          <Link className="btn" href="/settings/agents">
            <Icon name="key" size={14} />
            Keys
          </Link>
        )}
      </header>

      {tab === "live" ? (
        <section aria-label="Live runs" className={a.sec}>
          <div className={a.secH}>
            <span className={a.meta}>Leases renew on every call · {minutesText(lease)} lease</span>
            <span className={a.sp} />
            <span className={`${a.meta} ${a.hideM}`}>
              <span className="kbd">J</span>
              <span className="kbd">K</span> to move, <span className="kbd">↵</span> to open
            </span>
          </div>
          <div className={rowsClass} role="list">
            {!runs ? <RowsSkeleton /> : live.map((r, i) => <LiveRow key={r.id} run={r} lease={lease} selected={keyed && i === index} />)}
          </div>
          {runs && live.length === 0 && (
            <EmptyState
              art="lease"
              testId="agents-empty"
              title={hasKeys ? "No agent is on a task right now." : "No agents are working yet."}
              action={
                <>
                  {canControlRuns(role) && (
                    <Link className="btn primary" href="/settings/agents">
                      Connect an agent
                    </Link>
                  )}
                  {ended.length > 0 && (
                    <button type="button" className="btn ghost" onClick={() => setTab("history")}>
                      See what ended
                    </button>
                  )}
                </>
              }
            >
              Runs show up here the moment an agent claims a task, with its lease, its steps and anything it asks you.
            </EmptyState>
          )}
        </section>
      ) : (
        <History ended={ended} index={keyed ? index : -1} />
      )}
    </div>
  );
}

function History({ ended, index }: { ended: RunView[]; index: number }) {
  const runs = useJade((s) => s.runs);
  const [stats, setStats] = useState<AgentStats[] | null>(null);
  const endedCount = runs?.recent.length ?? 0;
  useEffect(() => {
    let live = true;
    runStats()
      .then((x) => live && setStats(x.agents))
      .catch(() => live && setStats([]));
    return () => {
      live = false;
    };
  }, [endedCount]);
  const withUsage = (stats ?? []).some((s) => s.usage);
  return (
    <>
      <section aria-label="Ended in the last day" className={a.sec}>
        <div className={a.secH}>
          <h2>Ended in the last day</h2>
          <span className={a.c}>{ended.length}</span>
        </div>
        <div className={rowsClass} role="list">
          {!runs ? <RowsSkeleton rows={2} /> : ended.map((r, i) => <EndedRow key={r.id} run={r} when="ago" selected={i === index} />)}
          {runs && ended.length === 0 && <p className={a.none}>Nothing ended in the last day.</p>}
        </div>
      </section>
      <section aria-label="The last 7 days" className={a.sec}>
        <div className={a.secH}>
          <h2>The last 7 days</h2>
          <span className={a.sp} />
          <span className={`${a.meta} ${a.hideM}`}>Counted from runs. Claim to done is the median.</span>
        </div>
        {stats && stats.length === 0 ? (
          <p className={a.none}>No runs in the last 7 days.</p>
        ) : (
          <div className={a.tableWrap}>
            <table className={a.table}>
              <thead>
                <tr>
                  <th>Agent</th>
                  <th className={a.n}>Runs</th>
                  <th className={a.n}>Done</th>
                  <th className={a.n}>Claim to done</th>
                  <th className={`${a.n} ${a.hideM}`}>Handed off</th>
                  <th className={`${a.n} ${a.hideM}`}>Expired</th>
                  {withUsage && <th className={a.hideM}>Reported usage</th>}
                </tr>
              </thead>
              <tbody>
                {!stats
                  ? [0, 1].map((i) => (
                      <tr key={i} aria-hidden>
                        <td colSpan={withUsage ? 7 : 6}>
                          <span className={a.sk} />
                        </td>
                      </tr>
                    ))
                  : stats.map((s) => (
                      <tr key={s.keyId}>
                        <td className={a.name}>{s.name}</td>
                        <td className={a.n}>{s.runs}</td>
                        <td className={a.n}>{s.done}</td>
                        <td className={a.n} title="Median, over this agent's runs that ended done">
                          {minutesLabel(s.medianToDoneMinutes)}
                        </td>
                        <td className={`${a.n} ${a.hideM}`}>{s.handoffs}</td>
                        <td className={`${a.n} ${a.hideM} ${s.expired ? a.red : ""}`}>{s.expired}</td>
                        {withUsage && <td className={a.hideM}>{s.usage ? usageText(s.usage) : "—"}</td>}
                      </tr>
                    ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
