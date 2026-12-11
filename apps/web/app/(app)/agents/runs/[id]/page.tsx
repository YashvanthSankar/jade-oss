"use client";

import { useParams } from "next/navigation";
import { RunPage } from "@/components/agents/RunPage";

/** One agent run (redesign Task 6). Rows on Now and Agents link here. */
export default function Run() {
  const { id } = useParams<{ id: string }>();
  return <RunPage key={id} id={id} />;
}
