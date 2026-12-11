"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { actions } from "@/lib/actions";
import { projectColor, shortDate } from "@/lib/derive";
import { provisionalNumber, provisionalTask, quickAddOp, readQuickAdd } from "@/lib/quickadd";
import { store, useJade } from "@/lib/store";
import { PRIORITY_LABEL, PriorityIcon, QuickAddIcon, SmallCalendar } from "./TaskIcons";
import s from "./tasks.module.css";

export const QUICK_ADD_ID = "quick-add";
const CHIP_AV = { width: 16, height: 16, fontSize: 9 } as const;

let focusOnMount = false;
/** "New task" from a page without quick-add: the next quick-add to appear takes focus. */
export function requestQuickAddFocus() {
  focusOnMount = true;
}

/** Quick-add: reads plain words as you type (project, date, priority, #labels, @who) and adds on Enter. */
export function QuickAdd({ now, projectId }: { now: Date; projectId?: string | null }) {
  const [text, setText] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!focusOnMount) return;
    focusOnMount = false;
    input.current?.focus();
  }, []);
  const projects = useJade((st) => st.projects);
  const agents = useJade((st) => st.assignable);
  const me = useJade((st) => st.me);
  const draft = useMemo(
    () => (text.trim().length < 2 ? null : readQuickAdd(text, projects, now, projectId, agents)),
    [text, projects, now, projectId, agents],
  );

  function submit() {
    if (!text.trim()) return;
    const d = readQuickAdd(text, projects, now, projectId, agents);
    const st = store.getState();
    const op = quickAddOp(d, st.me?.id ?? null);
    if (!op || !d.project) return;
    const project = d.project;
    const number = provisionalNumber(st.tasks, project.id);
    actions.create(op, (tempId) =>
      provisionalTask(op, { tempId, project, number, workspaceId: st.workspace?.id ?? "", meId: st.me?.id ?? null, now: new Date() }),
    );
    setText("");
  }

  return (
    <div className={s.qa}>
      <div className={s.r1}>
        <QuickAddIcon />
        <input
          id={QUICK_ADD_ID}
          ref={input}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            } else if (e.key === "Escape") {
              // Esc clears the field and closes nothing else.
              e.preventDefault();
              e.stopPropagation();
              setText("");
              e.currentTarget.blur();
            }
          }}
          placeholder="Add a task in plain words: “call the lawyer friday high #legal”"
          autoComplete="off"
          aria-label="Add a task"
          aria-describedby="quick-add-chips"
        />
        <span className="kbd">↵</span>
      </div>
      <div className={s.chips} id="quick-add-chips" aria-live="polite">
        {draft && (
          <>
            {!draft.parsed.title && <span className={`${s.chip} ${s.warn}`}>Add a few words for the title</span>}
            {draft.project && (
              <span className={s.chip} data-chip="project">
                <span className="dot" style={{ background: projectColor(draft.project.color) }} />
                {draft.project.name}
              </span>
            )}
            {draft.parsed.due && (
              <span className={s.chip} data-chip="due">
                <SmallCalendar />
                {shortDate(draft.parsed.due)}
              </span>
            )}
            {draft.parsed.priority > 0 && (
              <span className={s.chip} data-chip="priority">
                <PriorityIcon priority={draft.parsed.priority} size={12} />
                {PRIORITY_LABEL[draft.parsed.priority]}
              </span>
            )}
            {draft.assignee?.kind === "me" && (
              <span className={s.chip} data-chip="assignee">
                <span className="av y" style={CHIP_AV}>{(me?.name ?? "Y")[0]}</span>
                You
              </span>
            )}
            {draft.assignee?.kind === "agent" && (
              <span className={s.chip} data-chip="assignee">
                <span className="av c" style={CHIP_AV}>{draft.assignee.name[0]}</span>
                {draft.assignee.name}
              </span>
            )}
            {draft.assignee?.kind === "unknown" && (
              <span className={`${s.chip} ${s.warn}`} data-chip="assignee-unknown">
                No agent named {draft.assignee.name}
              </span>
            )}
            {draft.assignee?.kind === "elsewhere" && (
              <span className={`${s.chip} ${s.warn}`} data-chip="assignee-unknown">
                {draft.assignee.name} can&apos;t work in {draft.assignee.project}
              </span>
            )}
            {draft.parsed.labels.map((l) => (
              <span key={l} className={s.chip} data-chip="label">
                <span className={s.hash}>#</span>
                {l}
              </span>
            ))}
          </>
        )}
      </div>
    </div>
  );
}
