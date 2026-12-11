"use client";

import { minutesText } from "@jade/core";
import { useEffect, useRef, useState } from "react";
import u from "./ui.module.css";

/**
 * The lease ring (redesign, the one signature motion): how much of an agent's claim lease is left. Jade while live,
 * amber when it is held for you or under a fifth is left, quiet when paused. It refills (420 ms, ease-out) when the
 * agent calls in and `expiresAt` moves.
 *
 * Cheap by design: it re-renders only as often as one step is visible (each step is at most 1/400 of the ring, between
 * 1 and 15 seconds), and the arc glides linearly between steps for exactly that long, so it moves continuously with one
 * style change per step. A 16 px SVG repaints; nothing lays out.
 */
export type LeaseTone = "live" | "held" | "paused";

/** "1h", "45m", "30s": the short text beside a row's ring (the ring itself says the fraction). */
export function leaseShort(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s >= 3600) return `${Math.floor(s / 3600)}h`;
  if (s >= 60) return `${Math.ceil(s / 60)}m`;
  return `${s}s`;
}

export function LeaseRing({
  expiresAt,
  leaseMinutes,
  size = 16,
  tone = "live",
  label = false,
  className,
}: {
  expiresAt: string;
  leaseMinutes: number;
  size?: number;
  tone?: LeaseTone;
  /** Show the time left beside the ring (rows) or inside it (size ≥ 40). */
  label?: boolean;
  className?: string;
}) {
  const total = Math.max(1, leaseMinutes) * 60_000;
  const exp = Date.parse(expiresAt);
  const [now, setNow] = useState(() => Date.now());
  const left = Math.max(0, exp - now);
  const ticking = tone !== "paused" && left > 0;
  const step = Math.min(15_000, Math.max(1000, total / 400));

  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), step);
    return () => clearInterval(t);
  }, [ticking, step, exp]);

  // The agent called in: the lease moved later, so the ring refills on a short ease-out instead of the linear tick.
  const prev = useRef(exp);
  const [refill, setRefill] = useState(false);
  useEffect(() => {
    const was = prev.current;
    prev.current = exp;
    if (exp > was + 1000) {
      setRefill(true);
      const t = setTimeout(() => setRefill(false), 460);
      return () => clearTimeout(t);
    }
  }, [exp]);

  const fraction = Math.round(Math.min(1, left / total) * 1000) / 1000;
  const pct = Math.round(fraction * 1000) / 10;
  const look = tone === "paused" ? "off" : tone === "held" || (left > 0 && fraction < 0.2) ? "warn" : "live";
  const words = left <= 0 ? "Lease expired" : tone === "paused" ? `Lease held: ${minutesText(left / 60_000)} left` : `Lease: ${minutesText(left / 60_000)} left`;
  const stroke = size >= 40 ? 2.5 : 2;
  const r = size / 2 - stroke / 2 - (size >= 40 ? 0.5 : 0.25);
  const inside = label && size >= 40;

  return (
    <span
      className={`${u.ring} ${inside ? u.ringBig : ""} ${className ?? ""}`}
      role="img"
      aria-label={words}
      title={words}
      data-fraction={fraction}
      data-tone={look}
      style={{ ["--ring-step" as string]: `${step}ms` }}
    >
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden>
        <circle className={u.trk} cx={size / 2} cy={size / 2} r={r} strokeWidth={stroke} />
        <circle
          className={`${u.arc} ${refill ? u.refill : ""}`}
          cx={size / 2}
          cy={size / 2}
          r={r}
          strokeWidth={stroke}
          pathLength={100}
          strokeDasharray={`${pct} 100`}
          style={pct === 0 ? { opacity: 0 } : undefined}
        />
      </svg>
      {label && <span className={u.ringLabel}>{left <= 0 ? "0m" : tone === "paused" ? "held" : leaseShort(left)}</span>}
    </span>
  );
}
