"use client";

import { useEffect, useRef, useState } from "react";
import { LeaseRing, type LeaseTone } from "@/components/ui/LeaseRing";
import u from "@/components/ui/ui.module.css";

/**
 * A lease ring on the site's sample Now screen (redesign Task 9). The server can't know the visitor's clock, so the
 * first render is the ring drawn still, at the sample's fraction (the same markup LeaseRing draws, so nothing moves on
 * hydration). Leases are the product default, 2 h. Once mounted it becomes the real LeaseRing, ticking down from the visitor's now; with `callIn`, the agent
 * "calls in" once, a moment after the ring scrolls into view, and the ring refills: the product's one signature motion.
 */
export function PreviewRing({ leftMin, leaseMin = 120, tone = "live", callIn }: { leftMin: number; leaseMin?: number; tone?: LeaseTone; callIn?: number }) {
  const [exp, setExp] = useState<string | null>(null);
  const el = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    setExp(new Date(Date.now() + leftMin * 60_000).toISOString());
    if (!callIn || !el.current) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const io = new IntersectionObserver(([e]) => {
      if (!e?.isIntersecting) return;
      io.disconnect();
      t = setTimeout(() => setExp(new Date(Date.now() + leaseMin * 60_000).toISOString()), callIn);
    });
    io.observe(el.current);
    return () => {
      io.disconnect();
      if (t) clearTimeout(t);
    };
  }, [leftMin, leaseMin, callIn]);

  return (
    <span ref={el} className={u.ring}>
      {exp ? <LeaseRing expiresAt={exp} leaseMinutes={leaseMin} tone={tone} /> : <StillRing leftMin={leftMin} leaseMin={leaseMin} tone={tone} />}
      <span className={u.ringLabel}>{tone === "paused" ? "held" : leftText(leftMin)}</span>
    </span>
  );
}

/** "2h", "1h 59m", "45m": the sample's time left, to the minute (the ring beside it does the ticking). */
export function leftText(min: number): string {
  const m = Math.round(min);
  const h = Math.floor(m / 60);
  const r = m % 60;
  return h ? `${h}h${r ? ` ${r}m` : ""}` : `${r}m`;
}

/** LeaseRing's markup at a fixed fraction (server render and first paint). */
function StillRing({ leftMin, leaseMin, tone }: { leftMin: number; leaseMin: number; tone: LeaseTone }) {
  const fraction = Math.min(1, leftMin / leaseMin);
  const pct = Math.round(fraction * 1000) / 10;
  const look = tone === "paused" ? "off" : tone === "held" || fraction < 0.2 ? "warn" : "live";
  const size = 16;
  const r = size / 2 - 1 - 0.25;
  return (
    <span className={u.ring} role="img" aria-label={`Lease: ${Math.round(leftMin)} min left`} data-tone={look}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden>
        <circle className={u.trk} cx={8} cy={8} r={r} strokeWidth={2} />
        <circle className={u.arc} cx={8} cy={8} r={r} strokeWidth={2} pathLength={100} strokeDasharray={`${pct} 100`} />
      </svg>
    </span>
  );
}
