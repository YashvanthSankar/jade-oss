"use client";

import type { Task } from "@jade/core";
import { listFinding } from "@/lib/derive";
import v from "@/app/(app)/view.module.css";
import { useViewMode } from "@/lib/viewMode";
import { Board } from "./Board";
import { QuickAdd } from "./QuickAdd";
import { FlipGroup, TaskList, type Section } from "./TaskList";
import { ViewHeader } from "./ViewHeader";
import s from "./tasks.module.css";

/** "1 late · 7 open · 3 with Claude." */
export function OpenFinding({ list, today }: { list: Task[]; today: string }) {
  const f = listFinding(list, today);
  return (
    <>
      {f.late > 0 && (
        <>
          <span className={v.late}>{f.late} late</span>
          {" · "}
        </>
      )}
      {f.open} open{f.withAgents ? ` · ${f.withAgents} with agents` : ""}.
    </>
  );
}

/** Upcoming, Inbox and project pages: title, finding, quick-add and the grouped list. */
export function ListView(props: {
  title: string;
  sub: string;
  finding: React.ReactNode;
  sections: Section[];
  empty: string;
  today: string;
  now: Date;
  projectId?: string | null;
  /** Views with a Board (Inbox, project pages): the view id and every task the Board may show. */
  board?: { view: string; tasks: Task[] };
  /** A project's Tasks / Memory tabs. */
  tabs?: React.ReactNode;
  /** A ⋯ menu in the header (a project's Archive). */
  menu?: React.ReactNode;
}) {
  const [mode] = useViewMode(props.board?.view ?? null);
  return (
    <>
      <ViewHeader title={props.title} sub={props.sub} finding={props.finding} view={props.board?.view} tabs={props.tabs} menu={props.menu} />
      <QuickAdd now={props.now} projectId={props.projectId} />
      {props.board && mode === "board" ? (
        <Board tasks={props.board.tasks} scope="project" today={props.today} now={props.now} />
      ) : (
        <FlipGroup>
          <TaskList sections={props.sections} today={props.today} now={props.now} />
          {props.sections.length === 0 && (
            <div className={s.empty} data-flip="">
              {props.empty}
            </div>
          )}
        </FlipGroup>
      )}
    </>
  );
}
