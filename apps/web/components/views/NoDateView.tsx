"use client";

import { useMemo } from "react";
import { ListView } from "@/components/ListView";
import { useListTasks } from "@/components/TaskList";
import { compareTasks, INBOX_KEY, localIsoDate, projectColor, projectOpenTasks } from "@/lib/derive";
import { useJade } from "@/lib/store";
import { useToday } from "@/lib/useToday";

/** My tasks → No date: new tasks with no project yet (the old task Inbox). */
export function NoDateView({ tabs }: { tabs?: React.ReactNode }) {
  const tasks = useListTasks();
  const projects = useJade((s) => s.projects);
  const inbox = useMemo(() => Object.values(projects).find((p) => p.key === INBOX_KEY) ?? null, [projects]);
  const now = useToday();
  const day = localIsoDate(now);
  const list = useMemo(() => (inbox ? projectOpenTasks(tasks, inbox.id).sort(compareTasks) : []), [tasks, inbox]);
  const everything = useMemo(() => (inbox ? Object.values(tasks).filter((t) => t.projectId === inbox.id) : []), [tasks, inbox]);

  return (
    <ListView
      title="My tasks"
      sub="New tasks with no project yet"
      tabs={tabs}
      finding={list.length ? `${list.length} to sort into a project.` : "Nothing to sort."}
      sections={
        inbox && list.length
          ? [
              {
                key: inbox.id,
                title: (
                  <>
                    <span className="dot" style={{ background: projectColor(inbox.color) }} />
                    {inbox.name}
                  </>
                ),
                count: list.length,
                tasks: list,
              },
            ]
          : []
      }
      empty="Nothing here. New tasks from agents and quick-add without a project land here."
      today={day}
      now={now}
      projectId={inbox?.id}
      board={{ view: "inbox", tasks: everything }}
    />
  );
}
