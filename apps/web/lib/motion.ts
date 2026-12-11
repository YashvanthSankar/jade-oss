/**
 * Motion (Ruling 39): the app's springs, the variants built from them, and the swipe-to-dismiss rule.
 *
 * One set of springs drives everything: `motion/react` takes them as-is, and CSS and the Web Animations
 * API get the same curves as `linear()` easings (globals.css carries them as tokens; a unit test keeps
 * the two in step). iOS-like restraint: critically damped or slightly underdamped, no bouncy gimmicks.
 * Animation only decorates: state changes first, and reduced motion removes all travel.
 */

import type { TargetAndTransition } from "motion/react";

export interface Spring {
  stiffness: number;
  damping: number;
  mass?: number;
}

export const SPRINGS = {
  /** Dialogs, ⌘K, menus, toasts, gliding rows: ζ ≈ 0.89, settles in about 0.36 s. */
  ui: { stiffness: 460, damping: 38 },
  /** The drawer and the phone sheets, like UIKit sheets: critically damped (ζ ≈ 1), about 0.5 s. */
  sheet: { stiffness: 360, damping: 38 },
  /** The tick's circle: ζ ≈ 0.61, a slight overshoot (about 4% on a half-size start). */
  pop: { stiffness: 520, damping: 28 },
  /** Press feedback: quick, settles without a visible wobble. */
  press: { stiffness: 620, damping: 42 },
} as const satisfies Record<string, Spring>;

export type SpringName = keyof typeof SPRINGS;

/** Where a spring released from rest at 0 is at `t` seconds, heading for 1. */
export function springAt({ stiffness: k, damping: c, mass: m = 1 }: Spring, t: number): number {
  const w0 = Math.sqrt(k / m);
  const zeta = c / (2 * Math.sqrt(k * m));
  if (zeta < 1) {
    const wd = w0 * Math.sqrt(1 - zeta * zeta);
    return 1 - Math.exp(-zeta * w0 * t) * (Math.cos(wd * t) + ((zeta * w0) / wd) * Math.sin(wd * t));
  }
  if (zeta === 1) return 1 - Math.exp(-w0 * t) * (1 + w0 * t);
  const s = Math.sqrt(zeta * zeta - 1);
  const r1 = -w0 * (zeta - s);
  const r2 = -w0 * (zeta + s);
  return 1 - (r2 * Math.exp(r1 * t) - r1 * Math.exp(r2 * t)) / (r2 - r1);
}

/** How long the spring takes to settle within 0.1% of its target, in ms. */
export function springDuration(spring: Spring): number {
  let last = 0;
  for (let ms = 1; ms <= 3000; ms++) if (Math.abs(1 - springAt(spring, ms / 1000)) >= 0.001) last = ms;
  return Math.ceil((last + 1) / 10) * 10;
}

const round = (n: number) => String(Math.round(n * 1e4) / 1e4);

/** The spring as a CSS `linear()` easing over its settle duration, one point per 60 Hz frame. */
export function springEasing(spring: Spring): { easing: string; duration: number } {
  const duration = springDuration(spring);
  const n = Math.max(2, Math.ceil(duration / (1000 / 60)) + 1);
  const pts: string[] = [];
  for (let i = 0; i < n; i++) pts.push(i === n - 1 ? "1" : round(springAt(spring, (duration / 1000) * (i / (n - 1)))));
  pts[0] = "0";
  return { easing: `linear(${pts.join(", ")})`, duration };
}

/** The `motion/react` transition for a spring. */
export const springTransition = (name: SpringName) => ({ type: "spring" as const, ...SPRINGS[name] });

/* ---------- variants ---------- */

export interface Variants {
  initial: TargetAndTransition;
  animate: TargetAndTransition;
  exit: TargetAndTransition;
}

/** The axes a variant may move along: none of these may appear when motion is reduced. */
export const TRAVEL_KEYS = ["x", "y", "scale", "rotate", "translateX", "translateY"] as const;

const FADE_FAST = { duration: 0.14, ease: "easeOut" } as const;

