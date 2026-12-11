"use client";

import { useParams } from "next/navigation";
import { useMemo } from "react";
import { ListView, OpenFinding } from "@/components/ListView";
import { ProjectMenu } from "@/components/ProjectMenu";
import { ProjectTabs } from "@/components/ProjectTabs";
import { useListTasks } from "@/components/TaskList";
import { ViewHeader } from "@/components/ViewHeader";
import t from "@/components/tasks.module.css";
import { compareTasks, localIsoDate, projectColor, projectOpenTasks } from "@/lib/derive";
import { useJade } from "@/lib/store";
import { useToday } from "@/lib/useToday";

export default function ProjectPage() {
  const { key } = useParams<{ key: string }>();
  const tasks = useListTasks();
  const projects = useJade((s) => s.projects);
  const project = useMemo(() => Object.values(projects).find((p) => p.key === key?.toUpperCase()) ?? null, [projects, key]);
  const now = useToday();
  const day = localIsoDate(now);
  const list = useMemo(() => (project ? projectOpenTasks(tasks, project.id).sort(compareTasks) : []), [tasks, project]);
  const everything = useMemo(() => (project ? Object.values(tasks).filter((t) => t.projectId === project.id) : []), [tasks, project]);

  if (!project) {
    return (
      <>
        <ViewHeader title="Not found" sub={key ?? ""} finding="" />
        <div className={t.empty}>There is no project with the key {key}, or you can&apos;t see it.</div>
      </>
    );
  }

  return (
    <ListView
      title={project.name}
      sub={`${project.key} · ${list.length} open${project.archivedAt ? " · archived" : ""}`}
      finding={<OpenFinding list={list} today={day} />}
      sections={
        list.length
          ? [
              {
                key: project.id,
                title: (
                  <>
                    <span className="dot" style={{ background: projectColor(project.color) }} />
                    {project.name}
                  </>
                ),
                count: list.length,
                tasks: list,
              },
            ]
          : []
      }
      empty="Nothing open here. Add one above."
      today={day}
      now={now}
      projectId={project.id}
      board={{ view: `p:${project.key}`, tasks: everything }}
      tabs={<ProjectTabs projectKey={project.key} on="tasks" />}
      menu={project.archivedAt ? undefined : <ProjectMenu project={project} />}
    />
  );
}
