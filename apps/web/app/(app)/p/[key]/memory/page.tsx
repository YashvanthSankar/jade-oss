"use client";

import { useParams } from "next/navigation";
import { useMemo } from "react";
import { MemoryPage } from "@/components/MemoryPage";
import { ViewHeader } from "@/components/ViewHeader";
import t from "@/components/tasks.module.css";
import { useJade } from "@/lib/store";

export default function ProjectMemoryPage() {
  const { key } = useParams<{ key: string }>();
  const projects = useJade((s) => s.projects);
  const project = useMemo(() => Object.values(projects).find((p) => p.key === key?.toUpperCase()) ?? null, [projects, key]);
  if (!project) {
    return (
      <>
        <ViewHeader title="Not found" sub={key ?? ""} finding="" actions={<></>} />
        <div className={t.empty}>There is no project with the key {key}, or you can&apos;t see it.</div>
      </>
    );
  }
  return <MemoryPage project={project} />;
}
