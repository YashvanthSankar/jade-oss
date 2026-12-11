"use client";

import { useEffect, useRef } from "react";
import { claimsSwipe, rubberBand, shouldDismiss, springEasing, SPRINGS, swipeOffset, type SwipeAxis } from "./motion";

const SHEET = springEasing(SPRINGS.sheet);

/** Release speed from the last ~100 ms of samples, px/s along the dismiss direction. */
function releaseVelocity(samples: { t: number; o: number }[]): number {
  const end = samples[samples.length - 1];
  if (!end) return 0;
  const start = samples.find((s) => end.t - s.t <= 100) ?? end;
  const dt = end.t - start.t;
  return dt > 0 ? ((end.o - start.o) / dt) * 1000 : 0;
}

/**
 * Swipe to dismiss for a CSS sheet (the phone nav and Ask Jade): on touch, a swipe toward `axis`
 * drags the sheet with the finger; on release it closes (past a third of its size, or a fling) or
 * springs back. While dragging the sheet is moved with an inline transform; the close itself is the
 * sheet's own CSS transition, so `onDismiss` just flips the open state as a button would.
 *
 * `handle`: only touches that start inside this selector count (for sheets whose body scrolls along
 * the same axis). `active()`: whether the sheet is open and swipeable right now.
 */
export function useSwipeDismiss<T extends HTMLElement>(opts: { axis: SwipeAxis; handle?: string; active: () => boolean; onDismiss: () => void }) {
  const ref = useRef<T>(null);
  const latest = useRef(opts);
  useEffect(() => {
    latest.current = opts;
  });

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let id: number | null = null;
    let x0 = 0;
    let y0 = 0;
    let claimed: boolean | null = null;
    let samples: { t: number; o: number }[] = [];
    let settle: ReturnType<typeof setTimeout> | undefined;

    const closedTransform = (axis: SwipeAxis) => (axis === "down" ? "translate3d(0,100%,0)" : axis === "left" ? "translate3d(-100%,0,0)" : "translate3d(100%,0,0)");
    const place = (axis: SwipeAxis, o: number) => {
      const v = rubberBand(o);
      el.style.transform = axis === "down" ? `translate3d(0,${v}px,0)` : `translate3d(${axis === "left" ? -v : v}px,0,0)`;
    };
    const release = (transform: string) => {
      el.style.transition = `transform ${SHEET.duration}ms ${SHEET.easing}`;
      el.style.transform = transform;
      clearTimeout(settle);
      settle = setTimeout(() => {
        el.style.transition = "";
        el.style.transform = "";
      }, SHEET.duration + 60);
    };

    const down = (e: PointerEvent) => {
      const { handle, active } = latest.current;
      if (e.pointerType !== "touch" || !e.isPrimary || id !== null || !active()) return;
      if (handle && !(e.target as Element).closest(handle)) return;
      if ((e.target as Element).closest("input,textarea,select,[contenteditable]")) return;
      id = e.pointerId;
      x0 = e.clientX;
      y0 = e.clientY;
      claimed = null;
      samples = [];
    };
    const move = (e: PointerEvent) => {
      if (e.pointerId !== id) return;
      const { axis } = latest.current;
      const dx = e.clientX - x0;
      const dy = e.clientY - y0;
      if (claimed === null) {
        claimed = claimsSwipe(axis, dx, dy);
        if (claimed === false) {
          id = null;
          return;
        }
        if (claimed === null) return;
        clearTimeout(settle);
        el.style.transition = "none";
        try {
          el.setPointerCapture(e.pointerId);
        } catch {
          // the pointer is already gone
        }
      }
      const o = swipeOffset(axis, dx, dy);
      samples.push({ t: e.timeStamp, o });
      if (samples.length > 12) samples.shift();
      place(axis, o);
    };
    const up = (e: PointerEvent) => {
      if (e.pointerId !== id) return;
      id = null;
      if (!claimed) return;
      const { axis, onDismiss } = latest.current;
      const o = swipeOffset(axis, e.clientX - x0, e.clientY - y0);
      const size = axis === "down" ? el.offsetHeight : el.offsetWidth;
      const dismiss = e.type === "pointerup" && shouldDismiss({ offset: o, velocity: releaseVelocity(samples), size });
      if (dismiss) {
        release(closedTransform(axis));
        onDismiss();
      } else release("");
    };

    el.addEventListener("pointerdown", down);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
    return () => {
      clearTimeout(settle);
      el.removeEventListener("pointerdown", down);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
    };
  }, []);

  return ref;
}
