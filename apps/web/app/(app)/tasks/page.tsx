"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useMemo } from "react";
import { NoDateView } from "@/components/views/NoDateView";
import { TodayView } from "@/components/views/TodayView";
import { UpcomingView } from "@/components/views/UpcomingView";
import v from "@/app/(app)/view.module.css";
import { localIsoDate, navCounts } from "@/lib/derive";
import { taskView, type TaskView } from "@/lib/routes";
import { useJade } from "@/lib/store";
import { useToday } from "@/lib/useToday";

const TABS: { id: TaskView; label: string; count: "today" | "upcoming" | "inbox" }[] = [
  { id: "today", label: "Today", count: "today" },
  { id: "upcoming", label: "Upcoming", count: "upcoming" },
  { id: "nodate", label: "No date", count: "inbox" },
];

/** My tasks (`/tasks?view=today|upcoming|nodate`): the person's own lists, one tab each. */
export default function TasksPage() {
  return (
    <Suspense fallback={null}>
      <Tasks />
    </Suspense>
  );
}

function Tasks() {
  const view = taskView(useSearchParams().get("view"));
  const projects = useJade((s) => s.projects);
  const tasks = useJade((s) => s.tasks);
  const today = localIsoDate(useToday());
  const counts = useMemo(() => navCounts(projects, tasks, today), [projects, tasks, today]);
  const tabs = (
    <nav className={v.tabs} aria-label="My tasks">
      {TABS.map((t) => (
        <Link
          key={t.id}
          href={t.id === "today" ? "/tasks" : `/tasks?view=${t.id}`}
          className={`${v.tab} ${view === t.id ? v.tabOn : ""}`}
          aria-current={view === t.id ? "page" : undefined}
          scroll={false}
        >
          {t.label}
          {counts[t.count] ? <span className={v.tabN}>{counts[t.count]}</span> : null}
        </Link>
      ))}
    </nav>
  );
  if (view === "upcoming") return <UpcomingView tabs={tabs} />;
  if (view === "nodate") return <NoDateView tabs={tabs} />;
  return <TodayView tabs={tabs} />;
}
