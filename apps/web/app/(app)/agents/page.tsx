"use client";

import { Suspense } from "react";
import { AgentsPage } from "@/components/agents/AgentsPage";

/** Agents (redesign Task 6): Live and History. Keys are in Settings → Agents & keys. */
export default function Agents() {
  return (
    <Suspense>
      <AgentsPage />
    </Suspense>
  );
}
