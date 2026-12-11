"use client";

import { useMemo } from "react";
import { ListView, OpenFinding } from "@/components/ListView";
import { useListTasks } from "@/components/TaskList";
import { localIsoDate, shortDate, upcomingGroups } from "@/lib/derive";
import { useToday } from "@/lib/useToday";

/** My tasks → Upcoming: everything with a date after today. */
export function UpcomingView({ tabs }: { tabs?: React.ReactNode }) {
  const tasks = useListTasks();
  const now = useToday();
  const day = localIsoDate(now);
  const groups = useMemo(() => upcomingGroups(tasks, day), [tasks, day]);
  const all = useMemo(() => groups.flatMap((g) => g.tasks), [groups]);

  return (
    <ListView
      title="My tasks"
      sub="Everything with a date after today"
      tabs={tabs}
      finding={<OpenFinding list={all} today={day} />}
      sections={groups.map((g) => ({ key: g.due, title: shortDate(g.due), count: g.tasks.length, tasks: g.tasks }))}
      empty="Nothing dated after today. Add a date in plain words, like “friday” or “dec 23”."
      today={day}
      now={now}
    />
  );
}
