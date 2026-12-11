"use client";

import { useMemo } from "react";
import { workingAgents, type WorkingAgent } from "./agents";
import { useJade } from "./store";
import { useNow } from "./useNow";

/** Agents with a write in the last 5 minutes (Ruling 35), never revoked keys; refreshed as time passes. */
export function useWorking(): WorkingAgent[] {
  const events = useJade((st) => st.agentEvents);
  const names = useJade((st) => st.agents);
  const keys = useJade((st) => st.agentKeys);
  const now = useNow();
  return useMemo(() => {
    const revoked = new Set((keys ?? []).filter((k) => k.revokedAt).map((k) => k.keyId));
    return workingAgents(events, names, now, revoked);
  }, [events, names, keys, now]);
}
