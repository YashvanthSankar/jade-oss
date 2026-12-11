"use client";

import { useEffect, useState } from "react";
import { agoLong, agoShort } from "@/lib/now";

/**
 * "12s ago", "4m ago": a time that keeps itself current. Each one ticks on its own (every second for the first minute,
 * then every 30 s), so a list of live runs never re-renders as a whole for a clock.
 */
export function Ago({ iso, short, prefix, className }: { iso: string | null; short?: boolean; prefix?: string; className?: string }) {
  const [now, setNow] = useState(() => Date.now());
  const age = iso ? now - Date.parse(iso) : Infinity;
  const every = age < 60_000 ? 1000 : age < 3600_000 ? 30_000 : 300_000;
  useEffect(() => {
    if (!iso) return;
    const t = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(t);
  }, [iso, every]);
  if (!iso) return null;
  const text = short ? agoShort(iso, now) : agoLong(iso, now);
  return (
    <time className={className} dateTime={iso} title={new Date(iso).toLocaleString()} suppressHydrationWarning>
      {prefix ? `${prefix} ${text}` : text}
    </time>
  );
}
