"use client";

import Link from "next/link";
import { useMemo } from "react";
import { Board } from "@/components/Board";
import { QuickAdd } from "@/components/QuickAdd";
import { DoneToday, FlipGroup, TaskList, useListTasks } from "@/components/TaskList";
import { ViewHeader } from "@/components/ViewHeader";
import t from "@/components/tasks.module.css";
import { doneTodayTasks, groupByProject, INBOX_KEY, localIsoDate, longDate, projectColor, todayLedger, todayTasks } from "@/lib/derive";
import { useJade } from "@/lib/store";
import { useToday } from "@/lib/useToday";
import { useUi } from "@/lib/ui";
import { useViewMode } from "@/lib/viewMode";
import v from "@/app/(app)/view.module.css";

/** My tasks → Today: due today, late and in progress, by project; the ledger, quick-add and the Board. */
export function TodayView({ tabs, embedded = false }: { tabs?: React.ReactNode; embedded?: boolean }) {
  const tasks = useJade((s) => s.tasks);
  const projects = useJade((s) => s.projects);
  const listTasks = useListTasks();
  const added = useUi((u) => u.added);
  const ticking = useUi((u) => u.ticking);
  const now = useToday();
  const day = localIsoDate(now);
  const led = useMemo(() => todayLedger(tasks, now), [tasks, now]);
  const groups = useMemo(() => groupByProject(todayTasks(listTasks, day, new Set(Object.keys(added))), projects), [listTasks, day, added, projects]);
  const done = useMemo(() => doneTodayTasks(tasks, now).filter((x) => !ticking[x.id]), [tasks, now, ticking]);
  const agents = useJade((s) => s.agents);
  const [mode] = useViewMode("today");
  const all = useMemo(() => Object.values(tasks), [tasks]);
  // "Claude finished 2 today": done-today tasks assigned to an agent, per agent.
  const byAgent = useMemo(() => {
    const n = new Map<string, number>();
    for (const x of done) if (x.assigneeAgentKeyId) n.set(agents[x.assigneeAgentKeyId] ?? "An agent", (n.get(agents[x.assigneeAgentKeyId] ?? "An agent") ?? 0) + 1);
    return [...n.entries()];
  }, [done, agents]);

  const cell = (label: string, n: number, cls?: string) => (
    <div>
      <div className={v.l}>{label}</div>
      <div className={`${v.v} ${n === 0 ? v.zero : cls ? v[cls] : ""}`}>{n}</div>
    </div>
  );

  const finding = (
    <>
      {led.late > 0 && (
        <>
          <span className={v.late}>
            {led.lateRefs.slice(0, 3).join(", ")}
            {led.lateRefs.length > 3 ? ` and ${led.lateRefs.length - 3} more` : ""} {led.late > 1 ? "are" : "is"} late
          </span>
          {" · "}
        </>
      )}
      {led.dueToday} due today
      {byAgent.map(([name, n]) => ` · ${name} finished ${n} today`).join("")}.
    </>
  );

  return (
    <>
      {embedded ? (
        // On Now: a section, not a page; no ledger (Now has no stat tiles).
        <div className={v.sech}>
          <h2>Today</h2>
          <span className={v.sechN}>{finding}</span>
        </div>
      ) : (
        <>
          <ViewHeader title="My tasks" view="today" tabs={tabs} sub={longDate(now)} finding={finding} />
          <div className={v.ledger}>
            {cell("Due today", led.dueToday)}
            {cell("Late", led.late, "neg")}
            {cell("In progress", led.inProgress)}
            <div>
              <div className={v.l}>Done today</div>
              <div className={`${v.v} ${led.doneToday === 0 ? v.zero : ""}`}>
                {led.doneToday}
                <small>of {led.total}</small>
              </div>
              <div className={v.track}>
                <i style={{ transform: `translateX(${led.total ? (led.doneToday / led.total) * 100 - 100 : -100}%)` }} />
              </div>
            </div>
          </div>
        </>
      )}
      <QuickAdd now={now} />
      {mode === "board" && !embedded ? (
        <Board tasks={all} scope="today" today={day} now={now} />
      ) : (
        <FlipGroup>
          <TaskList
            today={day}
            now={now}
            onToday
            sections={groups.map((g) => ({
              key: g.project.id,
              title: (
                <>
                  <span className="dot" style={{ background: projectColor(g.project.color) }} />
                  {g.project.name}
                </>
              ),
              count: g.tasks.length,
              action:
                g.project.key === INBOX_KEY ? undefined : (
                  <Link className={t.open} href={`/p/${g.project.key}`}>
                    Open project
                  </Link>
                ),
              tasks: g.tasks,
            }))}
          />
          {groups.length === 0 && (
            <div className={t.empty} data-flip="">{done.length ? "All clear for today." : "Nothing due today, late or in progress. Add one above."}</div>
          )}
          <DoneToday tasks={done} today={day} now={now} />
        </FlipGroup>
      )}
    </>
  );
}
