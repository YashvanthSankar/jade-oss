"use client";

import type { Task } from "@jade/core";
import { memo } from "react";
import { actions } from "@/lib/actions";
import { dueInfo, hhmm, initial } from "@/lib/derive";
import { ui, type Ticking } from "@/lib/ui";
import { PriorityIcon, StatusIcon } from "./TaskIcons";
import s from "./tasks.module.css";

export interface RowProps {
  task: Task;
  today: string;
  /** Set while the row is being ticked: it draws as done, then fades out. */
  ticking?: Ticking["phase"];
  arrive?: boolean;
  selected?: boolean;
  /** "Claude is editing": the agent's name while an agent is live on this task. */
  liveAgent?: string | null;
  /**
   * "Claude is working": the assigned agent's name while the task is in progress (Ruling 42). Derived
   * from the task itself, so it survives a reload; it wins over "editing".
   */
  workingAgent?: string | null;
  /** Who it is assigned to, for the avatar. */
  assignee: { kind: "me" | "user" | "agent"; name: string } | null;
  /** On Today, the completion toast says how many are left. */
  onToday?: boolean;
  /** Undo is in charge of rows being ticked; the circle can't be clicked again mid-tick. */
  readOnly?: boolean;
  /** Flat lists across projects (Now's Today) name the project: a dot and its name. */
  project?: { name: string; color: string } | null;
}

export function Avatar({ who }: { who: RowProps["assignee"] }) {
  if (!who) return <span className={s.nobody} title="No one" />;
  return (
    <span className={`av ${who.kind === "agent" ? "c" : "y"}`} title={who.name}>
      {initial(who.name)}
    </span>
  );
}

/**
 * The done circle as it is ticked (Ruling 39): the done circle (ink) springs in with a slight overshoot and
 * the check follows. Two stacked SVGs (not one) so each animates as its own composited box: transform
 * and opacity only, no SVG layout per frame. Looks exactly like StatusIcon "done" once settled.
 */
function TickPop() {
  return (
    <span className={s.popIcon} aria-hidden>
      <svg className={s.popCircle} width="16" height="16" viewBox="0 0 16 16">
        <circle cx="8" cy="8" r="7" fill="var(--ink-3)" />
      </svg>
      <svg className={s.popCheck} width="16" height="16" viewBox="0 0 16 16">
        <path d="M5 8.2l2 2 4-4.2" stroke="var(--surface)" strokeWidth="1.7" fill="none" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </span>
  );
}

export const TaskRow = memo(function TaskRow({ task: t, today, ticking, arrive, selected, liveAgent, workingAgent, assignee, onToday, readOnly, project }: RowProps) {
  const done = t.status === "done" || ticking !== undefined;
  const due = dueInfo(t.due, today);
  const open = () => ui.getState().openDrawer(t.id);
  const toggle = () => {
    if (ticking || readOnly) return;
    if (t.status === "done") actions.reopen(t.id);
    else actions.complete(t.id, { onToday });
  };

  return (
    <div
      className={`${s.row} ${done ? s.done : ""} ${arrive ? s.arrive : ""} ${ticking === "leaving" ? s.leaving : ""} ${selected ? s.sel : ""}`}
      data-ref={t.ref}
      data-testid="task-row"
      data-flip=""
      onClick={(e) => {
        if ((e.target as HTMLElement).closest("button,a")) return;
        open();
      }}
    >
      <button className={s.st} onClick={toggle} aria-label={`${t.status === "done" ? "Reopen" : "Complete"} ${t.ref}`} aria-pressed={done}>
        {ticking === "filled" ? <TickPop /> : <StatusIcon status={done ? "done" : t.status} />}
      </button>
      <span className={`${s.ref} mono`}>{t.ref}</span>
      <button className={s.t} title={t.title} onClick={open}>
        {t.title}
      </button>
      <span className={s.meta}>
        {(workingAgent || liveAgent) && !done && (
          <span className={s.working} data-testid="agent-marker">
            <span className="live" />
            {workingAgent ? `${workingAgent} is working` : `${liveAgent} is editing`}
          </span>
        )}
        {project && (
          <span className={s.proj} title={project.name}>
            <span className="dot" style={{ background: project.color }} />
            {project.name}
          </span>
        )}
        {t.labels.map((l) => (
          <span key={l} className={s.lab}>
            {l}
          </span>
        ))}
      </span>
      <span className={`${s.due} ${done ? s.none : due.tone ? s[due.tone] : ""}`}>{done ? (t.status === "done" ? hhmm(t.updatedAt) : "") : due.text}</span>
      <span className={s.pri}>
        <PriorityIcon priority={t.priority} />
      </span>
      <Avatar who={assignee} />
    </div>
  );
});
