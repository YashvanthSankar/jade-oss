"use client";

import Link from "next/link";
import v from "@/app/(app)/view.module.css";

/** A project's two pages (Task 24): its tasks, and the memory its agents read before they start. */
export function ProjectTabs({ projectKey, on, memoryCount }: { projectKey: string; on: "tasks" | "memory"; memoryCount?: number | null }) {
  const tab = (id: "tasks" | "memory", href: string, label: string, n?: number | null) => (
    <Link href={href} className={`${v.tab} ${on === id ? v.tabOn : ""}`} aria-current={on === id ? "page" : undefined}>
      {label}
      {n ? <span className={v.tabN}>{n}</span> : null}
    </Link>
  );
  return (
    <nav className={v.tabs} aria-label="Project">
      {tab("tasks", `/p/${projectKey}`, "Tasks")}
      {tab("memory", `/p/${projectKey}/memory`, "Memory", memoryCount)}
    </nav>
  );
}
