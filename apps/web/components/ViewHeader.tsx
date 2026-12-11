"use client";

import { useEffect } from "react";
import { useViewMode } from "@/lib/viewMode";
import v from "@/app/(app)/view.module.css";
import { QUICK_ADD_ID } from "./QuickAdd";
import { PlusIcon } from "./TaskIcons";
import s from "./tasks.module.css";

/** Focuses quick-add. Returns false when this page has none (the caller can go to one). */
export function focusQuickAdd(): boolean {
  const el = document.getElementById(QUICK_ADD_ID);
  if (!el) return false;
  el.focus();
  el.scrollIntoView({ block: "center", behavior: "smooth" });
  return true;
}

/** The List / Board control (Ruling 32), remembered per view. */
export function ViewSwitch({ view }: { view: string }) {
  const [mode, setMode] = useViewMode(view);
  return (
    <div className={v.seg} role="group" aria-label="View">
      {(["list", "board"] as const).map((m) => (
        <button key={m} className={mode === m ? v.on : ""} aria-pressed={mode === m} onClick={() => setMode(m)}>
          {m === "list" ? "List" : "Board"}
        </button>
      ))}
    </div>
  );
}

/**
 * A list view's title row (List / Board and "New task" on the right, or the page's own `actions`), an optional tab
 * row (a project's Tasks / Memory) and its one-line finding.
 */
export function ViewHeader({
  title,
  sub,
  finding,
  view,
  tabs,
  actions,
  menu,
}: {
  title: string;
  sub: string;
  /** The one-line finding under the title (none when null). */
  finding: React.ReactNode;
  view?: string;
  tabs?: React.ReactNode;
  /** Replaces List / Board and New task. */
  actions?: React.ReactNode;
  /** A ⋯ menu after the actions (a project's Archive). */
  menu?: React.ReactNode;
}) {
  useEffect(() => {
    document.title = `Jade · ${title}`;
  }, [title]);

  return (
    <>
      <div className={v.titlerow}>
        <div>
          <h1 className={v.h1}>{title}</h1>
          <div className={v.date}>{sub}</div>
        </div>
        <div className={s.right}>
          {actions ?? (
            <>
              {view && <ViewSwitch view={view} />}
              <button className={`btn primary ${s.new}`} onClick={focusQuickAdd} aria-keyshortcuts="C">
                <PlusIcon />
                <span className={s.lbl}>New task</span>
                <span className="kbd">C</span>
              </button>
            </>
          )}
          {menu}
        </div>
      </div>
      {tabs}
      {finding !== null && <p className={v.finding}>{finding}</p>}
    </>
  );
}
