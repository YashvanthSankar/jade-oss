"use client";

import type { Task } from "@jade/core";
import { useMemo, useState } from "react";
import { workingAgentName } from "@/lib/agents";
import { AGENT_LIVE_MS } from "@/lib/derive";
import { useJade } from "@/lib/store";
import { useUi } from "@/lib/ui";
import { useFlip } from "@/lib/useFlip";
import { ChevronRight } from "./TaskIcons";
import { TaskRow, type RowProps } from "./TaskRow";
import s from "./tasks.module.css";

/**
 * The tasks a list view should draw from: the store's tasks, except that a row being ticked keeps its
 * pre-tick copy until it has faded out, so it stays in its place instead of jumping out of the list.
 */
export function useListTasks(): Record<string, Task> {
  const tasks = useJade((st) => st.tasks);
  const ticking = useUi((u) => u.ticking);
  return useMemo(() => {
    const ids = Object.keys(ticking);
    if (!ids.length) return tasks;
    const out = { ...tasks };
    for (const id of ids) out[id] = ticking[id]!.task;
    return out;
  }, [tasks, ticking]);
}

/** Per-row facts that come from outside the task: who it's assigned to, live agents, selection. */
export function useRowFacts(now: Date) {
  const me = useJade((st) => st.me);
  const agents = useJade((st) => st.agents);
  const assignable = useJade((st) => st.assignable);
  const touches = useJade((st) => st.agentTouches);
  const aliases = useJade((st) => st.aliases);
  const ticking = useUi((u) => u.ticking);
  const arrived = useUi((u) => u.arrived);
  const drawerId = useUi((u) => u.drawerId);
  const resolved = useJade((st) => st.resolved);
  const selectedId = drawerId ? (resolved[drawerId] ?? drawerId) : null;
  const t = now.getTime();

  return (task: Task): Omit<RowProps, "task" | "today"> & { key: string } => {
    const key = aliases[task.id] ?? task.id;
    const touch = touches[task.id];
    const agentName = task.assigneeAgentKeyId ? (agents[task.assigneeAgentKeyId] ?? "Agent") : null;
    const assignee: RowProps["assignee"] = agentName
      ? { kind: "agent", name: agentName }
      : task.assigneeUserId
        ? task.assigneeUserId === me?.id
          ? { kind: "me", name: me.name }
          : { kind: "user", name: "Someone else" }
        : null;
    return {
      key,
      ticking: ticking[task.id]?.phase,
      arrive: !!arrived[key],
      selected: selectedId === task.id,
      liveAgent: touch && t - touch.at < AGENT_LIVE_MS ? (touch.keyId ? (agents[touch.keyId] ?? "An agent") : "An agent") : null,
      workingAgent: workingAgentName(task, agents, assignable),
      assignee,
    };
  };
}

export interface Section {
  key: string;
  title: React.ReactNode;
  count: number;
  action?: React.ReactNode;
  tasks: Task[];
}

export function TaskList({ sections, today, now, onToday }: { sections: Section[]; today: string; now: Date; onToday?: boolean }) {
  const facts = useRowFacts(now);
  return (
    <>
      {sections.map((sec) => (
        <section key={sec.key} aria-label={typeof sec.title === "string" ? sec.title : undefined}>
          <div className={s.grp} data-flip="">
            {sec.title}
            <span className={s.c}>{sec.count}</span>
            {sec.action}
          </div>
          <div className={s.rows}>
            {sec.tasks.map((t) => {
              const { key, ...f } = facts(t);
              return <TaskRow key={key} task={t} today={today} onToday={onToday} {...f} />;
            })}
          </div>
        </section>
      ))}
    </>
  );
}

/**
 * Wraps a list view's rows (TaskList, its empty state, Done today): when rows come, go or move, the
 * rest glide to their new places on a spring instead of jumping (Ruling 39). Decoration only: the
 * rows are already where they belong when the glide starts.
 */
export function FlipGroup({ children }: { children: React.ReactNode }) {
  const ref = useFlip<HTMLDivElement>();
  return <div ref={ref}>{children}</div>;
}

/** The collapsible "Done today" group under Today. */
export function DoneToday({ tasks, today, now }: { tasks: Task[]; today: string; now: Date }) {
  const [open, setOpen] = useState(false);
  const facts = useRowFacts(now);
  if (!tasks.length) return null;
  return (
    <>
      <button className={s.donebar} data-flip="" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <ChevronRight />
        Done today<span className={s.c}>{tasks.length}</span>
      </button>
      {open && (
        <div className={`${s.rows} ${s.donerows}`}>
          {tasks.map((t) => {
            const { key, ...f } = facts(t);
            return <TaskRow key={key} task={t} today={today} {...f} />;
          })}
        </div>
      )}
    </>
  );
}