/**
 * The app's enter/exit variants. With `reduced`, nothing travels or scales: things fade (dialogs,
 * sheets) in about 0.14 s, which reads as instant but never flashes.
 */
export function motionVariants(reduced: boolean) {
  const fade: Variants = {
    initial: { opacity: 0 },
    animate: { opacity: 1, transition: FADE_FAST },
    exit: { opacity: 0, transition: FADE_FAST },
  };
  if (reduced) return { scrim: fade, dialog: fade, drawerSide: fade, drawerUp: fade };
  return {
    scrim: { initial: { opacity: 0 }, animate: { opacity: 1, transition: { duration: 0.18, ease: "easeOut" } }, exit: { opacity: 0, transition: { duration: 0.16 } } },
    /** ⌘K and dialogs: scale and fade in on the ui spring; a quick, quiet fade out. */
    dialog: {
      initial: { opacity: 0, scale: 0.96, y: 6 },
      animate: { opacity: 1, scale: 1, y: 0, transition: { ...springTransition("ui"), opacity: { duration: 0.16, ease: "easeOut" } } },
      exit: { opacity: 0, scale: 0.98, y: 0, transition: { duration: 0.12, ease: "easeIn" } },
    },
    /** The task drawer on a wide screen: in from the right edge, like a sheet. */
    drawerSide: {
      initial: { x: "104%" },
      // "0%", not 0: same unit as the start, so nothing has to be measured mid-flight.
      animate: { x: "0%", transition: springTransition("sheet") },
      exit: { x: "104%", transition: { ...springTransition("sheet"), restDelta: 1 } },
    },
    /** The task drawer on a phone: up from the bottom, like a UIKit sheet. */
    drawerUp: {
      initial: { y: "100%" },
      animate: { y: "0%", transition: springTransition("sheet") },
      exit: { y: "100%", transition: { ...springTransition("sheet"), restDelta: 1 } },
    },
  } satisfies Record<string, Variants>;
}

/* ---------- swipe to dismiss ---------- */

export interface Swipe {
  /** How far it has been dragged toward dismissal, px (negative: the other way). */
  offset: number;
  /** Release speed toward dismissal, px/s (negative: flung back). */
  velocity: number;
  /** The sheet's size along the swipe, px. */
  size: number;
}

/** A fling at least this fast dismisses, however short (as on iOS). */
export const FLING_VELOCITY = 500;
/** Without a fling, it dismisses past this share of its size. */
export const DISMISS_SHARE = 0.35;

/** Whether a released swipe closes the sheet (true) or springs it back (false). */
export function shouldDismiss({ offset, velocity, size }: Swipe): boolean {
  if (offset <= 0) return false;
  if (velocity <= -FLING_VELOCITY / 2) return false; // flung back toward open
  if (velocity >= FLING_VELOCITY && offset >= 12) return true;
  return offset >= size * DISMISS_SHARE;
}

/** Past the open position a sheet resists (a rubber band): moves a third as far, at most 24 px. */
export const rubberBand = (offset: number) => (offset >= 0 ? offset : -Math.min(24, -offset / 3));

/** True when the person asked for less motion (always false outside a browser). */
export function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** The sheet's dismiss direction: the nav leaves to the left, Ask Jade and the phone drawer go down. */
export type SwipeAxis = "left" | "right" | "down";

/** Movement (px) along the dismiss direction for a pointer delta; negative when moving the other way. */
export function swipeOffset(axis: SwipeAxis, dx: number, dy: number): number {
  return axis === "left" ? -dx : axis === "right" ? dx : dy;
}

/**
 * Once a touch has moved `SWIPE_SLOP` px, whether it is a dismiss swipe (true: the sheet follows the
 * finger) or something else, like a scroll (false: the browser keeps it).
 */
export const SWIPE_SLOP = 10;
export function claimsSwipe(axis: SwipeAxis, dx: number, dy: number): boolean | null {
  if (Math.hypot(dx, dy) < SWIPE_SLOP) return null; // not decided yet
  const along = swipeOffset(axis, dx, dy);
  const across = axis === "down" ? Math.abs(dx) : Math.abs(dy);
  return along > 0 && along > across * 1.2;
}
