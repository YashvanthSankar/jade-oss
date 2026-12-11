"use client";

import { useReducedMotion } from "motion/react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { motionVariants, springEasing, SPRINGS } from "./motion";

/** The app's enter/exit variants, without travel when the person prefers reduced motion. */
export function useMotionVariants() {
  return motionVariants(useReducedMotion() ?? false);
}

/** Whether a media query matches now (false on the server and the first client render). */
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (fn) => {
      const mq = window.matchMedia(query);
      mq.addEventListener("change", fn);
      return () => mq.removeEventListener("change", fn);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}

/** The phone layout (the drawer covers the screen and rises from the bottom). Matches drawer.module.css. */
export const PHONE_QUERY = "(max-width: 640px)";
/** Where the sidebar and Ask Jade become sheets. Matches shell.module.css. */
export const SHEETS_QUERY = "(max-width: 1000px)";

const SHEET_MS = springEasing(SPRINGS.sheet).duration + 60;

/**
 * True from the render where a CSS sheet opens or closes until its slide has settled. The sheet's CSS
 * only animates while this is on, so the slide plays for an open or a close, never when the window
 * crosses the phone breakpoint (the sheet then simply is where it belongs).
 */
export function useSheetMoving(open: boolean): boolean {
  const [prev, setPrev] = useState(open);
  const [moving, setMoving] = useState(false);
  // Set during the render that flips `open`, so the class and the new position land together.
  if (prev !== open) {
    setPrev(open);
    setMoving(true);
  }
  useEffect(() => {
    if (!moving) return;
    const t = setTimeout(() => setMoving(false), SHEET_MS);
    return () => clearTimeout(t);
  }, [moving, open]);
  return moving;
}
