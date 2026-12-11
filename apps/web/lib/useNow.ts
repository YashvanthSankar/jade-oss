"use client";

import { useEffect, useState } from "react";

/** The time in ms, refreshed every `everyMs` (for "2 min ago" and the 5-minute "working" window). */
export function useNow(everyMs = 15_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(t);
  }, [everyMs]);
  return now;
}
